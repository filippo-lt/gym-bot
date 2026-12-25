/**
 * The facts of a coach question, computed here. Read only; reads are sequential on purpose (session
 * pooler). The plan comes through effective.ts, history through the progression loaders. No notes,
 * no class text.
 */
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { historyLine } from "../bot/query-format.js";
import { volumeSeries } from "../charts/series.js";
import { classLogs, logGroups } from "../db/schema/log.js";
import { exercises } from "../db/schema/plan.js";
import { reviews } from "../db/schema/review.js";
import { trainingDate } from "../domain/calendar.js";
import { findExtraGuide } from "../exercise-guide/find.js";
import { type ExerciseGuide, GUIDES } from "../exercise-guide/guides.js";
import { relevantLimits } from "../exercise-guide/limits.js";
import type { Db } from "../logging/db.js";
import { dateLabel } from "../logging/describe.js";
import { listMemory } from "../logging/memory.js";
import type { GetCoachFactsInput, ReadResult } from "../logging/types.js";
import { loadVersionIndex, type PlanDay, planDaysFromIndex } from "../plan/effective.js";
import { addDays } from "../plan-import/build-plan.js";
import { loadExerciseInfos, loadSessionRecs, type PlanEnv } from "../progression/load-history.js";
import { lookupExercise } from "../queries/exercise-lookup.js";
import { getExerciseHistory } from "../queries/history.js";
import { notFound } from "../queries/read-tools.js";
import { datesBetween, isTrainingDay, readinessLevels } from "../review/facts.js";
import { guideFallback } from "./answer.js";

const PAST_DAYS = 14;
const NEXT_DAYS = 7;
const HISTORY_DAYS = 28;
const HISTORY_SESSIONS = 3;
const REVIEW_DAYS = 30;

const unique = <T>(list: T[]) => [...new Set(list)];

interface Target {
  /** Null for something that is not an exercise in the database. */
  id: number | null;
  name: string;
  names: string[];
  muscles: string;
  guide: ExerciseGuide | null;
}

export type CoachFacts = ReadResult & { fallback: string | null };

export async function readCoachFacts(
  db: Db,
  now: Date,
  input: GetCoachFactsInput,
): Promise<CoachFacts> {
  let target: Target | null = null;
  if (input.exercise) {
    const extra = findExtraGuide(input.exercise.said);
    if (extra) {
      target = {
        id: null,
        name: extra.name,
        names: [extra.name, ...extra.aliases],
        muscles: extra.guide.muscles,
        guide: extra.guide,
      };
    } else {
      const found = await lookupExercise(db, input.exercise.said, input.exercise.slug);
      if (found.kind !== "ok") return { ...notFound(found), fallback: null };
      const { id, slug, name, aliases } = found.exercise;
      const guide = Object.hasOwn(GUIDES, slug) ? (GUIDES[slug] ?? null) : null;
      const [row] = await db
        .select({ group: exercises.muscleGroup })
        .from(exercises)
        .where(eq(exercises.id, id));
      target = {
        id,
        name,
        names: [name, ...aliases],
        muscles: guide?.muscles ?? row?.group ?? "",
        guide,
      };
    }
  }

  const today = trainingDate(now);
  const index: PlanEnv = await loadVersionIndex(db);
  const past = datesBetween(addDays(today, 1 - PAST_DAYS), today);
  const next = datesBetween(today, addDays(today, NEXT_DAYS - 1));
  const pastDays = await planDaysFromIndex(db, index, past);
  const nextDays = await planDaysFromIndex(db, index, next);

  return {
    facts: {
      found: true,
      ...(target ? { exercise: await exerciseFacts(db, today, target, nextDays) } : {}),
      last_14_days: await recentDays(db, index, past, pastDays, today),
      hard_sets_last_28_days: await hardSets(db, index, today),
      next_7_days: nextDays.flatMap((d) => {
        if (d.kind !== "day") return [];
        const names = unique(
          d.items.flatMap((i) => i.options.flatMap((o) => (o.type === "class" ? [] : [o.name]))),
        );
        return names.length ? [{ date: dateLabel(d.date), exercises: names }] : [];
      }),
      last_review: await lastReview(db, now),
    },
    // A coach answer has its own checks and fallback (see coach/answer.ts).
    fallbackHtml: null,
    fallback: target?.guide ? guideFallback(target.name, target.guide) : null,
  };
}

