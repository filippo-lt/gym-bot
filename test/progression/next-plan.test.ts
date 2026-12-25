import { describe, expect, it } from "vitest";
import { advisedPrescription, fridayText, HEAVY_TAGS } from "../../src/bot/format.js";
import type { SessionItem } from "../../src/bot/session.js";
import { LIBRARY } from "../../src/plan-import/exercise-library.js";
import { planSession } from "../../src/progression/engine.js";
import { fridayAdjust } from "../../src/progression/friday.js";
import { shouldProposeAdvance } from "../../src/progression/hspu.js";
import { applyReadiness } from "../../src/progression/readiness.js";
import type { AdviceItem } from "../../src/progression/session-advice.js";
import type {
  AdjustedItem,
  ExerciseInfo,
  HeavyGroup,
  ItemTarget,
  SessionInput,
  SessionRec,
  Tag,
} from "../../src/progression/types.js";
import { HEAVY_COMBOS } from "./helpers-session.js";
import { LADDER, session, set, target } from "./helpers-skill.js";

const PULLUP: ExerciseInfo = {
  id: 1,
  slug: "pull_up",
  type: "bodyweight_plus",
  loadBasis: "bodyweight_plus",
  isMainLift: true,
  equipment: null,
};
const HOLD: ExerciseInfo = {
  id: 2,
  slug: "hold",
  type: "timed",
  loadBasis: null,
  isMainLift: false,
  equipment: null,
};
const HSPU: ExerciseInfo = {
  id: 3,
  slug: "hspu",
  type: "skill_ladder",
  loadBasis: null,
  isMainLift: false,
  equipment: null,
};

const sets = (n: number | null): Partial<ItemTarget> => ({ setsMin: n, setsMax: n });
const item = (tags: Tag[], p: Partial<ItemTarget> = {}): ItemTarget =>
  target({ tags, repsMin: 5, repsMax: 5, ...p });
const lever = (n: number | null, p: Partial<ItemTarget> = {}) =>
  item(["skill_strength", "front_lever"], {
    exerciseIds: [2],
    ...sets(n),
    repsMin: null,
    repsMax: null,
    durationSMin: 8,
    durationSMax: 10,
    rirMin: null,
    rirMax: null,
    ...p,
  });
const pull = (n: number, p: Partial<ItemTarget> = {}) =>
  item(["skill_strength", "vertical_pull"], {
    ...sets(n),
    repsMin: 2,
    repsMax: 2,
    rirMin: 3,
    rirMax: 4,
    modifiers: ["easy"],
    ...p,
  });

function input(items: ItemTarget[], p: Partial<SessionInput> = {}): SessionInput {
  return {
    date: "2027-01-15",
    weekday: "fri",
    week: 1,
    isDeload: false,
    isTest: false,
    items,
    history: {},
    exercises: { 1: PULLUP, 2: HOLD, 3: HSPU },
    bodyweight: { kg: 80, date: "2027-01-14" },
    gateEvents: [],
    hspuLadder: LADDER,
    heavyGroups: [],
    classReported: true,
    readinessSignals: [],
    frozenLevel: "GREEN",
    short: false,
    lastTrainingDate: "2027-01-13",
    occurrences: [],
    ...p,
  };
}

/** The headline and Friday line the session view builds for one engine item. */
function shown(adj: AdjustedItem) {
  const t = adj.target;
  const view = {
    tags: t.tags,
    modifiers: t.modifiers,
    setsMin: t.setsMin,
    setsMax: t.setsMax,
    repsMin: t.repsMin,
    repsMax: t.repsMax,
    durationSMin: t.durationSMin ?? null,
    durationSMax: t.durationSMax ?? null,
    perSide: false,
    hiit: null,
    prescriptionRaw: "plan text",
  } as unknown as SessionItem;
  const adv = {
    ...adj,
    hiit: adj.hiit,
    hspuStep: null,
    hspuAdvance: null,
  } as unknown as AdviceItem;
  return { head: advisedPrescription(view, adv), friday: fridayText(adv, "why") };
}
const run = (t: ItemTarget, p: Partial<SessionInput> = {}) => {
  const adj = planSession(input([t], p)).items[0] as AdjustedItem;
  return { adj, ...shown(adj) };
};

describe("front_lever tag", () => {
  it("is on every front_lever_* library exercise", () => {
    const levers = LIBRARY.filter((l) => l.exercise.slug.startsWith("front_lever_"));
    expect(levers.length).toBeGreaterThan(0);
    for (const l of levers) expect(l.tags).toEqual(["skill_strength", "front_lever"]);
  });
});

