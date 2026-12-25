/** Read-only plan facts for /plan and /next. */
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { Session, SessionItem } from "../bot/session.js";
import { exercises, plans, planVersions, planWeeks } from "../db/schema/plan.js";
import type { Db } from "../db/seed-plan.js";
import { planWeekFor, weekdayOf } from "../domain/calendar.js";
import { addDays, loadPlanContext } from "../logging/plan-context.js";
import type { Weekday } from "../plan-import/types.js";

export interface PlanPhase {
  fromWeek: number;
  toWeek: number;
  phase: string;
}

/** One saved plan change (version > 1 of the shown plan), names resolved. */
export interface PlanChangeLine {
  effectiveFrom: string;
  change:
    | { kind: "swap"; from: string; to: string; weekdays: Weekday[] | "all" }
    | { kind: "deload_earlier"; insertedWeek: number; droppedWeek: number | null };
}

export interface PlanOverview {
  status: "before_start" | "active" | "finished";
  startDate: string;
  /** Null unless the plan is active. */
  week: number | null;
  phase: string | null;
  weekStart: string | null;
  weekEnd: string | null;
  phases: PlanPhase[];
  nextDeload: { week: number; startDate: string } | null;
  nextTrainingDay: { date: string; weekday: Weekday; focus: string } | null;
  /** Oldest first. */
  changes: PlanChangeLine[];
  /** The plan after the shown one, if any. */
  nextPlan: { name: string; startDate: string } | null;
}

async function loadChanges(db: Db, planId: number): Promise<PlanChangeLine[]> {
  const rows = await db
    .select({ effectiveFrom: planVersions.effectiveFrom, change: planVersions.change })
    .from(planVersions)
    .where(and(eq(planVersions.planId, planId), gt(planVersions.version, 1)))
    .orderBy(asc(planVersions.version));
  const ids = rows.flatMap((r) => (r.change?.kind === "swap" ? [r.change.from, r.change.to] : []));
  const named = ids.length
    ? await db
        .select({ id: exercises.id, name: exercises.name })
        .from(exercises)
        .where(inArray(exercises.id, ids))
    : [];
  const names = new Map(named.map((e) => [e.id, e.name]));
  const out: PlanChangeLine[] = [];
  for (const r of rows) {
    const c = r.change;
    if (!c) continue;
    if (c.kind === "swap") {
      out.push({
        effectiveFrom: r.effectiveFrom,
        change: {
          kind: "swap",
          from: names.get(c.from) ?? "?",
          to: names.get(c.to) ?? "?",
          weekdays: c.weekdays,
        },
      });
    } else {
      out.push({ effectiveFrom: r.effectiveFrom, change: c });
    }
  }
  return out;
}

/** Consecutive weeks with the same phase name become one range. */
export function groupPhases(weeks: { week: number; phase: string }[]): PlanPhase[] {
  const out: PlanPhase[] = [];
  for (const w of [...weeks].sort((a, b) => a.week - b.week)) {
    const last = out[out.length - 1];
    if (last && last.phase === w.phase && last.toWeek === w.week - 1) last.toWeek = w.week;
    else out.push({ fromWeek: w.week, toWeek: w.week, phase: w.phase });
  }
  return out;
}

export async function getPlanOverview(db: Db, today: string): Promise<PlanOverview | null> {
  const ctx = await loadPlanContext(db, today);
  if (!ctx) return null;
  const weekRows = await db
    .select()
    .from(planWeeks)
    .where(eq(planWeeks.planVersionId, ctx.versionId))
    .orderBy(asc(planWeeks.week));
  const phases = groupPhases(weekRows);
  const status = planWeekFor(today, ctx.startDate, ctx.weeks);
  const current = status.status === "active" ? weekRows.find((w) => w.week === status.week) : null;

  const next = ctx.index.nextPlanAfter(ctx.planId);
  const [nextRow] = next
    ? await db.select({ name: plans.name }).from(plans).where(eq(plans.id, next.planId))
    : [];

  // The deload that is running or coming next (this week counts).
  const fromWeek =
    status.status === "active" ? status.week : status.status === "finished" ? Infinity : 1;
  // A plan that overlaps the next one stops at its start.
  const deload = weekRows.find(
    (w) => w.isDeload && w.week >= fromWeek && (!next || w.startDate < next.startDate),
  );

  // Next training day: today onwards (weekdays only). Each date is read under the plan that owns
  // it, so the last weekend of a plan finds the first day of the next plan, also after a gap.
  let nextTrainingDay: PlanOverview["nextTrainingDay"] = null;
  if (status.status !== "finished") {
    let date = status.status === "before_start" ? ctx.startDate : today;
    for (let i = 0; i < 10; i += 1, date = addDays(date, 1)) {
      const version = ctx.index.versionFor(date);
      if (!version) break;
      if (date < version.startDate) date = version.startDate;
      const weekday = weekdayOf(date);
      const s = planWeekFor(date, version.startDate, version.weeks);
      if (s.status === "finished") break;
      if (weekday && s.status === "active") {
        nextTrainingDay = { date, weekday, focus: ctx.index.focusOf(version.planId, weekday) };
        break;
      }
    }
  }

  return {
    status: status.status,
    startDate: ctx.startDate,
    week: current?.week ?? null,
    phase: current?.phase ?? null,
    weekStart: current?.startDate ?? null,
    weekEnd: current ? addDays(current.startDate, 6) : null,
    phases,
    nextDeload: deload ? { week: deload.week, startDate: deload.startDate } : null,
    nextTrainingDay,
    changes: await loadChanges(db, ctx.planId),
    nextPlan: next && nextRow ? { name: nextRow.name, startDate: next.startDate } : null,
  };
}

export type NextItem =
  | {
      kind: "item";
      item: SessionItem;
      extras: SessionItem[];
      /** 1-based position among the day's main items, and how many there are. */
      position: number;
      total: number;
    }
  | { kind: "before_start"; startDate: string }
  | { kind: "all_done" | "rest" | "finished" };

/** First open main item of the day (class exposure never counts), with its "+" extras. */
export function nextItem(session: Session, hidden: ReadonlySet<number> = new Set()): NextItem {
  if (session.kind === "rest") return { kind: "rest" };
  if (session.kind === "before_start") {
    return { kind: "before_start", startDate: session.startDate };
  }
  if (session.kind === "finished") return { kind: "finished" };
  // Items today's readiness level or /short took out of the list are not "next".
  const mains = session.items.filter((i) => i.subItem === 0 && !hidden.has(i.plannedItemId));
  const item = mains.find(
    (i) => i.status === "planned" && !i.options.some((o) => o.slug === "class_exposure"),
  );
  if (!item) return { kind: "all_done" };
  const extras = session.items.filter((e) => e.subItem > 0 && e.itemOrder === item.itemOrder);
  return { kind: "item", item, extras, position: mains.indexOf(item) + 1, total: mains.length };
}
