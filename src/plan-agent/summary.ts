/** Numbers the agent must not compute itself. Pure; the math is the engine's and the charts'. */
import { loadSeries, repsSeries, volumeSeries } from "../charts/series.js";
import { CATALOG, CATALOG_BY_SLUG } from "../plan-import/exercise-catalog.js";
import type { HspuStep } from "../plan-import/types.js";
import { currentE1rm } from "../progression/e1rm.js";
import type { ExerciseInfo, SessionRec } from "../progression/types.js";
import type { TrainingExport } from "./export-schema.js";

const round = (n: number) => Math.round(n * 10) / 10;

export function summarize(data: TrainingExport, ladder: HspuStep[]) {
  const stepOrder = new Map(ladder.map((s) => [s.slug, s.order]));
  const level = new Map(data.readiness.map((r) => [r.date, r.level]));
  const weights = [...data.bodyweight].sort((a, b) => a.date.localeCompare(b.date));
  const bwOn = (date: string) => weights.filter((w) => w.date <= date).at(-1)?.kg ?? null;
  const sorted = [...data.sessions].sort((a, b) => a.date.localeCompare(b.date));

  // A session without sets is an accepted HSPU advance: a current step, not training done.
  const trained = sorted.filter((s) => s.sets.length > 0);

  const exercises = CATALOG.flatMap((c, id) => {
    const own = sorted.filter((s) => s.exercise === c.slug);
    if (own.length === 0) return [];
    const info: ExerciseInfo = {
      id,
      slug: c.slug,
      type: c.type,
      loadBasis: c.load_basis,
      isMainLift: c.is_main_lift,
      equipment: {
        slug: c.equipment_slug ?? "",
        baseKg: null,
        stepKg: null,
        discreteValues: null,
        // `assist_kg` already holds the kg of a mapped band; a colour without it stays unmapped.
        bands: Object.fromEntries(
          own.flatMap((s) =>
            s.sets.flatMap((x) => (x.band && x.assist_kg !== null ? [[x.band, x.assist_kg]] : [])),
          ),
        ),
      },
    };
    const recs: SessionRec[] = own.map((s) => ({
      date: s.date,
      exerciseId: id,
      plannedItemIds: [],
      source: s.source ?? "bot",
      bwKg: s.bw_kg === undefined ? bwOn(s.date) : s.bw_kg,
      week: s.week,
      isDeload: s.is_deload,
      isTest: s.is_test,
      readiness: s.readiness === undefined ? (level.get(s.date) ?? null) : s.readiness,
      perSetUnknown: s.per_set_unknown ?? false,
      hspuStepOrder: s.hspu_step ? (stepOrder.get(s.hspu_step) ?? null) : null,
      padHeight: s.pad_height ?? null,
      suggestion: null,
      sets: s.sets.map((x) => ({
        reps: x.reps,
        loadKg: x.load_kg,
        addedKg: x.added_kg,
        assistKg: x.assist_kg,
        band: x.band ?? null,
        rir: x.rir,
        rirPlus: x.rir_plus ?? false,
        clean: x.clean,
        durationS: x.duration_s,
      })),
    }));
    const points = loadSeries(recs, info).flatMap((p) => (p.e1rm === null ? [] : [p.e1rm]));
    const current = currentE1rm([...recs].reverse(), info);
    // Added or assisted reps are not comparable with bodyweight reps.
    const strict =
      c.type === "bodyweight_plus"
        ? recs.map((r) => ({
            ...r,
            sets: r.sets.filter((x) => !x.addedKg && !x.assistKg && x.band === null),
          }))
        : recs;
    const reps = repsSeries(strict, info).flatMap((p) => (p.bestSet === null ? [] : [p.bestSet]));
    return [
      {
        exercise: c.slug,
        sessions_done: new Set(own.filter((s) => s.sets.length > 0).map((s) => s.date)).size,
        e1rm_kg:
          points.length === 0
            ? null
            : {
                first: round(points[0] as number),
                latest: round(points.at(-1) as number),
                best: round(Math.max(...points)),
                current: current ? round(current.value) : null,
              },
        best_clean_reps: reps.length > 0 ? Math.max(...reps) : null,
      },
    ];
  });

  const weeks = Math.max(0, ...trained.map((s) => s.week ?? 0));
  const hardSets = volumeSeries(
    sorted.flatMap((s) => {
      const c = CATALOG_BY_SLUG.get(s.exercise);
      return c
        ? [{ week: s.week, muscleGroup: c.muscle_group, type: c.type, sets: s.sets.length }]
        : [];
    }),
    weeks,
  );

  const daysPerWeek = Array.from(
    { length: weeks },
    (_, i) => new Set(trained.filter((s) => s.week === i + 1).map((s) => s.date)).size,
  );
  const usual = Math.max(0, ...daysPerWeek);
  const logged = daysPerWeek.reduce((a, b) => a + b, 0);
  const count = <T>(list: T[], test: (x: T) => boolean) => list.filter(test).length;

  return {
    as_of: data.as_of,
    weeks_covered: weeks,
    bodyweight_kg: { first: weights[0]?.kg ?? null, latest: weights.at(-1)?.kg ?? null },
    exercises,
    latest_hspu_step: sorted.filter((s) => s.hspu_step).at(-1)?.hspu_step ?? null,
    weekly_hard_sets: hardSets.map((c) => ({
      week: c.week,
      muscle_group: c.muscleGroup,
      sets: c.sets,
    })),
    adherence: {
      note: "usual_days_per_week is the most training days logged in any one week",
      usual_days_per_week: usual,
      days_logged_per_week: daysPerWeek,
      ratio: usual > 0 ? Math.round((logged / (usual * weeks)) * 100) / 100 : null,
    },
    readiness_days: {
      GREEN: count(data.readiness, (r) => r.level === "GREEN"),
      YELLOW: count(data.readiness, (r) => r.level === "YELLOW"),
      RED: count(data.readiness, (r) => r.level === "RED"),
    },
    class_heavy_counts: {
      classes_reported: data.classes.length,
      pull: count(data.classes, (c) => c.heavy.includes("pull")),
      push: count(data.classes, (c) => c.heavy.includes("push")),
      legs: count(data.classes, (c) => c.heavy.includes("legs")),
    },
  };
}
