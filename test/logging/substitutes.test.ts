import { describe, expect, it } from "vitest";
import { pickSubstitutes, type SubstituteCandidate } from "../../src/queries/substitutes.js";

const c = (
  id: number,
  slug: string,
  over: Partial<SubstituteCandidate> = {},
): SubstituteCandidate => ({
  id,
  slug,
  name: slug,
  type: "weighted",
  muscleGroup: "quads",
  equipment: null,
  ...over,
});

const self = c(1, "hack_squat", { equipment: "hack_squat" });
const all = [
  self,
  c(2, "leg_press", { equipment: "stack_machine" }),
  c(3, "goblet_squat", { equipment: "dumbbells" }),
  c(4, "hack_squat_narrow", { equipment: "hack_squat" }),
  c(5, "squat", { equipment: "barbell" }),
  c(6, "split_squat"),
  c(7, "bench_press", { muscleGroup: "chest" }),
  c(8, "quad_stretch", { type: "mobility" }),
  c(9, "step_up", { muscleGroup: "glutes" }),
];

const pick = (over: Partial<Parameters<typeof pickSubstitutes>[0]> = {}) =>
  pickSubstitutes({
    self,
    all,
    preferred: [],
    ranked: [5, 2, 3, 4, 6, 9],
    sameMuscle: true,
    taken: new Set(),
    busy: false,
    limited: () => false,
    ...over,
  }).map((x) => x.slug);

describe("pickSubstitutes", () => {
  it("fills three from the ranked list", () => {
    expect(pick()).toEqual(["squat", "leg_press", "goblet_squat"]);
  });

  it("keeps the model's allowed options first, in its order, without repeats", () => {
    expect(pick({ preferred: ["split_squat", "nope", "bench_press", "squat"] })).toEqual([
      "split_squat",
      "squat",
      "leg_press",
    ]);
  });

  it("drops itself, other types, unrelated and taken exercises", () => {
    const preferred = ["hack_squat", "quad_stretch", "bench_press", "squat"];
    expect(pick({ preferred, taken: new Set([5, 2]) })).toEqual([
      "goblet_squat",
      "hack_squat_narrow",
      "split_squat",
    ]);
  });

  it("when busy, drops the same single station but not dumbbells or stack machines", () => {
    expect(pick({ preferred: ["hack_squat_narrow"], busy: true })).not.toContain(
      "hack_squat_narrow",
    );
    expect(pick({ preferred: ["hack_squat_narrow"] })[0]).toBe("hack_squat_narrow");
    const press = c(2, "leg_press", { equipment: "stack_machine" });
    const other = c(10, "leg_extension", { equipment: "stack_machine" });
    expect(pick({ self: press, all: [press, other], ranked: [10], busy: true })).toEqual([
      "leg_extension",
    ]);
  });

  it("puts options a limitation touches last among the fill", () => {
    expect(pick({ limited: (x) => x.slug === "squat" })).toEqual([
      "leg_press",
      "goblet_squat",
      "hack_squat_narrow",
    ]);
  });

  it("without the muscle group, only the pattern counts (front lever)", () => {
    expect(pick({ sameMuscle: false, ranked: [9] })).toEqual(["step_up"]);
  });
});
