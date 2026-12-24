import { describe, expect, it } from "vitest";
import { type CheckContext, checkDraft, formatReport } from "../../src/plan-agent/check-draft.js";
import { sampleExport } from "../../src/plan-agent/sample-history.js";
import { type Draft, handMadeDraft, row, rowsOf, seedContext, seedRaw } from "./fixtures.js";

const codes = (list: { code: string }[]) => [...new Set(list.map((f) => f.code))].sort();
const errorsOf = (raw: string, ctx: CheckContext = seedContext, proposals?: string) =>
  codes(checkDraft(raw, ctx, proposals).errors);
const changed = (change: (d: Draft) => void) => errorsOf(handMadeDraft(change));
const withConstraints = (c: Partial<CheckContext["constraints"]>): CheckContext => ({
  ...seedContext,
  constraints: { ...seedContext.constraints, ...c },
});

const withTemplate = (week_template: CheckContext["constraints"]["week_template"]) =>
  withConstraints({ week_template });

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
    ["proposal_in_catalog", [variant({}, { plan_name: "Adv tuck front  lever" })]],
    ["proposal_in_catalog", [variant({ slug: "full_front_lever" })]],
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
  const next = { position: "Advanced tuck", when: "all sets at 12s clean in 2 sessions" };
  const tuck = { ...position("back_lever_tuck", "Tuck back lever"), next_step: next };
  const advanced = position("back_lever_advanced_tuck", "Advanced tuck back lever");
  const proposals = JSON.stringify([tuck]);
  const use = (d: Draft, week: number, exercise: string, prescription: string) =>
    Object.assign(row(d, week, "Monday", "Lat pulldown"), { exercise, prescription });
  const draft = (first: string) =>
    handMadeDraft((d) => {
      use(d, 1, tuck.plan_name, first);
      use(d, 5, tuck.plan_name, "4 × 10–15s");
    });

  it("one position from week 1 needs review, with its next step", () => {
    const r = checkDraft(draft("4 × 8–12s"), seedContext, proposals);
    expect(r.errors).toEqual([]);
    expect(r.status).toBe("needs_review");
    const found = r.review.find((f) => f.code === "new_exercise");
    expect(found?.detail).toContain(`next: ${next.position} when ${next.when}`);
    expect(r.stats.timed_sets_per_muscle_group.back?.slice(0, 5)).toEqual([4, 0, 0, 0, 4]);
    expect(formatReport(r)).toContain("Timed sets per muscle group");
  });

  it("a skill position needs next_step", () => {
    const { next_step: _n, ...bare } = tuck;
    const r = checkDraft(draft("4 × 8–12s"), seedContext, JSON.stringify([bare]));
    expect(codes(r.errors)).toEqual(["proposal_next_step"]);
    expect(r.errors[0]?.detail).toContain('"next_step"');
  });

  it("a position that starts after week 1 is scheduled by date", () => {
    const later = handMadeDraft((d) => {
      use(d, 1, tuck.plan_name, "4 × 8–12s");
      use(d, 5, advanced.plan_name, "4 × 8–12s");
    });
    const both = JSON.stringify([tuck, { ...advanced, next_step: next }]);
    const r = checkDraft(later, seedContext, both);
    expect(r.errors.map((f) => [f.code, f.ref])).toEqual([
      ["position_by_date", advanced.plan_name],
    ]);
  });

  it("a position tagged as skill practice follows the same rules", () => {
    const later = handMadeDraft((d) => use(d, 5, tuck.plan_name, "4 × 8–12s"));
    const practice = { ...tuck, tags: ["skill_practice"] };
    const r = checkDraft(later, seedContext, JSON.stringify([practice]));
    expect(codes(r.errors)).toContain("position_by_date");
    const long = { ...tuck, next_step: { ...next, when: "x".repeat(81) } };
    const tooLong = checkDraft(later, seedContext, JSON.stringify([long]));
    expect(codes(tooLong.errors)).toContain("proposal_invalid");
  });

  it("the position name in the prescription is unparsed text", () => {
    const r = checkDraft(draft("Tuck back lever 4 × 8–12s"), seedContext, proposals);
    expect(codes(r.errors)).toContain("unparsed_text");
  });

  it("proposed exercises count for the week template", () => {
    // Friday has no skill_strength row of its own.
    const ctx = withTemplate({ Friday: { focus: "skill", must_have: ["skill_strength"] } });
    const raw = handMadeDraft((d) =>
      Object.assign(row(d, 1, "Friday", "Face pull"), {
        exercise: tuck.plan_name,
        prescription: "4 × 8–12s",
      }),
    );
    const weeks = checkDraft(raw, ctx, proposals)
      .errors.filter((f) => f.code === "day_focus_missing")
      .map((f) => f.ref);
    // 11 weeks that are not Test, less week 1.
    expect(weeks).toHaveLength(10);
    expect(weeks).not.toContain("week 1 fri");
  });
});

