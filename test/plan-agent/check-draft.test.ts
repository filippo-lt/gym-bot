import { describe, expect, it } from "vitest";
import { type CheckContext, checkDraft } from "../../src/plan-agent/check-draft.js";
import { type Draft, handMadeDraft, row, rowsOf, seedContext, seedRaw } from "./fixtures.js";

const codes = (list: { code: string }[]) => [...new Set(list.map((f) => f.code))].sort();
const errorsOf = (raw: string, ctx: CheckContext = seedContext, proposals?: string) =>
  codes(checkDraft(raw, ctx, proposals).errors);
const changed = (change: (d: Draft) => void) => errorsOf(handMadeDraft(change));
const withConstraints = (c: Partial<CheckContext["constraints"]>): CheckContext => ({
  ...seedContext,
  constraints: { ...seedContext.constraints, ...c },
});

describe("checkDraft on the current plan file", () => {
  it("needs review with no errors", () => {
    const r = checkDraft(seedRaw, seedContext);
    expect(r.errors).toEqual([]);
    expect(r.status).toBe("needs_review");
    expect(codes(r.review)).toEqual([
      "hspu_step_from_state",
      "max_reps",
      "missing_reps",
      "optional_extra",
    ]);
    expect(r.review).toHaveLength(12);
    expect(r.stats).toMatchObject({ weeks: 12, rows: 322 });
  });
});

describe("checkDraft errors", () => {
  const cases: [string, (d: Draft) => void][] = [
    ["schema", (d) => Object.assign(rowsOf(d, 1, "Monday")[0] ?? {}, { priority: "Huge" })],
    ["week_count", (d) => void d.weeks.pop()],
    ["week_numbering", (d) => Object.assign(d.weeks[2] ?? {}, { week: 9 })],
    ["duration_mismatch", (d) => Object.assign(d, { duration_weeks: 8 })],
    ["start_not_monday", (d) => Object.assign(d, { start_date: "2026-09-29" })],
    ["start_mismatch", (d) => Object.assign(d, { start_date: "2026-10-05" })],
    ["unknown_day", (d) => Object.assign(d.weeks[0]?.days ?? {}, { monday: [] })],
    ["missing_day", (d) => void delete d.weeks[0]?.days.Wednesday],
    ["phase_name", (d) => Object.assign(d.weeks[3] ?? {}, { phase: "Deload week" })],
    ["deload_gap", (d) => Object.assign(d.weeks[3] ?? {}, { phase: "Base" })],
    ["deload_not_lighter", (d) => Object.assign(d.weeks[4] ?? {}, { phase: "Deload" })],
    [
      "unknown_exercise",
      (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { exercise: "Zercher squat" }),
    ],
    [
      "unparsed_text",
      (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { prescription: "2 × 8 @ 50 kg" }),
    ],
    [
      "missing_sets",
      (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { prescription: "some" }),
    ],
    [
      "or_option_unclear",
      (d) => Object.assign(row(d, 12, "Tuesday", "Easy press back-off"), { prescription: "2 × 5" }),
    ],
    [
      "missing_reps",
      (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { prescription: "2 sets" }),
    ],
    ["bad_time", (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { time: "a while" })],
    [
      "session_too_long",
      (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { time: "50 min" }),
    ],
    [
      "session_too_long",
      (d) =>
        void rowsOf(d, 1, "Thursday").push({
          ...row(d, 1, "Tuesday", "Squat / hack squat"),
          time: "150 min",
        }),
    ],
    ["bad_time", (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { time: "Class" })],
    ["bad_time", (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { time: "0 min" })],
    ["bad_time", (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { time: "9–5 min" })],
    [
      "zero_volume",
      (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { prescription: "0 × 8" }),
    ],
    ["unknown_field", (d) => Object.assign(row(d, 1, "Monday", "Lat pulldown"), { load_kg: 60 })],
    ["empty_day", (d) => Object.assign(d.weeks[0]?.days ?? {}, { Monday: [] })],
    ["phase_name", (d) => Object.assign(d.weeks[0] ?? {}, { phase: "" })],
    [
      "too_many_tests",
      (d) =>
        void d.weeks.splice(0, 3, ...d.weeks.slice(0, 3).map((w) => ({ ...w, phase: "Test" }))),
    ],
    [
      "text_too_long",
      (d) =>
        Object.assign(row(d, 1, "Monday", "Lat pulldown"), {
          prescription: `${"9".repeat(100_000)} × 5`,
        }),
    ],
    [
      "missing_class",
      (d) => {
        const thu = d.weeks[0]?.days;
        if (thu) thu.Thursday = [];
      },
    ],
  ];
  it.each(cases)("%s", (code, change) => {
    expect(changed(change)).toContain(code);
    expect(checkDraft(handMadeDraft(change), seedContext).status).toBe("fail");
  });

  it("invalid_json", () => expect(errorsOf("{nope")).toEqual(["invalid_json"]));

  it("one schema entry per issue", () => {
    const r = checkDraft('{"weeks":[{}]}', seedContext);
    expect(r.errors.length).toBeGreaterThan(3);
    expect(codes(r.errors)).toEqual(["schema"]);
  });

  it("never throws", () => {
    for (const raw of ["null", "[]", '"x"', "1"])
      expect(checkDraft(raw, seedContext).status).toBe("fail");
    const hostile = handMadeDraft((d) =>
      Object.assign(row(d, 1, "Monday", "Lat pulldown"), { exercise: "constructor" }),
    );
    expect(errorsOf(hostile)).toEqual(["unknown_exercise"]);
  });

  it("avoided_exercise, but not when an OR item has another option", () => {
    expect(errorsOf(seedRaw, withConstraints({ avoid_exercises: ["bench_press"] }))).toEqual([
      "avoided_exercise",
    ]);
    expect(errorsOf(seedRaw, withConstraints({ avoid_exercises: ["hack_squat"] }))).toEqual([]);
  });

  it("equipment and hspu_ladder", () => {
    const equipment = seedContext.equipment.map((e) =>
      e.slug === "barbell" ? { ...e, step_kg: null } : e,
    );
    expect(errorsOf(seedRaw, { ...seedContext, equipment })).toEqual(["equipment"]);
    const hspuLadder = seedContext.hspuLadder.map((s) =>
      s.order === 1 ? { ...s, default_sets: null } : s,
    );
    expect(errorsOf(seedRaw, { ...seedContext, hspuLadder })).toEqual(["hspu_ladder"]);
  });
});

