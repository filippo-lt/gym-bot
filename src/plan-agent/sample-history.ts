/**
 * A made-up training history for a fictional lifter: 12 weeks from 2026-09-28. Pure and
 * deterministic (no clock, no randomness). Never put real data here: the repo is public.
 */
import { addDays } from "../plan-import/build-plan.js";
import type { TrainingExport } from "./export-schema.js";

type Session = TrainingExport["sessions"][number];
type Set_ = Session["sets"][number];

const START = "2026-09-28";
const DELOADS = [4, 8];
const TEST_WEEK = 12;
/** week:weekday offset (0 = Monday). */
const MISSED = new Set(["3:4", "6:4", "7:1", "9:0", "11:4"]);

function set(fields: Partial<Set_>): Set_ {
  return {
    reps: null,
    load_kg: null,
    added_kg: null,
    assist_kg: null,
    rir: null,
    duration_s: null,
    clean: null,
    ...fields,
  };
}

function repeat(n: number, fields: Partial<Set_>): Set_[] {
  return Array.from({ length: n }, () => set(fields));
}

/** Number of non-deload weeks before `week`: the load ladder stands still in deloads. */
function step(week: number): number {
  return week - 1 - DELOADS.filter((d) => d < week).length;
}

/** Barbell and dumbbell loads move in 2.5 kg steps. */
function plate(kg: number): number {
  return Math.round(kg / 2.5) * 2.5;
}

function pullUpSets(week: number): Set_[] {
  if (week === TEST_WEEK) return [set({ reps: 9, added_kg: 0, rir: 0, clean: true })];
  if (DELOADS.includes(week)) return repeat(2, { reps: 3, added_kg: 0, rir: 4, clean: true });
  if (week >= 9) {
    const added = week >= 11 ? 5 : 2.5;
    return repeat(4, { reps: 3, added_kg: added, rir: 2, clean: true });
  }
  const reps = [4, 4, 5, 0, 5, 6, 6, 0][week - 1] ?? 6;
  return repeat(4, { reps, added_kg: 0, rir: 2, clean: true });
}

function weighted(week: number, base: number, perStep: number, reps: number): Set_[] {
  const deload = DELOADS.includes(week);
  const load = plate((base + perStep * step(week)) * (deload ? 0.85 : 1));
  return repeat(deload || week === TEST_WEEK ? 2 : 3, {
    reps,
    load_kg: load,
    rir: deload ? 4 : 2,
  });
}

/** Bench stalls from week 5: same load, reps and effort get worse. */
function benchSets(week: number): Set_[] {
  if (week < 5) return weighted(week, 55, 2.5, 6);
  const deload = DELOADS.includes(week);
  return repeat(deload || week === TEST_WEEK ? 2 : 3, {
    reps: deload ? 6 : week >= 9 ? 5 : 6,
    load_kg: deload ? 52.5 : 62.5,
    rir: deload ? 4 : 1,
  });
}

function hspu(week: number): { slug: string; sets: Set_[] } {
  const slug =
    week <= 5 ? "feet_elevated_pike" : week <= 9 ? "hspu_negative" : "partial_rom_wall_hspu";
  const reps = week <= 5 ? 5 + Math.min(week, 3) : 3;
  return { slug, sets: repeat(DELOADS.includes(week) ? 2 : 3, { reps, clean: true }) };
}

function daySessions(week: number, offset: number): [string, Set_[], string?][] {
  if (offset === 0) {
    return [
      ["pull_up", pullUpSets(week)],
      ["ring_row", repeat(3, { reps: 8, rir: 2 })],
      ["romanian_deadlift", weighted(week, 70, 2.5, 8)],
      ["lat_pulldown", weighted(week, 45, 1.25, 10)],
      ["hanging_leg_raise", repeat(2, { reps: 8 + Math.floor(week / 3) })],
    ];
  }
  if (offset === 1) {
    const h = hspu(week);
    return [
      ["hspu", h.sets, h.slug],
      ["overhead_press", weighted(week, 35, 1.25, 6)],
      ["bench_press", benchSets(week)],
      ["squat", weighted(week, 70, 2.5, 6)],
      ["lateral_raise", weighted(week, 7.5, 0.25, 12)],
    ];
  }
  return [
    ["hack_squat", weighted(week, 80, 5, 6)],
    ["incline_db_bench", weighted(week, 17.5, 0.75, 8)],
    ["cable_row", weighted(week, 45, 2, 8)],
    ["bulgarian_split_squat", weighted(week, 10, 0.75, 8)],
    ["face_pull", weighted(week, 15, 0.5, 12)],
  ];
}

export function sampleExport(): TrainingExport {
  const sessions: Session[] = [];
  const readiness: TrainingExport["readiness"] = [];
  const classes: TrainingExport["classes"] = [];
  const bodyweight: TrainingExport["bodyweight"] = [];
  const heavy: TrainingExport["classes"][number]["heavy"][] = [["pull"], [], ["legs"], ["push"]];

  for (let week = 1; week <= 12; week++) {
    const monday = addDays(START, 7 * (week - 1));
    bodyweight.push({ date: monday, kg: Number((74 + (week % 3) * 0.3).toFixed(1)) });
    for (const offset of [0, 1, 4]) {
      if (MISSED.has(`${week}:${offset}`)) continue;
      const date = addDays(monday, offset);
      const level = (week + offset) % 7 === 0 ? "YELLOW" : week === 7 ? "RED" : "GREEN";
      readiness.push({ date, level });
      for (const [exercise, sets, hspuStep] of daySessions(week, offset)) {
        sessions.push({
          date,
          week,
          is_deload: DELOADS.includes(week),
          is_test: week === TEST_WEEK,
          exercise,
          ...(hspuStep ? { hspu_step: hspuStep } : {}),
          sets,
        });
      }
    }
    if (week !== 10) {
      classes.push({ date: addDays(monday, 3), heavy: heavy[week % heavy.length] ?? [] });
    }
  }

  return {
    synthetic: true,
    as_of: "2026-12-20",
    goals: {
      primary: "10 clean pull-ups and weighted pull-ups with +15 kg",
      secondary:
        "A full wall handstand push-up; longer front lever holds (tuck today); keep squat and press strength going up",
      notes: "Fictional lifter. Bench press has not moved for weeks. Sessions must stay short.",
    },
    constraints: {
      start_date: "2027-01-04",
      weeks: 12,
      max_session_min: 60,
      min_session_min: 40,
      thursday_class: true,
      max_weeks_between_deloads: 4,
      avoid_exercises: [],
      current_positions: ["front_lever_tuck"],
      week_template: {
        Monday: { focus: "Pull and hinge", must_have: ["vertical_pull", "hinge"] },
        Tuesday: { focus: "Vertical press and squat", must_have: ["vertical_press", "squat"] },
        Wednesday: {
          focus: "Bike and mobility",
          must_have: ["hiit", "mobility"],
          only: ["hiit", "mobility", "warmup"],
        },
        Friday: { focus: "Full body", must_have: ["horizontal_press", "row"] },
      },
    },
    bodyweight,
    sessions,
    readiness,
    classes,
  };
}
