import { resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { seedExercises } from "../../src/db/seed-exercises.js";
import { seedPlan } from "../../src/db/seed-plan.js";
import { executeActions } from "../../src/logging/execute.js";
import { stageLogSets } from "../../src/logging/resolve.js";
import type { LogSetsInput } from "../../src/logging/types.js";
import { executeSwap } from "../../src/plan/swap-execute.js";
import { resolveSwap } from "../../src/plan/swap-stage.js";
import { applyOverrides } from "../../src/plan-import/apply-overrides.js";
import { buildPlan } from "../../src/plan-import/build-plan.js";
import { CATALOG } from "../../src/plan-import/exercise-catalog.js";
import {
  loadEquipment,
  loadHspuLadder,
  loadOverrides,
  readPlanFile,
} from "../../src/plan-import/load-seed.js";
import { getAlternativeFacts } from "../../src/queries/alternatives.js";
import { connect, exId, MON } from "./logging-fixture.js";

const { sql, db } = connect();
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const seed = (name: string) => resolve(import.meta.dirname, "../../seed", name);
const equipment = loadEquipment(seed("equipment.json"));
const all = { equipment, exercises: CATALOG };
const TODAY = "2026-09-28";

async function seedFirstPlan() {
  const plan = buildPlan(readPlanFile(seed("hybrid-strength-plan.json")), {
    equipment,
    hspuLadder: loadHspuLadder(seed("hspu-ladder.json")),
  });
  await seedPlan(db, applyOverrides(plan, loadOverrides(seed("plan-overrides.json"))));
}

const count = async (table: string) =>
  ((await sql.unsafe(`select count(*)::int as n from ${table}`))[0]?.n ?? -1) as number;

beforeEach(async () => {
  await sql`truncate table suggestions, readiness_logs, user_state, proposals, write_ledger, pending_actions, memory_items, log_entries, log_groups, session_items, session_overrides, planned_item_options, planned_items, plan_weeks, plan_versions, plans, hspu_ladder, exercises, equipment restart identity cascade`;
});

describe("seedExercises", () => {
  it("inserts everything on an empty database, then nothing", async () => {
    const first = await seedExercises(db, all);
    expect(first.inserted).toEqual(CATALOG.map((c) => c.slug));
    expect(first).toMatchObject({ existing: 0, skipped: [] });
    expect(await count("equipment")).toBe(equipment.length);
    const [press] = await sql`select e.is_main_lift, q.slug as equipment from exercises e
      join equipment q on q.id = e.equipment_id where e.slug = 'db_bench_press'`;
    expect(press).toEqual({ is_main_lift: true, equipment: "dumbbells" });
    expect(await seedExercises(db, all)).toEqual({
      inserted: [],
      existing: CATALOG.length,
      skipped: [],
    });
  });

  it("adds the rest to a seeded database", async () => {
    await seedFirstPlan();
    const before = await count("exercises");
    const r = await seedExercises(db, all);
    expect(r.existing).toBe(before);
    expect(r.inserted).toHaveLength(CATALOG.length - before);
    expect(r.skipped).toEqual([]);
    expect(await count("exercises")).toBe(CATALOG.length);
  });

  it("a dry run writes nothing", async () => {
    const r = await seedExercises(db, { ...all, dryRun: true });
    expect(r.inserted).toHaveLength(CATALOG.length);
    expect(await count("exercises")).toBe(0);
    expect(await count("equipment")).toBe(0);
  });

  it("keeps changed rows and reports a name clash", async () => {
    await seedFirstPlan();
    await sql`update exercises set name = 'My bench', is_main_lift = false where slug = 'bench_press'`;
    await sql`update equipment set step_kg = 1.25 where slug = 'barbell'`;
    await sql`insert into exercises (slug, name, muscle_group, type, is_main_lift) values ('my_dips', 'DIPS', 'chest', 'bodyweight_reps', false)`;
    const r = await seedExercises(db, all);
    expect(r.skipped).toEqual([{ slug: "dip", clashesWith: "my_dips" }]);
    expect(r.inserted).not.toContain("dip");
    const [bench] = await sql`select name, is_main_lift from exercises where slug = 'bench_press'`;
    expect(bench).toEqual({ name: "My bench", is_main_lift: false });
    const [bar] = await sql`select step_kg::float as step from equipment where slug = 'barbell'`;
    expect(bar?.step).toBe(1.25);
  });

  it("a swap to a new exercise and a tuck front lever hold work afterwards", async () => {
    await seedFirstPlan();
    await seedExercises(db, all);

    const swap = await resolveSwap(
      db,
      {
        exercise: { said: "bench press" },
        replacement: { said: "DB bench press" },
        scope: "rest",
        days: "every_day",
      },
      TODAY,
    );
    if (!swap.ok) throw new Error(swap.reply);
    expect(swap.resolved.to.slug).toBe("db_bench_press");
    const done = await db.transaction((tx) =>
      executeSwap(tx, swap.resolved, "DB bench press", TODAY),
    );
    expect("refused" in done).toBe(false);

    const hold: LogSetsInput = {
      exercise: { said: "tuck front lever" },
      sets: { count: 3, duration_s: 12 },
      guessed_fields: [],
      needs_confirmation: false,
    };
    const staged = await stageLogSets(db, hold, MON);
    if (!staged.ok) throw new Error(staged.error);
    await executeActions(db, "u:1", [staged.action], { now: MON });
    const rows = await sql`
      select duration_s from log_entries join log_groups g on g.id = group_id
      where g.exercise_id = ${await exId(sql, "front_lever_tuck")}`;
    expect(rows.map((r) => Number(r.duration_s))).toEqual([12, 12, 12]);
  });

  it('"front lever" alone asks which position', async () => {
    await seedExercises(db, all);
    const r = await stageLogSets(
      db,
      {
        exercise: { said: "front lever" },
        sets: { count: 3, duration_s: 10 },
        guessed_fields: [],
        needs_confirmation: false,
      },
      MON,
    );
    if (!r.ok || r.action.kind !== "clarify_exercise") throw new Error("expected a question");
    expect(r.action.candidates.map((c) => c.slug).slice(0, 5)).toEqual([
      "front_lever_tuck",
      "front_lever_advanced_tuck",
      "front_lever_one_leg",
      "front_lever_straddle",
      "front_lever_full",
    ]);
  });
});

describe("alternatives over the exercise list", () => {
  const slugs = async (slug: string) => {
    const f = await getAlternativeFacts(db, { id: await exId(sql, slug) }, TODAY);
    return { tags: f?.movementTags, found: f?.samePatternInCatalog.map((e) => e.slug) ?? [] };
  };

  async function check() {
    const bench = await slugs("bench_press");
    expect(bench.tags).toEqual(["horizontal_press"]);
    expect(bench.found).toContain("db_bench_press");
    expect(bench.found).not.toContain("db_fly");
    expect(bench.found).not.toContain("bench_press");
    expect(bench.found).toHaveLength(13);
    expect((await slugs("front_lever_raise_tuck")).found).toHaveLength(15);

    const curl = await slugs("db_curl");
    expect(curl.tags).toEqual([]);
    expect([...curl.found].sort()).toEqual([
      "barbell_curl",
      "cable_curl",
      "hammer_curl",
      "incline_db_curl",
    ]);

    expect((await slugs("squat")).found).toContain("hack_squat");
    expect((await slugs("db_row")).found).toContain("cable_row");
    // Same muscle group before the others.
    const hinge = (await slugs("deadlift")).found;
    expect(hinge.indexOf("single_leg_rdl")).toBeLessThan(hinge.indexOf("hip_thrust"));

    const lever = await slugs("front_lever_tuck");
    expect(lever.tags).toEqual([]);
    expect([...lever.found].sort()).toEqual([
      "front_lever_advanced_tuck",
      "front_lever_full",
      "front_lever_negative",
      "front_lever_one_leg",
      "front_lever_raise_tuck",
      "front_lever_row_tuck",
      "front_lever_straddle",
      "front_lever_tuck_band",
      "pull_up",
    ]);
  }

  it("finds exercises the plan does not use", async () => {
    await seedFirstPlan();
    await seedExercises(db, all);
    await check();
  });

  it("works without a plan version", async () => {
    await seedExercises(db, all);
    await check();
  });
});
