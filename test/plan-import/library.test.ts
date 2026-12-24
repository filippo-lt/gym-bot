import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { judgeGivenSlug } from "../../src/logging/resolve.js";
import { applyOverrides } from "../../src/plan-import/apply-overrides.js";
import { buildPlan } from "../../src/plan-import/build-plan.js";
import { CATALOG, CATALOG_BY_SLUG } from "../../src/plan-import/exercise-catalog.js";
import {
  FRONT_LEVER_STEPS,
  LIBRARY,
  SKILL_GATE_SESSIONS,
} from "../../src/plan-import/exercise-library.js";
import {
  loadEquipment,
  loadHspuLadder,
  loadOverrides,
  readPlanFile,
} from "../../src/plan-import/load-seed.js";
import { parsePrescription } from "../../src/plan-import/parse-prescription.js";
import { vocabularyNames } from "../../src/stt/stt.js";

const seed = (name: string) => resolve(import.meta.dirname, "../../seed", name);
const equipment = loadEquipment(seed("equipment.json"));
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

describe("exercise list", () => {
  it("has at least 100 real exercises with unique slugs", () => {
    const skip = new Set(["warmup", "mobility", "recovery", "class"]);
    expect(CATALOG.filter((c) => !skip.has(c.type)).length).toBeGreaterThanOrEqual(100);
    expect(CATALOG_BY_SLUG.size).toBe(CATALOG.length);
  });

  it("gives every name, slug and alias to exactly one exercise", () => {
    const owners = new Map<string, Set<string>>();
    for (const c of CATALOG) {
      for (const label of [c.name, c.slug, ...c.aliases].map(norm)) {
        owners.set(label, (owners.get(label) ?? new Set()).add(c.slug));
      }
    }
    expect([...owners].filter(([, slugs]) => slugs.size > 1)).toEqual([]);
  });

  it("library rows use known equipment and no special type", () => {
    const known = new Set(equipment.map((e) => e.slug));
    for (const { exercise: x } of LIBRARY) {
      expect(["bodyweight_plus", "skill_ladder"], x.slug).not.toContain(x.type);
      if (x.load_basis) expect(x.equipment_slug, x.slug).not.toBeNull();
      if (x.equipment_slug) expect(known.has(x.equipment_slug), x.slug).toBe(true);
    }
  });

  it("leaves the first plan's resolved_hash unchanged", () => {
    const plan = buildPlan(readPlanFile(seed("hybrid-strength-plan.json")), {
      equipment,
      hspuLadder: loadHspuLadder(seed("hspu-ladder.json")),
    });
    expect(applyOverrides(plan, loadOverrides(seed("plan-overrides.json"))).resolved_hash).toBe(
      "e2d4b65e91f1ddf29ab37b104d30e218aa8a9fa817d7adb13fca77c6ae7a39ad",
    );
  });

  it("every name and alias is accepted with its slug", () => {
    for (const c of CATALOG) {
      for (const said of [c.name, ...c.aliases]) {
        expect(judgeGivenSlug(said, c, CATALOG), said).toEqual({ kind: "ok", slug: c.slug });
      }
    }
  });

  it.each([
    ["rear fly", "db_fly"],
    ["incline curl", "db_curl"],
    ["dumbbell press", "chest_press_machine"],
  ])("asks when another exercise fits %s better than %s", (said, slug) => {
    const given = CATALOG_BY_SLUG.get(slug);
    if (!given) throw new Error(slug);
    expect(judgeGivenSlug(said, given, CATALOG).kind).toBe("clarify");
  });

  it.each([
    ["benching", "bench_press"],
    ["incline dumbbells", "incline_db_bench"],
    ["lat raises", "lateral_raise"],
    ["leg raises", "hanging_leg_raise"],
    ["bulgarians", "bulgarian_split_squat"],
    ["tricep extensions", "triceps_extension"],
    ["lat pulldowns", "lat_pulldown"],
    ["machine rows", "machine_row"],
    ["cable rows", "cable_row"],
    ["split squats", "bulgarian_split_squat"],
    ["front lever", "front_lever_tuck"],
    ["dumbbell bench presses", "db_bench_press"],
    ["dumbbell curls", "db_curl"],
    ["knee raises", "hanging_knee_raise"],
    ["ring rows", "ring_row"],
    ["overhead presses", "overhead_press"],
    ["handstand", "handstand"],
  ])("still accepts %s as %s", (said, slug) => {
    const given = CATALOG_BY_SLUG.get(slug);
    if (!given) throw new Error(slug);
    expect(judgeGivenSlug(said, given, CATALOG)).toEqual({ kind: "ok", slug });
  });

  it("leaves warmup, mobility, class, recovery and hiit out of the voice vocabulary", () => {
    const names = vocabularyNames(CATALOG);
    expect(names).toContain("Tuck front lever");
    for (const name of ["Bike warm-up", "Yoga", "Calisthenics class", "Steady bike"]) {
      expect(names).not.toContain(name);
    }
  });
});

describe("front lever steps", () => {
  it("are five timed exercises in order, only the last without a gate", () => {
    expect(FRONT_LEVER_STEPS.map((s) => s.order)).toEqual([1, 2, 3, 4, 5]);
    expect(FRONT_LEVER_STEPS.map((s) => s.gate_s === null)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(SKILL_GATE_SESSIONS).toBe(2);
    for (const s of FRONT_LEVER_STEPS) {
      expect(CATALOG_BY_SLUG.get(s.slug)?.type, s.slug).toBe("timed");
      const parsed = parsePrescription("4 × 8–12s", { types: ["timed"] });
      expect(parsed.flags, s.slug).toEqual([]);
      expect(parsed).toMatchObject({ sets_min: 4, duration_s_min: 8, duration_s_max: 12 });
    }
  });
});