describe("front lever positions", () => {
  const tuck = "Tuck front lever";
  const advanced = "Advanced tuck front lever";
  const draft = (uses: [week: number, exercise: string][]) =>
    handMadeDraft((d) => {
      for (const [week, exercise] of uses) {
        Object.assign(row(d, week, "Monday", "Lat pulldown"), {
          exercise,
          prescription: "4 × 8–12s",
        });
      }
    });
  const now = (...current_positions: string[]) => withConstraints({ current_positions });
  const found = (raw: string, ctx = seedContext) =>
    checkDraft(raw, ctx).errors.map((f) => [f.code, f.ref]);

  it("position_too_hard: one error per position above the hardest current one", () => {
    const raw = draft([
      [1, advanced],
      [5, advanced],
      [6, "Straddle front lever"],
    ]);
    const r = checkDraft(raw, now("front_lever_tuck"));
    expect(r.errors.map((f) => [f.code, f.ref])).toEqual([
      ["position_too_hard", advanced],
      ["position_too_hard", "Straddle front lever"],
    ]);
    expect(r.errors[0]?.detail).toContain(`allowed: ${tuck} or easier`);
    expect(r.errors[0]?.detail).toContain(`Move to ${advanced} only after all sets at 15s`);
    expect(r.errors[0]?.detail).toContain("2 sessions in a row");
  });

  it.each([4, 11])("position_too_hard in week %i (deload, late)", (week) => {
    expect(found(draft([[week, advanced]]), now("front_lever_tuck"))).toEqual([
      ["position_too_hard", advanced],
    ]);
  });

  it("at or below the current position is fine, from any week", () => {
    const ctx = now("front_lever_advanced_tuck", "front_lever_tuck");
    const raw = draft([
      [3, tuck],
      [5, advanced],
    ]);
    expect(found(raw, ctx)).toEqual([]);
  });

  it("position_by_date without current_positions", () => {
    const raw = draft([
      [1, tuck],
      [5, advanced],
    ]);
    expect(found(raw)).toEqual([["position_by_date", advanced]]);
    expect(found(draft([[1, advanced]]))).toEqual([]);
  });

  it("front lever strength work is not a position", () => {
    const raw = draft([[5, "Tuck front lever raise"]]).replaceAll("4 × 8–12s", "3 × 5");
    expect(found(raw, now("front_lever_tuck"))).toEqual([]);
    expect(found(raw)).toEqual([]);
  });
});