describe("Friday tags", () => {
  const tags: [Tag, HeavyGroup, "reduce" | "offer_skip"][] = [
    ["row", "pull", "reduce"],
    ["vertical_pull", "pull", "reduce"],
    ["front_lever", "pull", "reduce"],
    ["horizontal_press", "push", "reduce"],
    ["vertical_press", "push", "offer_skip"],
    ["squat", "legs", "reduce"],
    ["unilateral_leg", "legs", "offer_skip"],
  ];
  for (const heavy of HEAVY_COMBOS) {
    it(`heavy ${heavy.join("+") || "none"}`, () => {
      const items = tags.map(([tag], i) => item([tag], { plannedItemId: i + 1 }));
      const out = fridayAdjust(items, heavy, false);
      tags.forEach(([tag, group, kind], i) => {
        expect(out.get(i + 1)?.kind).toBe(heavy.includes(group) ? kind : undefined);
        expect(HEAVY_TAGS[group]).toContain(tag);
      });
    });
  }
  it("reduce wins over an offered skip; vertical press is offered on a deload too", () => {
    const both = item(["vertical_press", "horizontal_press"]);
    expect(fridayAdjust([both], ["push"], false).get(1)?.kind).toBe("reduce");
    const press = item(["skill_strength", "vertical_press"]);
    expect(fridayAdjust([press], ["push"], true).get(1)).toEqual({ kind: "offer_skip" });
    expect(run(press, { heavyGroups: ["push"] }).friday).toBe("can skip (why)");
  });
});

describe("Friday reduction", () => {
  for (const [planned, expected] of [
    [1, 1],
    [2, 2],
    [3, 2],
    [5, 2],
  ] as const) {
    it(`${planned} planned sets -> ${expected}, reps and holds`, () => {
      const reps = run(item(["row"], sets(planned)), { heavyGroups: ["pull"] });
      expect(reps.adj.prescription.sets).toBe(expected);
      expect(reps.friday).toBe(`reduced to ${expected} × 5 (why) — or skip`);
      const hold = run(lever(planned), { heavyGroups: ["pull"] });
      expect(hold.head).toBe(`${expected} × 8s`);
      expect(hold.friday).toBe(`reduced to ${expected} × 8s (why) — or skip`);
    });
  }
  it("nothing to count -> offer skip; a test item keeps 2 sets and no hold", () => {
    const none = lever(3, { durationSMin: null, durationSMax: null });
    const block = lever(null);
    for (const t of [none, block, lever(3, { isTest: true })]) {
      expect(fridayAdjust([t], ["pull"], false).get(1)).toEqual({ kind: "offer_skip" });
    }
    const test = item(["row"], { isTest: true, ...sets(1) });
    expect(fridayAdjust([test], ["pull"], false).get(1)).toMatchObject({ sets: 2, reps: 5 });
  });
  it("deload Friday: 1 easy set", () => {
    const hold = run(lever(2, { isDeload: true }), { heavyGroups: ["pull"], isDeload: true });
    expect(hold.head).toBe("1 × 8–10s");
    expect(hold.friday).toBe("1 easy set (why) — or skip");
    const pu = run(pull(2, { isDeload: true }), { heavyGroups: ["pull"], isDeload: true });
    expect(pu.head).toBe("1 × 2");
  });
});

describe("Friday pull-up", () => {
  const open = [{ kind: "test_max" as const, date: "2027-01-01", reps: 8 }];
  const bwMax = [{ kind: "test_max" as const, date: "2027-01-01", reps: 5 }];
  const low = [{ kind: "test_max" as const, date: "2027-01-01", reps: 2 }];
  const history = {
    1: [session({ date: "2027-01-08", sets: [set({ reps: 3, rir: 2, addedKg: 0 })] })],
  };
  const cases = [
    ["weighted", open],
    ["fallback_bw", bwMax],
    ["fallback_assisted", low],
    ["no max on record", []],
  ] as const;
  for (const [name, gateEvents] of cases) {
    for (const modifiers of [[], ["easy"]] as ItemTarget["modifiers"][]) {
      for (const h of [{}, history]) {
        it(`${name} ${modifiers[0] ?? "normal"} ${"1" in h ? "history" : "new"}`, () => {
          const r = run(pull(3, { modifiers }), {
            heavyGroups: ["pull"],
            gateEvents: [...gateEvents],
            history: h,
          });
          expect(r.head).toBe("2 × 2");
          expect(r.friday).toBe("reduced to 2 × 2 (why) — or skip");
          expect(r.adj.pullup).toMatchObject({ sets: 2, maxTestFirst: false });
        });
      }
    }
  }
});

