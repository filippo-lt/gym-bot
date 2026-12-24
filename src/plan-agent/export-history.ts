/**
 * The logged history as a plan agent export. Read only, in one snapshot; reads are sequential on
 * purpose (session pooler pipelining hazard). History comes through the progression loaders, so
 * this file never queries the plan tables itself. Free text (notes, raw class text, photo ids, parsed
 * moves) is never selected.
 */
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { bodyweightLogs, classLogs, logGroups } from "../db/schema/log.js";
import { exercises } from "../db/schema/plan.js";
import { readinessLogs } from "../db/schema/progression.js";
import type { Db } from "../logging/db.js";
import { CATALOG_BY_SLUG } from "../plan-import/exercise-catalog.js";
import type { HspuStep } from "../plan-import/types.js";
import {
  addDays,
  loadExerciseInfos,
  loadHspuLadder,
  loadPlanEnv,
  loadSessionRecs,
} from "../progression/load-history.js";
import type { ReadinessLevel, SessionRec } from "../progression/types.js";
import { type GoalsFile, type TrainingExport, trainingExportSchema } from "./export-schema.js";

/** A problem the user can act on; the message is safe to print. */
export class ExportError extends Error {}

export type LeftOut = NonNullable<TrainingExport["left_out"]>;

type Session = TrainingExport["sessions"][number];

export interface ExportOptions {
  goals: GoalsFile;
  /** The seed ladder: the host checks the export and computes the summary with it. */
  ladder: HspuStep[];
  /** Inclusive; default: all history. */
  from?: string;
  /** Inclusive; becomes `as_of`. */
  to: string;
}