describe("week template", () => {
  const found = (ctx: CheckContext, raw = seedRaw) => checkDraft(raw, ctx).errors;

  it("passes when every day has its tags", () => {
    const ctx = withTemplate({
      Monday: { focus: "pull", must_have: ["vertical_pull", "hinge"] },
      Wednesday: {
        focus: "bike",
        must_have: ["hiit", "mobility"],
        only: ["hiit", "mobility", "warmup"],
      },
    });
    expect(found(ctx)).toEqual([]);
  });

  it("a missing tag is one error per week and tag, but not in the Test week", () => {
    const ctx = withTemplate({ Monday: { focus: "legs", must_have: ["squat", "core"] } });
    const squat = found(ctx).filter((f) => f.detail === "no row tagged squat");
    expect(codes(found(ctx))).toEqual(["day_focus_missing"]);
    expect(squat.map((f) => f.ref)).toEqual(
      Array.from({ length: 11 }, (_, i) => `week ${i + 1} mon`),
    );
  });

  it("only: every row, also in the Test week", () => {
    const ctx = withTemplate({
      Wednesday: { focus: "bike", must_have: [], only: ["hiit", "mobility", "warmup"] },
    });
    const raw = handMadeDraft((d) => {
      rowsOf(d, 12, "Wednesday").push(row(d, 1, "Monday", "Lat pulldown"));
    });
    const errors = found(ctx, raw);
    expect(codes(errors)).toEqual(["day_focus_other"]);
    expect(errors[0]?.ref).toContain("w12-wed");
  });

  it("the sample constraints fit the current plan", () => {
    const { start_date: _s, ...sample } = sampleExport().constraints;
    expect(found(withConstraints(sample))).toEqual([]);
  });
});

describe("volume and HSPU order", () => {
  const review = (raw: string) => checkDraft(raw, seedContext).review;

  it("volume_drop: a training week over 20% below the last one", () => {
    const raw = handMadeDraft((d) => {
      for (const day of ["Monday", "Tuesday", "Friday"]) {
        for (const r of rowsOf(d, 5, day))
          r.prescription = r.prescription.replace(/^\d(–\d)? ×/, "1 ×");
      }
    });
    const drops = review(raw).filter((f) => f.code === "volume_drop");
    // Week 5 is compared with week 3: week 4 is a Deload.
    expect(drops.map((f) => f.ref)).toEqual(["week 5"]);
    expect(drops[0]?.detail).toMatch(/^\d+ hard sets, week 3 has 43/);
    expect(codes(review(seedRaw))).not.toContain("volume_drop");
  });

  const hspu = (week: number, prescription: string) =>
    handMadeDraft((d) =>
      Object.assign(row(d, week, "Tuesday", "HSPU progression"), { prescription }),
    );

  it("hspu_step_back: a named step below an earlier one", () => {
    const r = checkDraft(hspu(9, "Feet-elevated pike push-up 4 × 6"), seedContext);
    expect(r.errors.map((f) => f.code)).toEqual(["hspu_step_back"]);
  });

  it("two named steps in one week: the order of the days does not matter", () => {
    for (const steps of [
      ["Partial-ROM wall HSPU 2 × 3", "HSPU negative 2 × 3"],
      ["HSPU negative 2 × 3", "Partial-ROM wall HSPU 2 × 3"],
    ]) {
      const plan = JSON.parse(hspu(5, steps[0] as string));
      const { Tuesday, Friday } = plan.weeks[4].days;
      const row = Tuesday.find((x: { exercise: string }) => x.exercise === "HSPU progression");
      Friday.push({ ...row, prescription: steps[1], time: "1 min" });
      expect(errorsOf(JSON.stringify(plan))).toEqual([]);
    }
  });

  it.each([
    [8, "Feet-elevated pike push-up 2 × 4"],
    [12, "Feet-elevated pike push-up 2 × 4"],
    [9, "Current progression 4 × 3"],
  ])("but not in week %i with %s", (week, prescription) => {
    expect(errorsOf(hspu(week, prescription))).toEqual([]);
  });

  it("counts sets per muscle group, adding up to the hard sets", () => {
    const r = checkDraft(seedRaw, seedContext);
    const groups = Object.values(r.stats.sets_per_muscle_group);
    const totals = r.stats.hard_sets_per_week.map((_, i) =>
      groups.reduce((sum, weeks) => sum + (weeks[i] ?? 0), 0),
    );
    expect(totals).toEqual(r.stats.hard_sets_per_week);
    expect(formatReport(r)).toContain("timed holds are not counted");
    expect(formatReport(r)).not.toContain("Timed sets");
  });
});
