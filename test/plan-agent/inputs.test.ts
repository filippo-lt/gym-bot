import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GRAMMAR, HSPU_PREFIXES, HSPU_STATE_PREFIXES } from "../../src/plan-agent/allowed.js";
import { bundleChecker } from "../../src/plan-agent/bundle.js";
import { isBlockingFlag } from "../../src/plan-agent/check-draft.js";
import {
  ConstraintsSchema,
  goalsFileSchema,
  trainingExportSchema,
  withGoals,
} from "../../src/plan-agent/export-schema.js";
import { prepareFiles } from "../../src/plan-agent/prepare.js";
import { sampleExport } from "../../src/plan-agent/sample-history.js";
import { summarize } from "../../src/plan-agent/summary.js";
import { CATALOG_BY_SLUG, PLAN_NAME_MAP } from "../../src/plan-import/exercise-catalog.js";
import { matchHspuPrefix } from "../../src/plan-import/hspu.js";
import { parsePrescription } from "../../src/plan-import/parse-prescription.js";
import { equipment, handMadeDraft, hspuLadder, seedContext, seedRaw } from "./fixtures.js";

const schema = trainingExportSchema(hspuLadder);

describe("sample history", () => {
  it("is valid, made up and deterministic", () => {
    const data = sampleExport();
    expect(schema.parse(data)).toEqual(data);
    expect(data.synthetic).toBe(true);
    expect(data.constraints.start_date).toBe("2027-01-04");
    expect(sampleExport()).toEqual(data);
  });

  it("rejects unknown slugs and HSPU steps", () => {
    const data = sampleExport();
    const first = data.sessions[0];
    if (!first) throw new Error("no sessions");
    const bad = (change: object) =>
      schema.safeParse({ ...data, sessions: [{ ...first, ...change }] }).success;
    expect(bad({})).toBe(true);
    expect(bad({ exercise: "moon_press" })).toBe(false);
    expect(bad({ hspu_step: "moon_step" })).toBe(false);
  });
});

describe("optional session fields", () => {
  const data = sampleExport();
  const set = { reps: 5, load_kg: null, added_kg: null, assist_kg: null, rir: 2 };
  const session = {
    date: "2026-10-05",
    week: 2,
    is_deload: false,
    is_test: false,
    exercise: "pull_up",
    sets: [{ ...set, duration_s: null, clean: true }],
  };
  const of = (change: object, sets: object = {}) => {
    const parsed = schema.parse({
      ...data,
      bodyweight: [{ date: "2026-10-01", kg: 70 }],
      readiness: [],
      sessions: [{ ...session, ...change, sets: [{ ...session.sets[0], ...sets }] }],
    });
    return summarize(parsed, hspuLadder).exercises[0];
  };
  const e1rm = (kg: number) => Math.round(kg * (1 + 7 / 30) * 10) / 10;

  it("default to what old exports meant", () => {
    expect(of({})?.e1rm_kg?.best).toBe(e1rm(70));
    expect(of({})?.best_clean_reps).toBe(5);
  });

  it("change the math where they say something", () => {
    expect(of({ bw_kg: 80 })?.e1rm_kg?.best).toBe(e1rm(80));
    expect(of({ bw_kg: null })?.e1rm_kg).toBeNull();
    expect(of({ per_set_unknown: true })).toMatchObject({ e1rm_kg: null, best_clean_reps: null });
    expect(of({ readiness: "RED" })?.e1rm_kg).toBeNull();
  });

  it("never count a band set as unassisted", () => {
    const mapped = of({}, { band: "red", assist_kg: 15 });
    expect(mapped?.e1rm_kg?.best).toBe(e1rm(55));
    expect(mapped?.best_clean_reps).toBeNull();
    expect(of({}, { band: "blue" })).toMatchObject({ e1rm_kg: null, best_clean_reps: null });
  });

  it("accepts left_out", () => {
    const left_out = [{ exercise: "Sled drag", muscle_group: "back", sessions: 2 }];
    expect(schema.parse({ ...data, left_out }).left_out).toEqual(left_out);
  });
});