describe("RED", () => {
  for (const [planned, expected] of [
    [1, 1],
    [2, 2],
    [3, 2],
    [5, 2],
  ] as const) {
    it(`${planned} planned sets -> ${expected}`, () => {
      const t = lever(planned);
      expect(applyReadiness([t], "RED", "tue").perItem.get(1)?.easy?.sets).toBe(expected);
      expect(run(t, { weekday: "tue", frozenLevel: "RED" }).head).toBe(`${expected} × 8–10s`);
      const reps = lever(planned, { repsMin: 3, repsMax: 5, durationSMin: null });
      expect(run(reps, { weekday: "tue", frozenLevel: "RED" }).head).toBe(`${expected} × 3–5`);
    });
  }
  it("RED Friday after a heavy pull class is consistent", () => {
    const r = run(lever(4), { frozenLevel: "RED", heavyGroups: ["pull"] });
    expect(r.head).toBe("2 × 8s");
    expect(r.friday).toBe("reduced to 2 × 8s (why) — or skip");
    const one = run(pull(1), { frozenLevel: "RED", heavyGroups: ["pull"] });
    expect(one.head).toBe("1 × 2");
    expect(one.friday).toBe("reduced to 1 × 2 (why) — or skip");
  });
});

describe("RED and deload pull-up and HSPU", () => {
  const hspu = item(["skill_strength", "vertical_press"], { ...sets(4), exerciseIds: [3] });

  it("RED: 2 sets at most, and no max test first", () => {
    const { adj, head } = run(pull(4, { exerciseIds: [1], modifiers: [] }), {
      frozenLevel: "RED",
    });
    expect(adj.pullup?.maxTestFirst).toBe(false);
    expect(adj.suggestion?.labels).not.toContain("max_test_first");
    expect(adj.suggestion?.sets).toBe(2);
    expect(head).toMatch(/^2 × /);
    expect(run(hspu, { frozenLevel: "RED" }).head).toBe("2 × 5");
  });

  it("GREEN still asks for the max test", () => {
    const { adj } = run(pull(4, { exerciseIds: [1], modifiers: [] }));
    expect(adj.pullup?.maxTestFirst).toBe(true);
  });

  it("RED test week keeps the plan's text", () => {
    const test = pull(2, {
      exerciseIds: [1],
      modifiers: ["test"],
      isTest: true,
      repsMin: null,
      repsMax: null,
    });
    expect(run(test, { frozenLevel: "RED", isTest: true, weekday: "tue" }).head).toBe("plan text");
  });

  it("deload Friday after a heavy pull class: 1 set", () => {
    const { adj, head } = run(pull(3, { exerciseIds: [1], isDeload: true }), {
      isDeload: true,
      heavyGroups: ["pull"],
    });
    expect(adj.suggestion?.sets).toBe(1);
    expect(head).toBe("1 × 2");
  });
});

describe("HSPU", () => {
  const state = { stepOrder: 2, padHeight: null };
  const row = (n: number, reps: number, p: Partial<ItemTarget> = {}) =>
    target({ ...sets(n), repsMin: reps, repsMax: reps, hspuStepOrder: 2, ...p });
  const rec = (date: string, n: number, reps: number, p: Partial<SessionRec> = {}) =>
    session({
      date,
      hspuStepOrder: 2,
      sets: Array.from({ length: n }, () => set({ reps, clean: true })),
      ...p,
    });
  const easy = rec("2027-01-15", 2, 2, { isEasy: true });
  const ask = (s: SessionRec[], t = row(4, 2)) => shouldProposeAdvance(s, state, t, LADDER);

  it("6,6,6,6 / easy Friday / 6,6,6,6 proposes", () => {
    const s = [rec("2027-01-19", 4, 6), easy, rec("2027-01-12", 4, 6)];
    expect(ask(s)).toEqual({ fromStepOrder: 2, toStepOrder: 3 });
  });
  it("an easy session does not count either", () => {
    expect(ask([rec("2027-01-19", 4, 6), rec("2027-01-15", 4, 6, { isEasy: true })])).toBeNull();
  });
  it("a missed rep: none", () => {
    const missed = rec("2027-01-19", 4, 6);
    missed.sets[3] = set({ reps: 5, clean: true });
    expect(ask([missed, easy, rec("2027-01-12", 4, 6)])).toBeNull();
  });
  it("4 × 3 twice: none, the step needs 6", () => {
    expect(ask([rec("2027-01-19", 4, 3), rec("2027-01-12", 4, 3)], row(4, 3))).toBeNull();
  });
  it("a row above the step minimum needs the row's reps", () => {
    expect(ask([rec("2027-01-19", 4, 6), rec("2027-01-12", 4, 6)], row(4, 8))).toBeNull();
  });
  it("a row without reps prints the plan text", () => {
    const test = item(["skill_strength", "vertical_press"], {
      exerciseIds: [3],
      setsMin: 3,
      setsMax: 5,
      repsMin: null,
      repsMax: null,
      isTest: true,
    });
    expect(run(test, { weekday: "tue", isTest: true }).head).toBe("plan text");
  });
});
