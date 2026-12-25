/**
 * Everything the coach is told, computed here. Read only; reads are sequential on purpose (session
 * pooler). The plan comes through effective.ts, history through the progression loaders. No notes,
 * no raw class text, no photo ids.
 */
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { DateTime } from "luxon";
import { historyLine } from "../bot/query-format.js";
import { volumeSeries } from "../charts/series.js";
import {
  bodyweightLogs,
  classLogs,
  logEntries,
  logGroups,
  sessionItems,
} from "../db/schema/log.js";
import { exercises } from "../db/schema/plan.js";
import { readinessLogs } from "../db/schema/progression.js";
import { reviews } from "../db/schema/review.js";
import { trainingDate, weekdayOf } from "../domain/calendar.js";
import type { Db } from "../logging/db.js";
import { dateLabel } from "../logging/describe.js";
import { listMemory } from "../logging/memory.js";
import { loadVersionIndex, type PlanDay, planDaysFromIndex } from "../plan/effective.js";
import { addDays } from "../plan-import/build-plan.js";
import { hspuState } from "../progression/hspu.js";
import {
  loadExerciseInfos,
  loadGateEvents,
  loadHspuLadder,
  loadPullupExercise,
  loadSessionRecs,
  type PlanEnv,
} from "../progression/load-history.js";
import { gateState } from "../progression/pullup.js";
import { getExerciseHistory } from "../queries/history.js";
import { phaseBlocks } from "./periods.js";
import { type Progress, progressOf, spread } from "./trends.js";
import type { Review } from "./types.js";

/** A day with only these is not a missed session when nothing is logged. */
const NOT_TRAINING = new Set(["warmup", "mobility", "recovery"]);
export const isTrainingDay = (d: PlanDay) =>
  d.kind === "day" && d.items.some((i) => i.options.some((o) => !NOT_TRAINING.has(o.type)));
export const MAX_EXERCISES = 20;
export const MAX_LINES = 8;
/** More sessions of one exercise than any period can hold. */
const ALL_SESSIONS = 1000;
const MEMORY_CHARS = 4000;

export interface ExerciseFacts extends Progress {
  name: string;
  sessions: string[];
}

export interface ReviewFacts {
  period: {
    name: string;
    from: string;
    to: string;
    plan_weeks: number[];
    phases: string[];
    deload_weeks: number[];
    test_weeks: number[];
  };
  weeks: {
    starts: string;
    /** Training days of this week are still to come. */
    in_progress: boolean;
    plan_week: number | null;
    phase: string | null;
    planned_training_days: number;
    days_trained: number;
    planned_items_skipped: number;
    sets_per_muscle_group: Record<string, number>;
  }[];
  exercises: ExerciseFacts[];
  pullup_gate: string | null;
  hspu_step: string | null;
  readiness_days: { green: number; yellow: number; red: number; yellow_and_red: string[] };
  thursday_class: { thursdays: number; reported: number; times_heavy: Record<string, number> };
  bodyweight: { first: string; latest: string } | null;
  saved_by_user: { goals: string[]; limitations: string[]; preferences: string[] };
  next_block: { from: string; to: string; phases: string[]; exercises: string[] } | null;
  previous_review: {
    date: string;
    period: string;
    improved: string[];
    stuck: string[];
    changes: Review["changes"];
  } | null;
}

export interface FactsRequest {
  from: string;
  to: string;
  label: string;
  /** Today (training date): the gate and the HSPU step are as of now. */
  today: string;
}

const mondayOf = (date: string) =>
  DateTime.fromISO(date, { zone: "utc" }).startOf("week").toISODate() as string;

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

const unique = <T>(list: T[]) => [...new Set(list)];

/** Sets logged in the period; none means there is nothing to review. */
export async function hasLoggedSets(db: Db, from: string, to: string): Promise<boolean> {
  const rows = await db
    .select({ id: logEntries.id })
    .from(logEntries)
    .innerJoin(logGroups, eq(logGroups.id, logEntries.groupId))
    .where(and(gte(logGroups.sessionDate, from), lte(logGroups.sessionDate, to)))
    .limit(1);
  return rows.length > 0;
}

