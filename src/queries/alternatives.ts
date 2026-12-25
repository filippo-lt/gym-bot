/** Read-only facts for "alternative to X?" questions. Claude proposes; code supplies facts. */
import { and, arrayOverlaps, eq, inArray, ne } from "drizzle-orm";
import { WEEKDAY_ORDER } from "../bot/session.js";
import { equipment, exercises, plannedItemOptions, plannedItems } from "../db/schema/plan.js";
import { trainingDate } from "../domain/calendar.js";
import type { Db } from "../logging/db.js";
import { listMemory } from "../logging/memory.js";
import { versionOn } from "../plan/effective.js";
import { addDays } from "../plan-import/build-plan.js";
import { CATALOG_BY_SLUG, PLAN_NAME_MAP } from "../plan-import/exercise-catalog.js";
import { FRONT_LEVER_STEPS } from "../plan-import/exercise-library.js";
import type { Priority, Weekday } from "../plan-import/types.js";

export interface AlternativeFacts {
  exercise: {
    slug: string;
    name: string;
    type: string;
    loadBasis: string | null;
    muscleGroup: string;
    equipment: string | null;
  };
  /** Movement tags of the planned items that use this exercise, else the catalog's. */
  movementTags: string[];
  plannedIn: { weekday: Weekday; block: string; planName: string; priority: Priority }[];
  /**
   * Other exercises in the database that share a movement tag (planned items or the catalog);
   * without a tag, the same muscle group.
   */
  samePatternInCatalog: { slug: string; name: string; equipment: string | null }[];
  limitations: string[];
  preferences: string[];
}

/** Tags that describe the movement, not the role or logistics of an item. */
const NON_MOVEMENT_TAGS = new Set([
  "warmup",
  "mobility",
  "class",
  "recovery",
  "accessory",
  "prehab",
  "hiit",
  "skill_strength",
  "skill_practice",
  "front_lever",
]);
const MAX_SAME_PATTERN = 15;
/** Types that can stand in for each other when there is no movement tag. */
export const STRENGTH_TYPES = new Set(["weighted", "bodyweight_reps", "bodyweight_plus", "timed"]);
export const FRONT_LEVER_SLUGS = new Set(FRONT_LEVER_STEPS.map((s) => s.slug));

/** Catalog tags per slug. An OR name counts only when its options train the same muscle group with one tag. */
const CATALOG_TAGS = new Map<string, string[]>();
for (const { options, tags } of Object.values(PLAN_NAME_MAP)) {
  const groups = new Set(options.map((s) => CATALOG_BY_SLUG.get(s)?.muscle_group));
  if (options.length > 1 && (groups.size > 1 || tags.length > 1)) continue;
  for (const slug of options) {
    CATALOG_TAGS.set(slug, [...new Set([...(CATALOG_TAGS.get(slug) ?? []), ...tags])]);
  }
}

/**
 * "Where it is planned" comes from the version effective on `today`, for dates from today on.
 * One-off swaps are not looked at: this is a cheap overview, not the day's session.
 */
