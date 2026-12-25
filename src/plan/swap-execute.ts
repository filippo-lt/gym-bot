/**
 * Saving a swap (M7), run at ✅ time inside the executor's transaction. Everything that depends
 * on the clock or on the latest plan version is decided here, not when the card was built.
 */
import { and, eq, inArray } from "drizzle-orm";
import { esc } from "../bot/format.js";
import { logGroups, sessionItems } from "../db/schema/log.js";
import { equipment, exercises, sessionOverrides } from "../db/schema/plan.js";
import type { Q } from "../logging/db.js";
import { dateLabel } from "../logging/describe.js";
import type { ResolvedSwap } from "../logging/types.js";
import { addDays } from "../plan-import/build-plan.js";
import { computeRir } from "../plan-import/rir.js";
import type { Modifier } from "../plan-import/types.js";
import { loadVersionIndex, loggedSets, type PlanDayItem, planDayOn } from "./effective.js";
import type { DroppedOverride } from "./override-repoint.js";
import { applySwap } from "./swap-transform.js";
import { createVersion, loadLatestContent, StaleBaseVersionError } from "./versions.js";

export interface PlanChangeResult {
  kind: "plan_change";
  overrideIds: number[];
  versionId: number | null;
  createdExerciseId: number | null;
  /** One-off swaps of later days that the new version could not keep. */
  droppedOverrides?: DroppedOverride[];
  /** Set by Undo; a second Undo then answers "Already undone." */
  undone?: boolean;
  /** Items a first log had marked done and the swap set back to planned, as they were. */
  reopened?: ReopenedItem[];
  /** The substitute offer whose button made this swap. */
  offerMessageId?: number;
}

export interface ReopenedItem {
  sessionDate: string;
  plannedItemId: number;
  status: (typeof sessionItems.$inferSelect)["status"];
  chosenExerciseId: number | null;
}

export type SwapOutcome = PlanChangeResult | { refused: string };

function dateWords(date: string, today: string): string {
  return date === today ? "today" : `on ${dateLabel(date)}`;
}

async function ensureExercise(
  tx: Q,
  r: ResolvedSwap,
  alias: string,
): Promise<{ id: number; created: boolean }> {
  if (!r.to.isNew) {
    if (r.to.id === null) throw new Error("Swap target has no id.");
    return { id: r.to.id, created: false };
  }
  const spec = r.to.newSpec;
  if (!spec) throw new Error("New exercise without a spec.");
  const [existing] = await tx
    .select({ id: exercises.id })
    .from(exercises)
    .where(eq(exercises.slug, r.to.slug));
  if (existing) return { id: existing.id, created: false };
  let equipmentId: number | null = null;
  if (spec.equipmentSlug) {
    const [eq1] = await tx
      .select({ id: equipment.id })
      .from(equipment)
      .where(eq(equipment.slug, spec.equipmentSlug));
    equipmentId = eq1?.id ?? null;
  }
  const [row] = await tx
    .insert(exercises)
    .values({
      slug: r.to.slug,
      name: r.to.name,
      aliases: alias ? [alias] : [],
      muscleGroup: spec.muscleGroup,
      type: spec.type,
      loadBasis: spec.loadBasis,
      equipmentId,
      isMainLift: false,
    })
    .returning({ id: exercises.id });
  if (!row) throw new Error("Failed to create exercise.");
  return { id: row.id, created: true };
}

async function insertOverrides(
  tx: Q,
  r: ResolvedSwap,
  toId: number,
  itemIds: number[],
): Promise<number[]> {
  const ids: number[] = [];
  for (const plannedItemId of itemIds) {
    const [row] = await tx
      .insert(sessionOverrides)
      .values({
        sessionDate: r.referenceDate,
        plannedItemId,
        replacedExerciseId: r.from.id,
        replacementExerciseId: toId,
      })
      .returning({ id: sessionOverrides.id });
    if (row) ids.push(row.id);
  }
  return ids;
}

