import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  allowedValues,
  GRAMMAR,
  HSPU_PREFIXES,
  HSPU_STATE_PREFIXES,
} from "../../src/plan-agent/allowed.js";
import { bundleChecker } from "../../src/plan-agent/bundle.js";
import { isBlockingFlag } from "../../src/plan-agent/check-draft.js";
import { trainingExportSchema } from "../../src/plan-agent/export-schema.js";
import { sampleExport } from "../../src/plan-agent/sample-history.js";
import { summarize } from "../../src/plan-agent/summary.js";
import { CATALOG_BY_SLUG, PLAN_NAME_MAP } from "../../src/plan-import/exercise-catalog.js";
import { matchHspuPrefix } from "../../src/plan-import/hspu.js";
import { parsePrescription } from "../../src/plan-import/parse-prescription.js";
import { handMadeDraft, hspuLadder, seedContext, seedRaw } from "./fixtures.js";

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
  it("lists every plan name", () => {
    const a = allowedValues(hspuLadder);
    expect(a.plan_names.map((p) => p.plan_name)).toEqual(Object.keys(PLAN_NAME_MAP));
  });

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