describe("constraints", () => {
  const c = sampleExport().constraints;
  const ok = (change: object) => ConstraintsSchema.safeParse({ ...c, ...change }).success;

  it("template and minimum are optional", () => {
    const { week_template: _t, min_session_min: _m, ...old } = c;
    expect(ConstraintsSchema.safeParse(old).success).toBe(true);
  });

  it("current_positions takes front lever positions only", () => {
    expect(ok({ current_positions: ["front_lever_full"] })).toBe(true);
    expect(ok({ current_positions: ["front_lever_raise_tuck"] })).toBe(false);
    expect(ok({ current_positions: ["pull_up"] })).toBe(false);
    expect(ok({ current_positions: [] })).toBe(false);
  });

  it("current_maxes: reps or seconds, a step for hspu only, no duplicates", () => {
    const maxes = (...current_maxes: object[]) => ok({ current_maxes });
    const hspu = { exercise: "hspu", step: "pike_push_up", reps: 7 };
    expect(maxes({ exercise: "dip", reps: 8 }, hspu, { ...hspu, step: "full_wall_hspu" })).toBe(
      true,
    );
    expect(maxes({ exercise: "dip" })).toBe(false);
    expect(maxes({ exercise: "dip", reps: 8, seconds: 8 })).toBe(false);
    expect(maxes({ exercise: "dip", reps: 0 })).toBe(false);
    expect(maxes({ exercise: "nope", reps: 8 })).toBe(false);
    expect(maxes({ exercise: "hspu", reps: 8 })).toBe(false);
    expect(maxes({ exercise: "dip", step: "pike_push_up", reps: 8 })).toBe(false);
    expect(maxes(hspu, hspu)).toBe(false);
  });

  it("rejects a minimum over the maximum, and unknown days or tags", () => {
    expect(ok({ min_session_min: c.max_session_min })).toBe(true);
    expect(ok({ min_session_min: c.max_session_min + 1 })).toBe(false);
    expect(ok({ week_template: { Saturday: { focus: "x", must_have: [] } } })).toBe(false);
    expect(ok({ week_template: { Monday: { focus: "x", must_have: ["legs"] } } })).toBe(false);
  });
});

describe("goals file", () => {
  const data = sampleExport();
  const file = {
    synthetic: true,
    goals: { primary: "Other", secondary: "", notes: "" },
    constraints: { ...data.constraints, max_session_min: 45 },
  };

  it("replaces goals and constraints only", () => {
    const out = withGoals(data, goalsFileSchema(hspuLadder).parse(file));
    expect(out).toEqual({ ...data, goals: file.goals, constraints: file.constraints });
    expect(goalsFileSchema(hspuLadder).safeParse({ ...file, sessions: [] }).success).toBe(false);
  });

  it("takes feedback, and checks HSPU steps against the ladder", () => {
    const parse = (change: object) => goalsFileSchema(hspuLadder).safeParse({ ...file, ...change });
    const entry = { date: "2026-03-01", source: "lifter", text: "x".repeat(500) };
    const goals = (feedback: object) => ({ goals: { ...file.goals, feedback: [feedback] } });
    expect(parse(goals(entry)).data?.goals.feedback).toEqual([entry]);
    expect(parse(goals({ ...entry, text: "x".repeat(501) })).success).toBe(false);
    expect(parse(goals({ ...entry, source: "bot" })).success).toBe(false);
    const current_maxes = [{ exercise: "hspu", step: "nope", reps: 3 }];
    expect(parse({ constraints: { ...file.constraints, current_maxes } }).success).toBe(false);
  });

  it.each([
    [true, false],
    [false, true],
    [false, false],
  ])("is not made up: export %s, goals %s", (export_, goals) => {
    const out = withGoals({ ...data, synthetic: export_ }, { ...file, synthetic: goals });
    expect(out.synthetic).toBe(false);
  });
});

describe("prepared files", () => {
  it("are smaller and lose nothing", async () => {
    const data = sampleExport();
    const { files } = await prepareFiles({ data, equipment, hspuLadder, previousPlan: seedRaw });
    const read = (name: string) => JSON.parse(files.find((f) => f.name === name)?.content ?? "");

    const sets = data.sessions[0]?.sets ?? [];
    const short = read("export.json").sessions[0].sets;
    expect(Object.keys(short[0]).length).toBeLessThan(Object.keys(sets[0] ?? {}).length);
    expect(short.map((s: object) => ({ ...sets[0], ...s }))).toHaveLength(sets.length);
    expect(schema.parse(data)).toEqual(data);

    const { source_url: _u, extraction_notes: _n, ...seed } = JSON.parse(seedRaw);
    const { row_fields, weeks, ...head } = read("previous-plan.json");
    const [first, ...later] = weeks;
    const rows = (list: unknown[][]) =>
      list.map((values) =>
        Object.fromEntries(
          (row_fields as string[]).flatMap((f, i) => (values[i] === null ? [] : [[f, values[i]]])),
        ),
      );
    for (const week of later) {
      for (const day of Object.keys(week.days)) week.days[day] = rows(week.days[day]);
    }
    expect({ ...head, weeks: [first, ...later] }).toEqual(seed);
  }, 30_000);
});