async function existingOverride(tx: Q, r: ResolvedSwap, itemIds: number[]): Promise<boolean> {
  if (itemIds.length === 0) return false;
  const [o] = await tx
    .select({ id: sessionOverrides.id })
    .from(sessionOverrides)
    .where(
      and(
        eq(sessionOverrides.sessionDate, r.referenceDate),
        eq(sessionOverrides.replacedExerciseId, r.from.id),
        inArray(sessionOverrides.plannedItemId, itemIds),
      ),
    )
    .limit(1);
  return o !== undefined;
}

async function loggedFrom(tx: Q, r: ResolvedSwap): Promise<boolean> {
  const [g] = await tx
    .select({ id: logGroups.id })
    .from(logGroups)
    .where(and(eq(logGroups.sessionDate, r.referenceDate), eq(logGroups.exerciseId, r.from.id)))
    .limit(1);
  return g !== undefined;
}

/**
 * With some sets of the replaced exercise logged, the substitute takes the rest. null = nothing is
 * left, the item has no set count, or the log is not on it. Otherwise: the items the first log
 * marked done, now planned again.
 */
async function takeOver(
  tx: Q,
  r: ResolvedSwap,
  items: PlanDayItem[],
): Promise<ReopenedItem[] | null> {
  const rows = await loggedSets(
    tx,
    [r.referenceDate],
    items.map((i) => i.plannedItemId),
  );
  // A log that is not on these items (an extra) can't be split: refused, as with no set count.
  if (!rows.some((x) => x.exerciseId === r.from.id)) return null;
  const reopened: ReopenedItem[] = [];
  for (const item of items) {
    const mine = rows.filter((x) => x.plannedItemId === item.plannedItemId);
    const onOptions = mine.filter((x) => item.options.some((o) => o.id === x.exerciseId));
    const done = onOptions.reduce((sum, x) => sum + x.sets, 0);
    if (item.setsMax === null || done >= item.setsMax) return null;
    // Only the replaced exercise was logged here: the item is open again for its substitute.
    if (done === 0 || onOptions.some((x) => x.exerciseId !== r.from.id)) continue;
    const key = and(
      eq(sessionItems.sessionDate, r.referenceDate),
      eq(sessionItems.plannedItemId, item.plannedItemId),
    );
    const [row] = await tx
      .select({ status: sessionItems.status, chosenExerciseId: sessionItems.chosenExerciseId })
      .from(sessionItems)
      .where(key);
    if (row?.status !== "done") continue;
    await tx.update(sessionItems).set({ status: "planned" }).where(key);
    reopened.push({
      sessionDate: r.referenceDate,
      plannedItemId: item.plannedItemId,
      ...row,
    });
  }
  return reopened;
}