export async function getAlternativeFacts(
  db: Db,
  exercise: { id: number },
  today: string = trainingDate(new Date()),
): Promise<AlternativeFacts | null> {
  const [ex] = await db
    .select({ e: exercises, equipmentName: equipment.name })
    .from(exercises)
    .leftJoin(equipment, eq(equipment.id, exercises.equipmentId))
    .where(eq(exercises.id, exercise.id));
  if (!ex) return null;

  const version = await versionOn(db, today);
  const optionRows = await db
    .select({ itemId: plannedItemOptions.plannedItemId })
    .from(plannedItemOptions)
    .where(eq(plannedItemOptions.exerciseId, exercise.id));
  const itemIds = [...new Set(optionRows.map((r) => r.itemId))];
  // Movement tags come from every version, so a swapped-away exercise still has a pattern.
  const items = itemIds.length
    ? await db.select().from(plannedItems).where(inArray(plannedItems.id, itemIds))
    : [];
  // Plan week N starts on startDate + 7 * (N - 1). Planned = version effective today, from today on.
  const upcoming = items.filter(
    (i) =>
      version !== null &&
      i.planVersionId === version.versionId &&
      addDays(version.startDate, 7 * (i.week - 1) + WEEKDAY_ORDER.indexOf(i.weekday)) >= today,
  );

  // How many options each of those items has: an OR item mixes the tags of its options.
  const allOptions = itemIds.length
    ? await db
        .select({ itemId: plannedItemOptions.plannedItemId })
        .from(plannedItemOptions)
        .where(inArray(plannedItemOptions.plannedItemId, itemIds))
    : [];
  const optionCount = new Map<number, number>();
  for (const o of allOptions) optionCount.set(o.itemId, (optionCount.get(o.itemId) ?? 0) + 1);

  const movement = (tags: string[]) => tags.filter((t) => !NON_MOVEMENT_TAGS.has(t));
  const singles = items.filter((i) => optionCount.get(i.id) === 1);
  const tagSource = singles.length > 0 ? singles : items;
  const tags = items.length > 0 ? tagSource.flatMap((i) => i.tags) : CATALOG_TAGS.get(ex.e.slug);
  const movementTags = [...new Set(movement(tags ?? []))];

  const seen = new Set<string>();
  const plannedIn: AlternativeFacts["plannedIn"] = [];
  for (const i of [...upcoming].sort((a, b) => a.week - b.week || a.itemOrder - b.itemOrder)) {
    const key = `${i.weekday}|${i.block}|${i.planName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    plannedIn.push({
      weekday: i.weekday,
      block: i.block,
      planName: i.planName,
      priority: i.priority as Priority,
    });
  }

  const samePatternInCatalog = (await samePattern(db, ex.e, movementTags, version?.versionId))
    .slice(0, MAX_SAME_PATTERN)
    .map(({ slug, name, equipment }) => ({ slug, name, equipment }));

  const memory = await listMemory(db);
  return {
    exercise: {
      slug: ex.e.slug,
      name: ex.e.name,
      type: ex.e.type,
      loadBasis: ex.e.loadBasis,
      muscleGroup: ex.e.muscleGroup,
      equipment: ex.equipmentName,
    },
    movementTags,
    plannedIn,
    samePatternInCatalog,
    limitations: memory.filter((m) => m.kind === "limitation").map((m) => m.content),
    preferences: memory.filter((m) => m.kind === "preference").map((m) => m.content),
  };
}

/** Every exercise of the same pattern, best first. */
export async function samePattern(
  db: Db,
  self: { id: number; slug: string; muscleGroup: string },
  movementTags: string[],
  versionId: number | undefined,
) {
  const all = await db
    .select({
      id: exercises.id,
      slug: exercises.slug,
      name: exercises.name,
      type: exercises.type,
      muscleGroup: exercises.muscleGroup,
      equipmentName: equipment.name,
    })
    .from(exercises)
    .leftJoin(equipment, eq(equipment.id, exercises.equipmentId))
    .where(ne(exercises.id, self.id));

  const planned =
    versionId === undefined
      ? []
      : await db
          .select({ id: plannedItemOptions.exerciseId })
          .from(plannedItems)
          .innerJoin(plannedItemOptions, eq(plannedItemOptions.plannedItemId, plannedItems.id))
          .where(eq(plannedItems.planVersionId, versionId));
  const plannedIds = new Set(planned.map((r) => r.id));

  let matches: (e: (typeof all)[number]) => boolean;
  if (FRONT_LEVER_SLUGS.has(self.slug) && movementTags.length === 0) {
    matches = (e) =>
      e.muscleGroup === self.muscleGroup &&
      (CATALOG_TAGS.get(e.slug)?.includes("skill_strength") ?? false);
  } else if (movementTags.length === 0) {
    matches = (e) => e.muscleGroup === self.muscleGroup && STRENGTH_TYPES.has(e.type);
  } else {
    const inPlan = await plannedWithTags(db, movementTags, versionId);
    matches = (e) =>
      inPlan.has(e.id) ||
      (CATALOG_TAGS.get(e.slug)?.some((t) => movementTags.includes(t)) ?? false);
  }

  const rank = (e: (typeof all)[number]) =>
    (e.muscleGroup === self.muscleGroup ? 0 : 2) + (plannedIds.has(e.id) ? 0 : 1);
  return all
    .filter(matches)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .map((e) => ({ id: e.id, slug: e.slug, name: e.name, equipment: e.equipmentName }));
}

/** Exercises of the version's single-option items: an OR item would pull in another pattern. */
async function plannedWithTags(
  db: Db,
  movementTags: string[],
  versionId: number | undefined,
): Promise<Set<number>> {
  if (versionId === undefined) return new Set();
  const rows = await db
    .select({ itemId: plannedItems.id, id: plannedItemOptions.exerciseId })
    .from(plannedItems)
    .innerJoin(plannedItemOptions, eq(plannedItemOptions.plannedItemId, plannedItems.id))
    .where(
      and(
        arrayOverlaps(plannedItems.tags, movementTags),
        eq(plannedItems.planVersionId, versionId),
      ),
    );
  const counts = new Map<number, number>();
  for (const r of rows) counts.set(r.itemId, (counts.get(r.itemId) ?? 0) + 1);
  return new Set(rows.filter((r) => counts.get(r.itemId) === 1).map((r) => r.id));
}
