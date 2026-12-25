/** Trend labels and the per-exercise numbers of a review. Pure: history in, plain values out. */
import { chartKindFor, loadSeries, repsSeries } from "../charts/series.js";
import { dateLabel } from "../logging/describe.js";
import type { ExerciseInfo, SessionRec } from "../progression/types.js";

export interface Point {
  date: string;
  value: number;
}

export type Trend = "improving" | "stuck" | "down" | "not enough data";

export interface Progress {
  metric: "e1RM kg" | "reps in one set" | "hold seconds" | "HSPU step and reps" | null;
  first: string | null;
  best: string | null;
  latest: string | null;
  trend: Trend;
  /** Date of the best session, when stuck. */
  best_date?: string;
}

export const MIN_COMPARABLE = 3;

/** The first session that reached the highest value. */
const bestOf = (points: Point[]) =>
  points.reduce((best, p) => (p.value > best.value ? p : best), points[0] as Point);

/**
 * `points` are the comparable sessions, oldest first. The best of the last two is compared with the
 * best before them: e1RM in percent, reps and seconds in whole units.
 */
export function trendOf(points: Point[], unit: "percent" | "count"): Trend {
  if (points.length < MIN_COMPARABLE) return "not enough data";
  const recent = bestOf(points.slice(-2)).value;
  const before = bestOf(points.slice(0, -2)).value;
  const up = recent - before;
  const tooLow = -up > before * 0.03;
  if (unit === "percent") {
    if (up > before * 0.01) return "improving";
    return tooLow ? "down" : "stuck";
  }
  if (up >= 1) return "improving";
  return -up >= 2 && tooLow ? "down" : "stuck";
}

interface Step extends Point {
  step: number;
}

/** A higher or lower ladder step decides; on the same step the reps do. */
function hspuTrend(points: Step[]): Trend {
  if (points.length < MIN_COMPARABLE) return "not enough data";
  const top = (list: Step[]) => Math.max(...list.map((p) => p.step));
  const recent = top(points.slice(-2));
  const before = top(points.slice(0, -2));
  if (recent !== before) return recent > before ? "improving" : "down";
  const atStep = points.filter((p) => p.step === recent);
  const last = points.slice(-2).filter((p) => p.step === recent).length;
  if (atStep.length === last) return "stuck";
  const reps = Math.max(...atStep.slice(-last).map((p) => p.value));
  const earlier = Math.max(...atStep.slice(0, -last).map((p) => p.value));
  if (reps - earlier >= 1) return "improving";
  return earlier - reps >= 2 && earlier - reps > earlier * 0.03 ? "down" : "stuck";
}

function summary(
  metric: NonNullable<Progress["metric"]>,
  points: Point[],
  show: (p: Point) => string,
  trend: Trend,
): Progress {
  const first = points[0];
  if (!first) return NO_PROGRESS;
  const best = bestOf(points);
  return {
    metric,
    first: show(first),
    best: show(best),
    latest: show(points.at(-1) as Point),
    trend,
    ...(trend === "stuck" ? { best_date: dateLabel(best.date) } : {}),
  };
}

const NO_PROGRESS: Progress = {
  metric: null,
  first: null,
  best: null,
  latest: null,
  trend: "not enough data",
};

/**
 * First, best, latest and trend of one exercise. Deload, test, unclean and split-unknown sessions
 * are not compared (the chart series leave them out or flag them).
 */
export function progressOf(
  sessions: SessionRec[],
  ex: ExerciseInfo,
  stepNames: Map<number, string>,
): Progress {
  const kind = chartKindFor(ex.type);
  if (kind === "none") return NO_PROGRESS;
  if (kind === "load" || kind === "load_reps") {
    const points = loadSeries(sessions, ex).flatMap((p) =>
      p.e1rm !== null && !p.flagged ? [{ date: p.date, value: Math.round(p.e1rm * 10) / 10 }] : [],
    );
    // Pull-ups with no RIR logged have no e1RM: fall back to reps.
    if (kind === "load" || points.length >= MIN_COMPARABLE) {
      return summary("e1RM kg", points, (p) => `${p.value} kg`, trendOf(points, "percent"));
    }
  }
  const series = repsSeries(sessions, ex, stepNames).filter((p) => !p.flagged);
  if (kind === "hspu") {
    const stepOf = new Map(sessions.map((s) => [s.date, s.hspuStepOrder]));
    const points = series.flatMap((p) => {
      const step = stepOf.get(p.date);
      return step != null && p.bestSet !== null ? [{ date: p.date, step, value: p.bestSet }] : [];
    });
    // "best" is the most reps on the highest step reached.
    const rank = new Map(points.map((p) => [p, p.step * 10_000 + p.value]));
    const best = points.reduce(
      (a, b) => ((rank.get(b) as number) > (rank.get(a) as number) ? b : a),
      points[0] as Step,
    );
    const show = (p: Point) => `${stepNames.get((p as Step).step) ?? "?"}, ${p.value} reps`;
    const first = points[0];
    if (!first) return NO_PROGRESS;
    const trend = hspuTrend(points);
    return {
      metric: "HSPU step and reps",
      first: show(first),
      best: show(best),
      latest: show(points.at(-1) as Step),
      trend,
      ...(trend === "stuck" ? { best_date: dateLabel(best.date) } : {}),
    };
  }
  const timed = kind === "timed";
  const points = series.flatMap((p) => {
    const value = timed ? p.seconds : p.bestSet;
    return value === null ? [] : [{ date: p.date, value }];
  });
  return summary(
    timed ? "hold seconds" : "reps in one set",
    points,
    (p) => `${p.value}${timed ? " s" : " reps"}`,
    trendOf(points, "count"),
  );
}

/** At most `max` items, evenly spread, the first and the newest always among them. */
export function spread<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  return Array.from(
    { length: max },
    (_, i) => items[Math.round((i * (items.length - 1)) / (max - 1))] as T,
  );
}