export async function exportHistory(
  db: Db,
  opts: ExportOptions,
): Promise<{ data: TrainingExport; leftOut: LeftOut }> {
  const { from, to, ladder } = opts;
  if (from && from > to) throw new ExportError(`--from ${from} is after --to ${to}.`);
  const inRange = (date: string) => date <= to && (!from || date >= from);

  return db.transaction(
    async (tx) => {
      const env = await loadPlanEnv(tx);
      if (!env) {
        throw new ExportError(
          "No plan in the database: the plan weeks of the history are unknown.",
        );
      }

      const logged = await tx
        .selectDistinct({ id: logGroups.exerciseId })
        .from(logGroups)
        .where(
          and(lte(logGroups.sessionDate, to), from ? gte(logGroups.sessionDate, from) : undefined),
        );
      // An accepted HSPU advance counts even with no log of the exercise in the range.
      const ladders = await tx
        .select({ id: exercises.id })
        .from(exercises)
        .where(eq(exercises.type, "skill_ladder"));
      const ids = [...new Set([...logged, ...ladders].map((r) => r.id))];
      const names = ids.length
        ? await tx
            .select({
              id: exercises.id,
              slug: exercises.slug,
              name: exercises.name,
              muscleGroup: exercises.muscleGroup,
            })
            .from(exercises)
            .where(inArray(exercises.id, ids))
            .orderBy(asc(exercises.slug))
        : [];
      const infos = await loadExerciseInfos(tx, ids);
      const recs = await loadSessionRecs(tx, env, infos, ids, addDays(to, 1));
      const stepSlugs = new Map((await loadHspuLadder(tx)).map((s) => [s.stepOrder, s.slug]));
      const known = new Set(ladder.map((s) => s.slug));

      const weights = await tx
        .select({ date: bodyweightLogs.date, kg: bodyweightLogs.kg })
        .from(bodyweightLogs)
        .where(
          and(lte(bodyweightLogs.date, to), from ? gte(bodyweightLogs.date, from) : undefined),
        );
      const derived = await tx
        .select({ date: readinessLogs.date, level: readinessLogs.level })
        .from(readinessLogs)
        .where(
          and(
            eq(readinessLogs.source, "derived"),
            lte(readinessLogs.date, to),
            from ? gte(readinessLogs.date, from) : undefined,
          ),
        )
        .orderBy(asc(readinessLogs.id));
      const classes = await tx
        .select({ date: classLogs.date, heavy: classLogs.heavyGroups })
        .from(classLogs)
        .where(and(lte(classLogs.date, to), from ? gte(classLogs.date, from) : undefined))
        .orderBy(asc(classLogs.date));

      // In slug order per exercise, oldest first, so the stable date sort gives (date, slug).
      const all: { slug: string; rec: SessionRec }[] = [];
      const leftOut: LeftOut = [];
      for (const ex of names) {
        const own = (recs.get(ex.id) ?? []).filter((r) => inRange(r.date)).reverse();
        if (CATALOG_BY_SLUG.has(ex.slug)) {
          all.push(...own.map((rec) => ({ slug: ex.slug, rec })));
          continue;
        }
        const sessions = own.filter((r) => r.sets.length > 0).length;
        if (sessions > 0) {
          leftOut.push({ exercise: ex.name, muscle_group: ex.muscleGroup, sessions });
        }
      }
      all.sort((a, b) => a.rec.date.localeCompare(b.rec.date));

      // Bodyweight: the logged one, else the one stored with a session of that date.
      const bodyweight = new Map(weights.map((w) => [w.date, w.kg]));
      for (const { rec } of all) {
        if (rec.bwKg != null && !bodyweight.has(rec.date)) bodyweight.set(rec.date, rec.bwKg);
      }
      const byDate = [...bodyweight].sort(([a], [b]) => a.localeCompare(b));
      const bwOn = (date: string) => byDate.filter(([d]) => d <= date).at(-1)?.[1] ?? null;

      // Readiness: the latest derived (frozen) row, else the level of a session of that date.
      const frozen = new Map(derived.map((r) => [r.date, r.level as ReadinessLevel | null]));
      const levels = new Map<string, ReadinessLevel>();
      for (const [date, level] of frozen) if (level) levels.set(date, level);
      for (const { rec } of all) {
        if (rec.readiness && !levels.has(rec.date)) levels.set(rec.date, rec.readiness);
      }

      const sessions = all.map(({ slug, rec }): Session => {
        const info = infos[rec.exerciseId];
        let hspuStep: string | undefined;
        if (rec.hspuStepOrder != null) {
          hspuStep = stepSlugs.get(rec.hspuStepOrder);
          if (!hspuStep || !known.has(hspuStep)) {
            throw new ExportError(
              `HSPU step "${hspuStep ?? rec.hspuStepOrder}" is in the database but not in seed/hspu-ladder.json.`,
            );
          }
        }
        // Only load math reads the bodyweight of a session.
        const needsBw = info?.type === "bodyweight_plus" || info?.loadBasis === "bodyweight_plus";
        const level = levels.get(rec.date) ?? null;
        return {
          date: rec.date,
          week: rec.week,
          is_deload: rec.isDeload,
          is_test: rec.isTest,
          exercise: slug,
          ...(hspuStep ? { hspu_step: hspuStep } : {}),
          ...(rec.source === "import" ? { source: rec.source } : {}),
          ...(rec.perSetUnknown ? { per_set_unknown: true } : {}),
          ...(rec.padHeight != null ? { pad_height: rec.padHeight } : {}),
          ...(needsBw && rec.bwKg !== bwOn(rec.date) ? { bw_kg: rec.bwKg } : {}),
          ...(rec.readiness !== level ? { readiness: rec.readiness } : {}),
          sets: rec.sets.map((s) => ({
            reps: s.reps,
            load_kg: s.loadKg,
            added_kg: s.addedKg,
            assist_kg: s.assistKg,
            rir: s.rir,
            duration_s: s.durationS,
            clean: s.clean,
            ...(s.rirPlus ? { rir_plus: true } : {}),
            // A colour is what the user typed, so only the ones in the equipment table are named.
            ...(s.band != null
              ? { band: s.band in (info?.equipment?.bands ?? {}) ? s.band : "unmapped" }
              : {}),
          })),
        };
      });

      const data = trainingExportSchema(ladder).parse({
        synthetic: false,
        as_of: to,
        goals: opts.goals.goals,
        constraints: opts.goals.constraints,
        bodyweight: byDate.map(([date, kg]) => ({ date, kg })),
        sessions,
        readiness: [...levels]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, level]) => ({ date, level })),
        classes,
        ...(leftOut.length > 0 ? { left_out: leftOut } : {}),
      });
      return { data, leftOut };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