export async function loadFacts(db: Db, req: FactsRequest): Promise<ReviewFacts> {
  const { from, to } = req;
  const index: PlanEnv = await loadVersionIndex(db);
  const dates = datesBetween(from, to);
  const days = await planDaysFromIndex(db, index, dates);

  // History up to `to`, for every exercise with a log in the period.
  const logged = await db
    .selectDistinct({ id: exercises.id, name: exercises.name, group: exercises.muscleGroup })
    .from(logGroups)
    .innerJoin(exercises, eq(exercises.id, logGroups.exerciseId))
    .where(and(gte(logGroups.sessionDate, from), lte(logGroups.sessionDate, to)))
    .orderBy(asc(exercises.id));
  const ids = logged.map((e) => e.id);
  const infos = await loadExerciseInfos(db, ids);
  const recs = await loadSessionRecs(db, index, infos, ids, addDays(to, 1));
  const periodRecs = logged.map((e) => ({
    ...e,
    // Oldest first; an accepted HSPU advance has no sets and is not a session.
    recs: (recs.get(e.id) ?? []).filter((r) => r.date >= from && r.sets.length > 0).reverse(),
  }));

  const ladder = await loadHspuLadder(db);
  const stepNames = new Map(ladder.map((s) => [s.stepOrder, s.name]));
  const top = [...periodRecs].sort((a, b) => b.recs.length - a.recs.length).slice(0, MAX_EXERCISES);
  const exerciseFacts: ExerciseFacts[] = [];
  for (const e of top) {
    const info = infos[e.id];
    const history = await getExerciseHistory(db, e.id, {
      since: from,
      until: to,
      limit: ALL_SESSIONS,
      max: ALL_SESSIONS,
    });
    if (!info || !history) continue;
    exerciseFacts.push({
      name: e.name,
      sessions: spread([...history.sessions].reverse(), MAX_LINES).map((s) =>
        historyLine(history, s),
      ),
      ...progressOf(e.recs, info, stepNames),
    });
  }

  const classRows = await db
    .select({ date: classLogs.date, heavy: classLogs.heavyGroups })
    .from(classLogs)
    .where(and(gte(classLogs.date, from), lte(classLogs.date, to)));
  const skipped = await db
    .select({ date: sessionItems.sessionDate })
    .from(sessionItems)
    .where(
      and(
        eq(sessionItems.status, "skipped"),
        gte(sessionItems.sessionDate, from),
        lte(sessionItems.sessionDate, to),
      ),
    );

  // Weeks: calendar weeks of the period, numbered by the plan that owns them.
  const starts = unique(dates.map(mondayOf));
  const setRows = periodRecs.flatMap((e) =>
    e.recs.map((r) => ({
      week: starts.indexOf(mondayOf(r.date)) + 1,
      muscleGroup: e.group,
      type: (infos[e.id] as NonNullable<(typeof infos)[number]>).type,
      sets: r.sets.length,
    })),
  );
  const volume = volumeSeries(setRows, starts.length);
  const trained = unique([
    ...periodRecs.flatMap((e) => e.recs.map((r) => r.date)),
    ...classRows.map((c) => c.date),
  ]);
  // Today still counts as open until something is logged.
  const over = (d: string) => d < req.today || trained.includes(d);
  const weekInfo = starts.map((start) => index.weekOf(dates.find((d) => d >= start) as string));
  const weeks = starts.map((start, i) => {
    const inWeek = (d: string) => mondayOf(d) === start;
    return {
      starts: dateLabel(start),
      in_progress: addDays(start, 4) >= req.today,
      plan_week: weekInfo[i]?.week ?? null,
      phase: weekInfo[i]?.phase ?? null,
      planned_training_days: days.filter(
        (d) => d.kind === "day" && inWeek(d.date) && over(d.date) && isTrainingDay(d),
      ).length,
      days_trained: trained.filter(inWeek).length,
      planned_items_skipped: skipped.filter((s) => inWeek(s.date)).length,
      sets_per_muscle_group: Object.fromEntries(
        volume.filter((c) => c.week === i + 1).map((c) => [c.muscleGroup, c.sets]),
      ),
    };
  });
  const numbers = (keep: (w: NonNullable<(typeof weekInfo)[number]>) => boolean) =>
    weekInfo.flatMap((w) => (w && keep(w) ? [w.week] : []));

  const byDate = await readinessLevels(db, from, to);
  const count = (level: string) => [...byDate.values()].filter((l) => l === level).length;

  const bodyweight = await db
    .select({ date: bodyweightLogs.date, kg: bodyweightLogs.kg })
    .from(bodyweightLogs)
    .where(and(gte(bodyweightLogs.date, from), lte(bodyweightLogs.date, to)))
    .orderBy(asc(bodyweightLogs.date));
  const bw = (row: { date: string; kg: number }) => `${row.kg} kg on ${dateLabel(row.date)}`;

  const memory: ReviewFacts["saved_by_user"] = { goals: [], limitations: [], preferences: [] };
  let memoryChars = 0;
  for (const m of await listMemory(db)) {
    const list =
      m.kind === "goal"
        ? memory.goals
        : m.kind === "limitation"
          ? memory.limitations
          : m.kind === "preference"
            ? memory.preferences
            : null;
    if (!list) continue;
    memoryChars += m.content.length;
    if (memoryChars > MEMORY_CHARS) break;
    list.push(m.content);
  }

  const [previous] = await db
    .select({ result: reviews.result, label: reviews.label, at: reviews.finishedAt })
    .from(reviews)
    .where(eq(reviews.status, "sent"))
    .orderBy(desc(reviews.id))
    .limit(1);

  return {
    period: {
      name: req.label,
      from: dateLabel(from),
      to: dateLabel(to),
      plan_weeks: numbers(() => true),
      phases: unique(weekInfo.flatMap((w) => (w ? [w.phase] : []))),
      deload_weeks: numbers((w) => w.isDeload),
      test_weeks: numbers((w) => w.isTest),
    },
    weeks,
    exercises: exerciseFacts,
    pullup_gate: await pullupGate(db, index, req.today),
    hspu_step: await hspuStep(db, index, req.today, stepNames),
    readiness_days: {
      green: count("GREEN"),
      yellow: count("YELLOW"),
      red: count("RED"),
      yellow_and_red: [...byDate]
        .filter(([, level]) => level === "YELLOW" || level === "RED")
        .map(([date, level]) => `${dateLabel(date)} ${level}`),
    },
    thursday_class: {
      thursdays: dates.filter((d) => weekdayOf(d) === "thu" && over(d)).length,
      reported: classRows.length,
      times_heavy: Object.fromEntries(
        ["pull", "push", "legs"].map((g) => [
          g,
          classRows.filter((c) => c.heavy.includes(g)).length,
        ]),
      ),
    },
    bodyweight: bodyweight[0]
      ? { first: bw(bodyweight[0]), latest: bw(bodyweight.at(-1) as (typeof bodyweight)[number]) }
      : null,
    saved_by_user: memory,
    next_block: await nextBlock(db, index, to),
    previous_review: previous?.result
      ? {
          date: previous.at ? dateLabel(trainingDate(previous.at)) : "",
          period: previous.label,
          improved: previous.result.review.improved,
          stuck: previous.result.review.stuck,
          changes: previous.result.review.changes,
        }
      : null,
  };
}

