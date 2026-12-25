/** The periods a review can cover. Pure: weeks and dates come from the version index of effective.ts. */
import { DateTime } from "luxon";
import { lastDateOf, type VersionIndex, type WeekInfo } from "../plan/effective.js";
import { addDays } from "../plan-import/build-plan.js";
import { groupPhases } from "../queries/plan-overview.js";

type Index = Pick<VersionIndex, "startedVersionFor" | "weeksOf">;

export interface Block {
  fromWeek: number;
  toWeek: number;
  phase: string;
  /** Monday of the first week. */
  from: string;
  /** Sunday of the last week. */
  last: string;
}

export interface Period {
  kind: "phase" | "recent" | "plan";
  planId: number;
  from: string;
  to: string;
  label: string;
  /** The text of its /review button. */
  button: string;
}

/** Runs of one phase name; a one-week phase (deload, taper, test) joins the block before it. */
export function phaseBlocks(weeks: WeekInfo[]): Block[] {
  const merged: { fromWeek: number; toWeek: number; phase: string }[] = [];
  for (const p of groupPhases(weeks)) {
    const last = merged.at(-1);
    if (last && p.fromWeek === p.toWeek) last.toWeek = p.toWeek;
    else merged.push({ ...p });
  }
  const start = (week: number) => (weeks.find((w) => w.week === week) as WeekInfo).startDate;
  return merged.map((b) => ({ ...b, from: start(b.fromWeek), last: addDays(start(b.toWeek), 6) }));
}

const weeksText = (b: Block) =>
  b.fromWeek === b.toWeek ? `week ${b.fromWeek}` : `weeks ${b.fromWeek}–${b.toWeek}`;

export const phaseLabel = (b: Block) => `the ${b.phase} phase (${weeksText(b)})`;

const mondayOf = (date: string) =>
  DateTime.fromISO(date, { zone: "utc" }).startOf("week").toISODate() as string;

/**
 * What can be reviewed on `today`: this phase, the last 4 weeks and the whole plan; after a plan
 * ended (until the next one starts) its last phase and the whole of it. Empty before the first
 * plan. No period reaches past today, and two with the same dates are offered once.
 */
export function offeredPeriods(index: Index, today: string): Period[] {
  const version = index.startedVersionFor(today);
  if (!version) return [];
  const blocks = phaseBlocks(index.weeksOf(version.versionId));
  const planId = version.planId;
  const planLast = lastDateOf(version);
  const over = today > planLast;
  const block = over ? blocks.at(-1) : blocks.filter((b) => b.from <= today).at(-1);
  if (!block) return [];
  const end = (last: string) => (last < today ? last : today);
  const periods: Period[] = [
    {
      kind: "phase",
      planId,
      from: block.from,
      to: end(block.last),
      label: phaseLabel(block),
      button: over ? "Last phase" : "This phase",
    },
  ];
  if (!over) {
    const monday = addDays(mondayOf(today), -21);
    periods.push({
      kind: "recent",
      planId,
      // Four calendar weeks, the running one included, never before the plan.
      from: monday < version.startDate ? version.startDate : monday,
      to: today,
      label: "the last 4 weeks",
      button: "Last 4 weeks",
    });
  }
  periods.push({
    kind: "plan",
    planId,
    from: version.startDate,
    to: end(planLast),
    label: over ? "the last plan" : "the whole plan",
    button: over ? "Last plan" : "Whole plan",
  });
  return periods.filter(
    (p, i) => periods.findIndex((q) => q.from === p.from && q.to === p.to) === i,
  );
}

/** The phase block whose last day is `date`, or null. */
export function blockEndingOn(index: Index, date: string): (Block & { planId: number }) | null {
  const version = index.startedVersionFor(date);
  if (!version) return null;
  const block = phaseBlocks(index.weeksOf(version.versionId)).find((b) => b.last === date);
  return block ? { ...block, planId: version.planId } : null;
}
