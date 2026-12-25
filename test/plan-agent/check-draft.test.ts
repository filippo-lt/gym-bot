import { describe, expect, it } from "vitest";
import { type CheckContext, checkDraft, formatReport } from "../../src/plan-agent/check-draft.js";
import { sampleExport } from "../../src/plan-agent/sample-history.js";
import { CATALOG_BY_SLUG, PLAN_NAME_MAP } from "../../src/plan-import/exercise-catalog.js";
import { FRONT_LEVER_STEPS } from "../../src/plan-import/exercise-library.js";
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
      "muscle_group_missing",
      "optional_extra",
    ]);
    // The current plan has no direct biceps, glutes or calves work.
    expect(r.review.filter((f) => f.code === "muscle_group_missing").map((f) => f.ref)).toEqual([
      "biceps",
      "glutes",
      "calves",
    ]);
    expect(r.review).toHaveLength(15);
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

  it.each([
    ["Partial-ROM wall HSPU 2 × 3", "HSPU negative 2 × 3", ["hspu_step_back"]],
    ["HSPU negative 2 × 3", "Partial-ROM wall HSPU 2 × 3", []],
  ])("two steps in one week: %s, then %s", (tuesday, friday, codes) => {
    const plan = JSON.parse(hspu(5, tuesday));
    const { Tuesday, Friday } = plan.weeks[4].days;
    const first = Tuesday.find((x: { exercise: string }) => x.exercise === "HSPU progression");
    Friday.push({ ...first, prescription: friday, time: "1 min" });
    // The order of the days in the file does not matter.
    plan.weeks[4].days = { Friday, ...plan.weeks[4].days };
    expect(checkDraft(JSON.stringify(plan), seedContext).errors.map((f) => f.code)).toEqual(codes);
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

describe("current maxes", () => {
  type Max = NonNullable<CheckContext["constraints"]["current_maxes"]>[number];
  const dip = (reps: number): Max => ({ exercise: "dip", reps });
  const uses = (list: [week: number, prescription: string][], exercise = "Dip") =>
    handMadeDraft((d) => {
      for (const [week, prescription] of list) {
        Object.assign(row(d, week, "Monday", "Lat pulldown"), { exercise, prescription });
      }
    });
  const found = (raw: string, max: Max) => {
    const r = checkDraft(raw, withConstraints({ current_maxes: [max] }));
    return [...r.errors, ...r.review].filter((f) => /_max$/.test(f.code));
  };

  it.each([
    [5, 3],
    [8, 6],
    [1, 1],
  ])("near_max: a maximum of %i allows %i", (max, allowed) => {
    expect(found(uses([[1, `3 × ${allowed}`]]), dip(max))).toEqual([]);
    const over = found(uses([[1, `3 × ${allowed + 1}`]]), dip(max));
    expect(over.map((f) => [f.code, f.ref])).toEqual([["near_max", "dip"]]);
    expect(over[0]?.detail).toContain(`allowed top ${allowed}; planned w1: ${allowed + 1}`);
  });

  it("holds use seconds: a maximum of 4s allows 3s", () => {
    const max: Max = { exercise: "front_lever_tuck", seconds: 4 };
    const hold = (s: number) => uses([[1, `4 × ${s}s`]], "Tuck front lever");
    expect(found(hold(3), max)).toEqual([]);
    expect(found(hold(4), max).map((f) => f.code)).toEqual(["near_max"]);
  });

  it("one finding per code, split at the first Deload", () => {
    const raw = uses([
      [1, "3 × 7"],
      [4, "3 × 7"],
      [5, "3 × 8"],
      [6, "3 × 9"],
      [7, "3 × 10"],
    ]);
    const r = found(raw, dip(8));
    expect(r.map((f) => f.code)).toEqual(["near_max", "above_max"]);
    expect(r[0]?.detail).toContain("w1: 7, w4: 7");
    expect(r[1]?.detail).toContain("w6: 9, w7: 10.");
  });

  it("reads the top of a range, and the maximum itself is fine after the first Deload", () => {
    expect(found(uses([[1, "3 × 5–7"]]), dip(8)).map((f) => f.code)).toEqual(["near_max"]);
    expect(found(uses([[5, "3 × 6–8"]]), dip(8))).toEqual([]);
  });

  it("an HSPU row with no named step counts for the hardest step", () => {
    const raw = handMadeDraft((d) =>
      Object.assign(row(d, 1, "Tuesday", "HSPU progression"), {
        prescription: "Current progression 4 × 6",
      }),
    );
    const maxes: Max[] = [
      { exercise: "hspu", step: "pike_push_up", reps: 7 },
      { exercise: "hspu", step: "feet_elevated_pike", reps: 5 },
    ];
    const r = checkDraft(raw, withConstraints({ current_maxes: maxes }));
    expect(r.errors.map((f) => f.ref)).toContain("hspu feet_elevated_pike");
    expect(r.errors.find((f) => f.ref === "hspu pike_push_up")?.detail ?? "").not.toContain(
      "w1: 6",
    );
  });

  it("pull_up_replaced: a normal row while the maximum is under 6", () => {
    const codes = (reps: number, prescription: string) => {
      const raw = handMadeDraft((d) => {
        for (const w of d.weeks) {
          const r = rowsOf(d, w.week, "Monday").find(
            (x) => /pull-up/i.test(x.exercise) && !/warm|test/i.test(x.exercise),
          );
          if (r) r.prescription = prescription;
        }
      });
      const max: Max = { exercise: "pull_up", reps };
      return checkDraft(raw, withConstraints({ current_maxes: [max] })).review.filter(
        (f) => f.code === "pull_up_replaced",
      );
    };
    expect(codes(5, "4 × 3")).toHaveLength(1);
    expect(codes(5, "4 × 3 easy")).toEqual([]);
    expect(codes(6, "4 × 3")).toEqual([]);
  });

  it("without a Deload every week is held to the near_max limit", () => {
    const raw = handMadeDraft((d) => {
      for (const w of d.weeks) if (w.phase === "Deload") w.phase = "Base";
      Object.assign(row(d, 11, "Monday", "Lat pulldown"), {
        exercise: "Dip",
        prescription: "3 × 7",
      });
    });
    expect(found(raw, dip(8)).map((f) => f.code)).toEqual(["near_max"]);
  });

  it("skips single sets and Test weeks", () => {
    const raw = handMadeDraft((d) => {
      const dips = { exercise: "Dip", prescription: "3 × 12" };
      Object.assign(row(d, 1, "Monday", "Lat pulldown"), { ...dips, prescription: "1 × 8" });
      Object.assign(rowsOf(d, 12, "Monday")[0] ?? {}, dips);
    });
    expect(found(raw, dip(8))).toEqual([]);
  });

  it("an HSPU maximum holds only for its own step", () => {
    const raw = handMadeDraft((d) =>
      Object.assign(row(d, 1, "Tuesday", "HSPU progression"), {
        prescription: "Feet-elevated pike push-up 4 × 6",
      }),
    );
    const max = (step: string): Max => ({ exercise: "hspu", step, reps: 7 });
    expect(found(raw, max("feet_elevated_pike")).map((f) => f.ref)).toContain(
      "hspu feet_elevated_pike",
    );
    expect(found(raw, max("full_wall_hspu"))).toEqual([]);
  });
});

describe("muscle groups and Taper", () => {
  const missing = (raw: string) =>
    checkDraft(raw, seedContext).review.filter((f) => f.code === "muscle_group_missing");
  const group = (name: string) =>
    CATALOG_BY_SLUG.get(PLAN_NAME_MAP[name]?.options[0] ?? "")?.muscle_group;
  const noChest = (phase?: string) =>
    handMadeDraft((d) => {
      const week = d.weeks[10];
      for (const [day, rows] of Object.entries(week?.days ?? {})) {
        Object.assign(week?.days ?? {}, {
          [day]: rows.filter((r) => group(r.exercise) !== "chest"),
        });
      }
      if (phase) Object.assign(week ?? {}, { phase });
    });

  it("names the weeks without hard sets, but not a Taper week", () => {
    const chest = (raw: string) => missing(raw).find((f) => f.ref === "chest");
    expect(chest(seedRaw)).toBeUndefined();
    expect(chest(noChest())?.detail).toContain("week 11:");
    expect(chest(noChest("Taper"))).toBeUndefined();
    expect(missing(noChest("Taper")).map((f) => f.detail)).not.toContainEqual(
      expect.stringContaining("11"),
    );
  });

  it("a Taper week has no volume_drop", () => {
    const thin = (phase?: string) =>
      handMadeDraft((d) => {
        for (const day of ["Monday", "Tuesday", "Friday"]) {
          for (const r of rowsOf(d, 11, day))
            r.prescription = r.prescription.replace(/^\d(–\d)? ×/, "1 ×");
        }
        if (phase) Object.assign(d.weeks[10] ?? {}, { phase });
      });
    const drops = (raw: string) =>
      checkDraft(raw, seedContext).review.filter((f) => f.code === "volume_drop");
    expect(drops(thin()).map((f) => f.ref)).toEqual(["week 11"]);
    expect(drops(thin("Taper"))).toEqual([]);
  });
});

it("accepts the band-assisted tuck front lever at the tuck position", () => {
  const raw = handMadeDraft((d) =>
    Object.assign(row(d, 1, "Monday", "Lat pulldown"), {
      exercise: "Band-assisted tuck front lever",
      prescription: "4 × 8s",
    }),
  );
  const ctx = withConstraints({ current_positions: ["front_lever_tuck"] });
  expect(checkDraft(raw, ctx).errors).toEqual([]);
  expect(FRONT_LEVER_STEPS.map((s) => s.slug)).not.toContain("front_lever_tuck_band");
});