describe("new exercise proposals", () => {
  const proposal = {
    plan_name: "Zercher squat",
    reason: "Hand-made test proposal.",
    tags: ["squat"],
    exercise: {
      slug: "zercher_squat",
      name: "Zercher squat",
      aliases: [],
      muscle_group: "quads",
      type: "weighted",
      load_basis: "barbell_total",
      equipment_slug: "barbell",
      is_main_lift: false,
    },
  };
  const draft = handMadeDraft((d) =>
    Object.assign(row(d, 1, "Monday", "Lat pulldown"), { exercise: "Zercher squat" }),
  );
  const check = (list: unknown, raw = draft) => checkDraft(raw, seedContext, JSON.stringify(list));

  it("a valid one is a review item, never a pass", () => {
    const r = check([proposal]);
    expect(r.errors).toEqual([]);
    expect(r.status).toBe("needs_review");
    expect(codes(r.review)).toContain("new_exercise");
  });

  it("its rows are parsed with the proposed type", () => {
    const bad = handMadeDraft((d) =>
      Object.assign(row(d, 1, "Monday", "Lat pulldown"), {
        exercise: "Zercher squat",
        prescription: "until tired",
      }),
    );
    expect(codes(check([proposal], bad).errors)).toEqual(["missing_sets", "unparsed_text"]);
  });

  const variant = (exercise: object, rest: object = {}) => ({
    ...proposal,
    ...rest,
    exercise: { ...proposal.exercise, ...exercise },
  });
  it.each([
    ["proposal_invalid", [variant({ type: "heavy" })]],
    ["proposal_invalid", { not: "a list" }],
    ["proposal_invalid", [variant({ equipment_slug: null })]],
    ["proposal_in_catalog", [variant({ slug: "squat" })]],
    ["proposal_in_catalog", [variant({}, { plan_name: "Lat pulldown" })]],
    ["proposal_unknown_equipment", [variant({ equipment_slug: "moon_rock" })]],
    ["proposal_duplicate", [proposal, proposal]],
    ["proposal_unused", [proposal, variant({ slug: "other" }, { plan_name: "Other" })]],
  ])("%s", (code, list) => {
    expect(codes(check(list).errors)).toContain(code);
  });

  it("a skill_ladder one is refused: the only ladder is HSPU", () => {
    const r = check([variant({ type: "skill_ladder" })]);
    expect(codes(r.errors)).toContain("proposal_ladder");
    expect(r.errors.find((e) => e.code === "proposal_ladder")?.detail).toContain("`timed`");
    expect(codes(r.review)).not.toContain("new_exercise");
    expect(r.status).toBe("fail");
  });

  it("proposal file that is not JSON", () => {
    expect(codes(checkDraft(draft, seedContext, "{").errors)).toContain("proposal_invalid");
  });
});

describe("a new skill, one timed exercise per position", () => {
  const position = (slug: string, name: string) => ({
    plan_name: name,
    reason: "Hand-made test proposal.",
    tags: ["skill_strength"],
    exercise: {
      slug,
      name,
      aliases: [],
      muscle_group: "back",
      type: "timed",
      load_basis: null,
      equipment_slug: "pullup",
      is_main_lift: false,
    },
  });
  const tuck = position("front_lever_tuck", "Tuck front lever");
  const advanced = position("front_lever_advanced_tuck", "Advanced tuck front lever");
  const proposals = JSON.stringify([tuck, advanced]);
  const use = (d: Draft, week: number, exercise: string, prescription: string) =>
    Object.assign(row(d, week, "Monday", "Lat pulldown"), { exercise, prescription });
  const draft = (first: string) =>
    handMadeDraft((d) => {
      use(d, 1, tuck.plan_name, first);
      use(d, 5, advanced.plan_name, "4 × 8–12s");
    });

  it("two positions in different weeks need review, with no errors", () => {
    const r = checkDraft(draft("4 × 8–12s"), seedContext, proposals);
    expect(r.errors).toEqual([]);
    expect(r.status).toBe("needs_review");
    expect(r.review.filter((f) => f.code === "new_exercise").map((f) => f.ref)).toEqual([
      "front_lever_tuck",
      "front_lever_advanced_tuck",
    ]);
  });

  it("the position name in the prescription is unparsed text", () => {
    const r = checkDraft(draft("Tuck front lever 4 × 8–12s"), seedContext, proposals);
    expect(codes(r.errors)).toContain("unparsed_text");
  });
});
