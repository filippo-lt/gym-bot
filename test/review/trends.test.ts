import { describe, expect, it } from "vitest";
import type { ExerciseInfo, SessionRec, SetRec } from "../../src/progression/types.js";
import { progressOf, spread, trendOf } from "../../src/review/trends.js";

const points = (...values: number[]) =>
  values.map((value, i) => ({ date: `2026-10-0${i + 1}`, value }));

describe("trend labels", () => {
  it("needs three comparable sessions", () => {
    expect(trendOf(points(100, 120), "percent")).toBe("not enough data");
  });

  it.each([
    [101.1, "improving"],
    [101, "stuck"],
    [97, "stuck"],
    [96.9, "down"],
  ])("e1RM 100 then %s is %s", (value, trend) => {
    expect(trendOf(points(100, value, 90), "percent")).toBe(trend);
  });

  it.each([
    [10, 11, "improving"],
    [10, 10, "stuck"],
    [10, 9, "stuck"],
    [10, 8, "down"],
    // Two seconds less of a long hold is under 3%.
    [90, 88, "stuck"],
    [90, 87, "down"],
  ])("count %s then %s is %s", (before, after, trend) => {
    expect(trendOf(points(before, after, after), "count")).toBe(trend);
  });
});

const info = (type: ExerciseInfo["type"]): ExerciseInfo => ({
  id: 1,
  slug: "x",
  type,
  loadBasis: type === "weighted" ? "barbell_total" : null,
  isMainLift: false,
  equipment: null,
});

const set = (over: Partial<SetRec>): SetRec => ({
  reps: 5,
  loadKg: null,
  addedKg: null,
  assistKg: null,
  band: null,
  rir: 2,
  rirPlus: false,
  clean: null,
  durationS: null,
  ...over,
});

function session(day: number, sets: SetRec[], over: Partial<SessionRec> = {}): SessionRec {
  return {
    date: `2026-10-${String(day).padStart(2, "0")}`,
    exerciseId: 1,
    plannedItemIds: [],
    source: "bot",
    bwKg: null,
    week: 1,
    isDeload: false,
    isTest: false,
    readiness: null,
    perSetUnknown: false,
    hspuStepOrder: null,
    padHeight: null,
    suggestion: null,
    sets,
    ...over,
  };
}

const steps = new Map([
  [1, "negative"],
  [2, "partial"],
]);

describe("progressOf", () => {
  it("e1RM: first, best, latest; deload and unclean sessions are not compared", () => {
    const p = progressOf(
      [
        session(1, [set({ loadKg: 60 })]),
        session(2, [set({ loadKg: 62 })]),
        session(3, [set({ loadKg: 200 })], { isDeload: true }),
        session(4, [set({ loadKg: 200, clean: false })]),
        session(5, [set({ loadKg: 61 })]),
        session(6, [set({ loadKg: 61 })]),
      ],
      info("weighted"),
      steps,
    );
    expect(p).toMatchObject({
      metric: "e1RM kg",
      first: "74 kg",
      best: "76.5 kg",
      latest: "75.2 kg",
      trend: "stuck",
      best_date: "Fri 2 Oct",
    });
  });

  it("reps and holds", () => {
    const reps = progressOf(
      [1, 2, 3].map((d) => session(d, [set({ reps: 7 + d })])),
      info("bodyweight_reps"),
      steps,
    );
    expect(reps).toMatchObject({ first: "8 reps", latest: "10 reps", trend: "improving" });
    const holds = progressOf(
      [12, 10, 10].map((s, i) => session(i + 1, [set({ reps: null, durationS: s })])),
      info("timed"),
      steps,
    );
    expect(holds).toMatchObject({ metric: "hold seconds", best: "12 s", trend: "down" });
  });

  it("HSPU: a higher step is progress even with fewer reps", () => {
    const at = (day: number, step: number, reps: number) =>
      session(day, [set({ reps })], { hspuStepOrder: step });
    const up = progressOf([at(1, 1, 5), at(2, 1, 5), at(3, 2, 3)], info("skill_ladder"), steps);
    expect(up).toMatchObject({
      first: "negative, 5 reps",
      latest: "partial, 3 reps",
      best: "partial, 3 reps",
      trend: "improving",
    });
    const same = progressOf([at(1, 1, 3), at(2, 1, 3), at(3, 1, 4)], info("skill_ladder"), steps);
    expect(same.trend).toBe("improving");
  });

  it("nothing to compare", () => {
    expect(progressOf([session(1, [set({})])], info("class"), steps)).toMatchObject({
      metric: null,
      trend: "not enough data",
    });
  });

  it("spread keeps the first and the newest", () => {
    const list = Array.from({ length: 20 }, (_, i) => i);
    const picked = spread(list, 8);
    expect(picked).toHaveLength(8);
    expect(picked[0]).toBe(0);
    expect(picked.at(-1)).toBe(19);
    expect(spread([1, 2], 8)).toEqual([1, 2]);
  });
});