export async function executeSwap(
  tx: Q,
  r: ResolvedSwap,
  alias: string,
  today: string,
): Promise<SwapOutcome> {
  if (r.scope === null) throw new Error("A swap without a scope cannot be saved.");
  const logged = await loggedFrom(tx, r);
  const fromName = esc(r.from.name);
  const loggedReply = `You already logged ${fromName} ${dateWords(r.referenceDate, today)}; nothing changed.`;

  if (r.scope === "today") {
    if (r.referenceDate < today) {
      return {
        refused: `This card is for ${dateLabel(r.referenceDate)}, which has passed; nothing changed.`,
      };
    }
    if (r.todayItemIds.length === 0) {
      return { refused: `${fromName} isn't in the plan for that day; nothing changed.` };
    }
    // The card's item ids may belong to an older plan version: read the day again.
    const day = await planDayOn(tx, r.referenceDate);
    const dayItems = day.kind === "day" ? day.items : [];
    if (
      await existingOverride(
        tx,
        r,
        dayItems.map((i) => i.plannedItemId),
      )
    ) {
      return {
        refused: `${fromName} is already swapped ${dateWords(r.referenceDate, today)}; nothing changed.`,
      };
    }
    const holding = dayItems.filter((i) => i.options.some((o) => o.id === r.from.id));
    const itemIds = holding.map((i) => i.plannedItemId);
    if (itemIds.length === 0) return { refused: "The plan changed since the card; ask again." };
    const reopened = logged ? await takeOver(tx, r, holding) : [];
    if (reopened === null) return { refused: loggedReply };
    const to = await ensureExercise(tx, r, alias);
    const overrideIds = await insertOverrides(tx, r, to.id, itemIds);
    return {
      kind: "plan_change",
      overrideIds,
      versionId: null,
      createdExerciseId: to.created ? to.id : null,
      ...(reopened.length > 0 ? { reopened } : {}),
    };
  }

  // Rest of the plan.
  if (r.futureWeekdays.length === 0) {
    return { refused: `${fromName} isn't in a later session; use only today.` };
  }
  let weekdays: ResolvedSwap["referenceWeekday"][] | "all";
  if (r.days === "this_day") weekdays = [r.referenceWeekday];
  else if (r.days === "every_day" || (r.days === null && r.futureWeekdays.length <= 1)) {
    weekdays = "all";
  } else {
    return { refused: "Tell me which days to change, then confirm again." };
  }
  const tomorrow = addDays(today, 1);
  const effectiveFrom = r.referenceDate > tomorrow ? r.referenceDate : tomorrow;

  const owner = (await loadVersionIndex(tx)).versionFor(r.referenceDate);
  if (!owner) throw new Error("No plan found in the database.");

  const todayOverride = r.referenceDate === today && !logged && r.todayItemIds.length > 0;
  if (todayOverride && (await existingOverride(tx, r, r.todayItemIds))) {
    return {
      refused: `${fromName} is already swapped today; nothing changed.`,
    };
  }
  const latest = await loadLatestContent(tx, owner.planId);
  const to = await ensureExercise(tx, r, alias);

  const [fromRow] = await tx
    .select({ type: exercises.type })
    .from(exercises)
    .where(eq(exercises.id, r.from.id));
  const optionIds = [...new Set(latest.content.items.flatMap((i) => i.optionExerciseIds))];
  const rows = optionIds.length
    ? await tx
        .select({ id: exercises.id, type: exercises.type, isMainLift: exercises.isMainLift })
        .from(exercises)
        .where(inArray(exercises.id, optionIds))
    : [];
  const byId = new Map(rows.map((x) => [x.id, x]));
  const [toRow] = await tx
    .select({ id: exercises.id, type: exercises.type, isMainLift: exercises.isMainLift })
    .from(exercises)
    .where(eq(exercises.id, to.id));
  if (toRow) byId.set(to.id, toRow);

  const applied = applySwap(latest.content, {
    fromExerciseId: r.from.id,
    toExerciseId: to.id,
    fromDate: effectiveFrom,
    weekdays,
    clearHspuStep: fromRow?.type === "skill_ladder",
    hasBodyweightPlus: (ids) => ids.some((id) => byId.get(id)?.type === "bodyweight_plus"),
    rirFor: (item, newOptionIds, weekIsDeload) => {
      const { rir_min, rir_max } = computeRir({
        options: newOptionIds.flatMap((id) => {
          const o = byId.get(id);
          return o ? [{ type: o.type, is_main_lift: o.isMainLift }] : [];
        }),
        modifiers: item.modifiers as Modifier[],
        weekIsDeload,
      });
      return { rirMin: rir_min, rirMax: rir_max };
    },
  });

  let versionId: number;
  let droppedOverrides: DroppedOverride[];
  try {
    const v = await createVersion(tx, {
      planId: owner.planId,
      baseVersionId: latest.versionId,
      content: applied.content,
      effectiveFrom,
      reason: `swap ${r.from.name} → ${r.to.name}`,
      change: {
        kind: "swap",
        from: r.from.id,
        to: to.id,
        weekdays,
        fromDate: effectiveFrom,
      },
    });
    versionId = v.versionId;
    droppedOverrides = v.droppedOverrides;
  } catch (e) {
    if (e instanceof StaleBaseVersionError) {
      return { refused: "The plan changed meanwhile, try again." };
    }
    throw e;
  }

  let overrideIds: number[] = [];
  if (todayOverride) {
    overrideIds = await insertOverrides(tx, r, to.id, r.todayItemIds);
  }
  return {
    kind: "plan_change",
    overrideIds,
    versionId,
    createdExerciseId: to.created ? to.id : null,
    droppedOverrides,
  };
}