/** Readiness: the level frozen for each day (the newest derived row wins), oldest first. */
export async function readinessLevels(db: Db, from: string, to: string) {
  const levels = await db
    .select({ date: readinessLogs.date, level: readinessLogs.level })
    .from(readinessLogs)
    .where(
      and(
        eq(readinessLogs.source, "derived"),
        gte(readinessLogs.date, from),
        lte(readinessLogs.date, to),
      ),
    )
    .orderBy(asc(readinessLogs.date), asc(readinessLogs.id));
  return new Map(levels.map((l) => [l.date, l.level]));
}

async function pullupGate(db: Db, env: PlanEnv, today: string): Promise<string | null> {
  const pullup = await loadPullupExercise(db);
  if (!pullup) return null;
  const gate = gateState(await loadGateEvents(db, env, pullup, addDays(today, 1)));
  const max = gate.lastBwMax === null ? "" : `, last bodyweight max ${gate.lastBwMax} reps`;
  return `${gate.open ? `open since ${dateLabel(gate.since as string)}` : "closed"}${max}`;
}

async function hspuStep(
  db: Db,
  env: PlanEnv,
  today: string,
  stepNames: Map<number, string>,
): Promise<string | null> {
  const rows = await db
    .select({ id: exercises.id })
    .from(exercises)
    .where(eq(exercises.type, "skill_ladder"))
    .orderBy(asc(exercises.id));
  const ids = rows.map((r) => r.id);
  const infos = await loadExerciseInfos(db, ids);
  const recs = await loadSessionRecs(db, env, infos, ids, addDays(today, 1));
  for (const id of ids) {
    const { stepOrder } = hspuState(recs.get(id) ?? []);
    if (stepOrder !== null) return stepNames.get(stepOrder) ?? null;
  }
  return null;
}

/** The block after the one `to` is in (or the next plan's first), with its first week's exercises. */
async function nextBlock(db: Db, env: PlanEnv, to: string): Promise<ReviewFacts["next_block"]> {
  const version = env.startedVersionFor(to);
  if (!version) return null;
  let block = phaseBlocks(env.weeksOf(version.versionId)).find((b) => b.from > to);
  const next = env.nextPlanAfter(version.planId);
  if (block && next && block.from >= next.startDate) block = undefined;
  if (!block && next) {
    // The next plan may start after a gap: its lowest version renders it.
    const first = env.startedVersionFor(next.startDate);
    block = first ? phaseBlocks(env.weeksOf(first.versionId))[0] : undefined;
  }
  if (!block) return null;
  const week = await planDaysFromIndex(db, env, datesBetween(block.from, addDays(block.from, 4)));
  return {
    from: dateLabel(block.from),
    to: dateLabel(block.last),
    phases: [block.phase],
    exercises: unique(
      week.flatMap((d) =>
        d.kind === "day"
          ? d.items.flatMap((i) => i.options.flatMap((o) => (o.type === "class" ? [] : [o.name])))
          : [],
      ),
    ),
  };
}