async function exerciseFacts(db: Db, today: string, target: Target, nextDays: PlanDay[]) {
  const limitations = (await listMemory(db))
    .filter((m) => m.kind === "limitation")
    .map((m) => m.content);
  const history =
    target.id === null
      ? null
      : await getExerciseHistory(db, target.id, {
          since: addDays(today, 1 - HISTORY_DAYS),
          until: today,
          limit: HISTORY_SESSIONS,
        });
  return {
    name: target.name,
    muscles: target.muscles,
    tips: target.guide?.cues ?? [],
    common_mistake: target.guide?.mistake ?? null,
    note: target.guide?.note ?? null,
    limitations: relevantLimits(limitations, target.guide ?? { joints: [] }, target.names),
    last_sessions: history ? history.sessions.map((s) => historyLine(history, s)) : [],
    planned_next_7_days: nextDays.flatMap((d) =>
      d.kind === "day" && d.items.some((i) => i.options.some((o) => o.id === target.id))
        ? [dateLabel(d.date)]
        : [],
    ),
  };
}

async function recentDays(db: Db, index: PlanEnv, dates: string[], days: PlanDay[], today: string) {
  const from = dates[0] as string;
  const logged = await db
    .selectDistinct({ id: exercises.id, name: exercises.name })
    .from(logGroups)
    .innerJoin(exercises, eq(exercises.id, logGroups.exerciseId))
    .where(and(gte(logGroups.sessionDate, from), lte(logGroups.sessionDate, today)))
    .orderBy(asc(exercises.id));
  const ids = logged.map((e) => e.id);
  const infos = await loadExerciseInfos(db, ids);
  const recs = await loadSessionRecs(db, index, infos, ids, addDays(today, 1));
  const classes = await db
    .select({ date: classLogs.date, heavy: classLogs.heavyGroups })
    .from(classLogs)
    .where(and(gte(classLogs.date, from), lte(classLogs.date, today)));
  const levels = await readinessLevels(db, from, today);

  const perDay = dates.flatMap((date) => {
    const done = logged.flatMap((e) => {
      const sets = (recs.get(e.id) ?? [])
        .filter((r) => r.date === date)
        .reduce((sum, r) => sum + r.sets.length, 0);
      return sets > 0 ? [{ name: e.name, sets }] : [];
    });
    const heavy = classes.find((c) => c.date === date)?.heavy;
    if (done.length === 0 && !heavy) return [];
    return [{ date, exercises: done, ...(heavy ? { thursday_class_heavy: heavy } : {}) }];
  });
  return {
    logged: perDay.map((d) => ({ ...d, date: dateLabel(d.date) })),
    planned_days_not_logged: days.flatMap((d) =>
      d.kind === "day" &&
      d.date < today &&
      isTrainingDay(d) &&
      // A class without a report may still have happened.
      d.items.some((i) => i.options.some((o) => o.type !== "class")) &&
      !perDay.some((p) => p.date === d.date)
        ? [dateLabel(d.date)]
        : [],
    ),
    yellow_and_red_days: [...levels]
      .filter(([, level]) => level === "YELLOW" || level === "RED")
      .map(([date, level]) => `${dateLabel(date)} ${level}`),
  };
}

/** Logged hard sets per muscle group, for "enough back compared to chest?". */
async function hardSets(db: Db, index: PlanEnv, today: string): Promise<Record<string, number>> {
  const from = addDays(today, 1 - HISTORY_DAYS);
  const logged = await db
    .selectDistinct({ id: exercises.id, group: exercises.muscleGroup })
    .from(logGroups)
    .innerJoin(exercises, eq(exercises.id, logGroups.exerciseId))
    .where(and(gte(logGroups.sessionDate, from), lte(logGroups.sessionDate, today)))
    .orderBy(asc(exercises.id));
  const ids = logged.map((e) => e.id);
  const infos = await loadExerciseInfos(db, ids);
  const recs = await loadSessionRecs(db, index, infos, ids, addDays(today, 1));
  const cells = volumeSeries(
    logged.flatMap((e) =>
      (recs.get(e.id) ?? [])
        .filter((r) => r.date >= from)
        .map((r) => ({
          week: 1,
          muscleGroup: e.group,
          type: (infos[e.id] as NonNullable<(typeof infos)[number]>).type,
          sets: r.sets.length,
        })),
    ),
    1,
  );
  return Object.fromEntries(cells.map((c) => [c.muscleGroup, c.sets]));
}

async function lastReview(db: Db, now: Date) {
  const [row] = await db
    .select({ result: reviews.result, at: reviews.finishedAt })
    .from(reviews)
    .where(eq(reviews.status, "sent"))
    .orderBy(desc(reviews.id))
    .limit(1);
  if (!row?.result || !row.at) return null;
  if (now.getTime() - row.at.getTime() > REVIEW_DAYS * 24 * 3600 * 1000) return null;
  const { stuck, changes } = row.result.review;
  return { date: dateLabel(trainingDate(row.at)), stuck, changes };
}