describe("summary", () => {
  const s = summarize(sampleExport(), hspuLadder);
  const of = (slug: string) => s.exercises.find((e) => e.exercise === slug);

  it("covers the block", () => {
    expect(s.weeks_covered).toBe(12);
    expect(s.latest_hspu_step).toBe("partial_rom_wall_hspu");
    expect(s.adherence.usual_days_per_week).toBe(3);
    expect(s.adherence.days_logged_per_week).toHaveLength(12);
    expect(s.adherence.ratio).toBe(0.86);
    expect(s.class_heavy_counts.classes_reported).toBe(11);
    expect(s.readiness_days.RED).toBeGreaterThan(0);
    expect(s.weekly_hard_sets.some((c) => c.week === 1 && c.muscle_group === "back")).toBe(true);
  });

  it("uses the engine's math", () => {
    // Week 1 bench: 55 kg x 6 at RIR 2.
    expect(of("bench_press")?.e1rm_kg?.first).toBe(Math.round(55 * (1 + 8 / 30) * 10) / 10);
    // The bench stall: the latest is not above the best.
    const bench = of("bench_press")?.e1rm_kg;
    expect(bench?.latest).toBeLessThanOrEqual(bench?.best ?? 0);
    expect(of("pull_up")?.best_clean_reps).toBe(9);
  });
});

describe("allowed values", () => {
  it("keeps every plan name once, with its values, in the prepared file", async () => {
    const data = sampleExport();
    const { files } = await prepareFiles({ data, equipment, hspuLadder, previousPlan: seedRaw });
    const a = JSON.parse(files.find((f) => f.name === "allowed.json")?.content ?? "");
    type Option = { slug: string; type: string; muscle_group: string; equipment?: string };
    type Name = { plan_name: string; tags: string[]; options: Option[] };
    const short = Object.entries(a.exercises as Record<string, unknown[][]>).flatMap(
      ([muscle_group, rows]) =>
        rows.map((values): Name => {
          const r = Object.fromEntries(
            (a.exercise_fields as string[]).map((f, i) => [f, values[i]]),
          ) as unknown as Option & Name;
          const { plan_name, tags, ...option } = r;
          return { plan_name, tags, options: [{ ...option, muscle_group }] };
        }),
    );
    const all: Name[] = [...short, ...a.plan_names];
    expect(all.map((p) => p.plan_name).sort()).toEqual(Object.keys(PLAN_NAME_MAP).sort());
    for (const { plan_name, tags, options } of all) {
      const entry = PLAN_NAME_MAP[plan_name];
      expect(tags, plan_name).toEqual(entry?.tags);
      const read = options.map((o) => [o.slug, o.type, o.muscle_group, o.equipment ?? null]);
      const want = (entry?.options ?? []).map((slug) => {
        const c = CATALOG_BY_SLUG.get(slug);
        return [slug, c?.type, c?.muscle_group, c?.equipment_slug];
      });
      expect(read, plan_name).toEqual(want);
    }
    expect(a.main_lifts).toContain("front_squat");
    expect(a.skill_steps.gate_sessions).toBe(2);
    expect(a.skill_steps.front_lever[0]).toEqual({
      plan_name: "Tuck front lever",
      slug: "front_lever_tuck",
      gate_s: 15,
    });
  }, 30_000);

  it("every grammar example parses without a blocking flag", () => {
    for (const [name, prescription] of GRAMMAR.flatMap((g) => g.examples)) {
      const entry = PLAN_NAME_MAP[name];
      expect(entry, name).toBeDefined();
      const types = (entry?.options ?? []).flatMap((s) => CATALOG_BY_SLUG.get(s)?.type ?? []);
      const parsed = parsePrescription(prescription, { types });
      const flags = [
        ...parsed.flags.map((f) => ({ f, sub_item: 0 })),
        ...parsed.extras.flatMap((x) => x.flags.map((f) => ({ f, sub_item: 1 }))),
      ];
      const blocking = flags.filter(({ f, sub_item }) =>
        isBlockingFlag(f, { sub_item, prescription_raw: prescription }),
      );
      expect(blocking, prescription).toEqual([]);
    }
  });

  it("HSPU prefixes match the importer", () => {
    for (const { prefix, step } of HSPU_PREFIXES) {
      expect(matchHspuPrefix(prefix)).toMatchObject({ kind: "step", step });
    }
    for (const prefix of HSPU_STATE_PREFIXES) {
      expect(matchHspuPrefix(prefix)).toMatchObject({ kind: "state" });
    }
  });
});

describe("bundled checker", () => {
  it("runs with plain node outside the repo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-agent-"));
    try {
      const put = (name: string, content: string) => writeFileSync(join(dir, name), content);
      put("check.mjs", await bundleChecker());
      put("context.json", JSON.stringify(seedContext));
      put("plan.json", seedRaw);
      put(
        "bad.json",
        handMadeDraft((d) => void d.weeks.pop()),
      );
      const run = (plan: string) => ["check.mjs", plan, "context.json"];
      const ok = execFileSync(process.execPath, run("plan.json"), { cwd: dir, encoding: "utf8" });
      expect(ok).toContain("Status: needs_review");
      expect(ok).toContain("Errors: 0");
      const bad = spawnSync(process.execPath, run("bad.json"), { cwd: dir, encoding: "utf8" });
      expect(bad.status).toBe(1);
      expect(bad.stdout).toContain("week_count");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
