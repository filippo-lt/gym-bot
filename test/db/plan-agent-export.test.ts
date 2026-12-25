/** The plan agent's export from the database. All rows are made up. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadSeries, repsSeries } from "../../src/charts/series.js";
import { exportHistory } from "../../src/plan-agent/export-history.js";
import { type GoalsFile, trainingExportSchema } from "../../src/plan-agent/export-schema.js";
import { sampleExport } from "../../src/plan-agent/sample-history.js";
import { summarize } from "../../src/plan-agent/summary.js";
import { currentE1rm } from "../../src/progression/e1rm.js";
import {
  loadExerciseInfos,
  loadPlanEnv,
  loadSessionRecs,
} from "../../src/progression/load-history.js";
import { hspuLadder as ladder } from "../plan-agent/fixtures.js";
import { connect, exId, resetAndSeed } from "./logging-fixture.js";

const { sql, db } = connect();
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const sample = sampleExport();
const goals: GoalsFile = { synthetic: true, goals: sample.goals, constraints: sample.constraints };
const run = (range: { from?: string; to?: string } = {}) =>
  exportHistory(db, { goals, ladder, to: "2026-10-31", ...range });

interface SetRow {
  reps?: number;
  load?: number;
  added?: number;
  assist?: number;
  band?: string;
  rir?: number;
  rirPlus?: boolean;
  clean?: boolean;
  duration?: number;
  pad?: number;
}

async function group(
  slug: string,
  date: string,
  sets: SetRow[],
  g: {
    source?: "text" | "import";
    time?: string;
    bw?: number;
    level?: "GREEN" | "YELLOW" | "RED";
    perSetUnknown?: boolean;
    step?: string;
    note?: string;
  } = {},
) {
  const exerciseId = await exId(sql, slug);
  const [step] = await sql`select id from hspu_ladder where slug = ${g.step ?? ""}`;
  const [row] = await sql`
    insert into log_groups (session_date, performed_at, exercise_id, source, bw_kg,
      readiness_level, per_set_unknown, hspu_step_id, note)
    values (${date}, ${`${date}T${g.time ?? "08:00"}:00Z`}, ${exerciseId}, ${g.source ?? "text"},
      ${g.bw ?? null}, ${g.level ?? null}, ${g.perSetUnknown ?? false}, ${step?.id ?? null},
      ${g.note ?? null}) returning id`;
  const [last] = await sql`
    select coalesce(max(e.set_index), 0)::int as n from log_entries e
    join log_groups lg on lg.id = e.group_id
    where lg.exercise_id = ${exerciseId} and lg.session_date = ${date}`;
  for (const [i, s] of sets.entries()) {
    await sql`insert into log_entries (group_id, set_index, reps, load_kg, added_kg, assist_kg,
        band, rir, rir_plus, clean, duration_s, pad_height, note)
      values (${row?.id}, ${(last?.n ?? 0) + i + 1}, ${s.reps ?? null}, ${s.load ?? null},
        ${s.added ?? null}, ${s.assist ?? null}, ${s.band ?? null}, ${s.rir ?? null},
        ${s.rirPlus ?? false}, ${s.clean ?? null}, ${s.duration ?? null}, ${s.pad ?? null},
        ${g.note ?? null})`;
  }
}

async function acceptHspu(toStepOrder: number, at: string) {
  await sql`insert into proposals (kind, payload, status, decided_at)
    values ('hspu_advance', ${JSON.stringify({ toStepOrder })}::text::jsonb, 'accepted', ${at})`;
}

/** A catalog-less exercise, as a swap in the bot creates it. */
async function swapCreated(slug: string, name: string) {
  await sql`insert into exercises (slug, name, muscle_group, type, is_main_lift)
    values (${slug}, ${name}, 'back', 'bodyweight_reps', false)`;
}

beforeEach(async () => {
  await resetAndSeed(db, sql);
  await sql`update exercises set muscle_group = 'back' where slug = 'pull_up'`;
  await sql`update equipment set bands = '{"red": 15}' where slug = 'pullup'`;
});

async function history() {
  await sql`insert into bodyweight_logs (date, kg, source) values
    ('2026-09-28', 70, 'bot'), ('2026-09-30', 70.5, 'bot')`;
  // Squat: an import with a total only, then two log groups on one day.
  await group("squat", "2026-09-21", [{ reps: 15, load: 60 }], {
    source: "import",
    perSetUnknown: true,
  });
  await group("squat", "2026-09-28", [{ reps: 5, load: 80, rir: 2 }], { level: "GREEN" });
  await group("squat", "2026-09-28", [{ reps: 4, load: 85, rir: 1 }], {
    level: "GREEN",
    time: "09:00",
  });
  await group("squat", "2026-10-05", [{ reps: 8, load: 80, rir: 4, rirPlus: true }]);
  // Pull-up: added weight with a bodyweight that the list does not have, then bands.
  await group("pull_up", "2026-09-29", [{ reps: 4, added: 10, rir: 2, clean: true }], { bw: 72 });
  await group("pull_up", "2026-09-30", [{ reps: 7, added: 0, rir: 1, clean: true }], { bw: 71 });
  await group("pull_up", "2026-10-06", [{ reps: 10, band: "red", rir: 2, clean: true }], {
    bw: 71,
  });
  await group("pull_up", "2026-10-07", [{ reps: 12, band: "blue", rir: 2, clean: true }], {
    bw: 71,
  });
  await group("hspu", "2026-09-29", [{ reps: 3, clean: true, pad: 10 }], {
    step: "hspu_negative",
  });
}

async function engine(slug: string) {
  const id = await exId(sql, slug);
  const env = await loadPlanEnv(db);
  if (!env) throw new Error("no plan");
  const info = (await loadExerciseInfos(db, [id]))[id];
  if (!info) throw new Error("no exercise");
  const recs = (await loadSessionRecs(db, env, { [id]: info }, [id], null)).get(id) ?? [];
  return { info, recs };
}

describe("exportHistory", () => {
  it("writes sessions sorted by date and exercise, with the optional fields", async () => {
    await history();
    const { data, leftOut } = await run();
    expect(leftOut).toEqual([]);
    expect(data.synthetic).toBe(false);
    expect(data.as_of).toBe("2026-10-31");
    expect(data.goals).toEqual(goals.goals);
    expect(data.constraints).toEqual(goals.constraints);
    expect(trainingExportSchema(ladder).parse(JSON.parse(JSON.stringify(data)))).toEqual(data);
    expect(data.sessions.map((s) => `${s.date} ${s.exercise}`)).toEqual([
      "2026-09-21 squat",
      "2026-09-28 squat",
      "2026-09-29 hspu",
      "2026-09-29 pull_up",
      "2026-09-30 pull_up",
      "2026-10-05 squat",
      "2026-10-06 pull_up",
      "2026-10-07 pull_up",
    ]);
    const at = (date: string, slug: string) =>
      data.sessions.find((s) => s.date === date && s.exercise === slug);

    const imported = at("2026-09-21", "squat");
    expect(imported).toMatchObject({ source: "import", per_set_unknown: true, week: null });
    const merged = at("2026-09-28", "squat");
    expect(merged?.sets.map((s) => s.load_kg)).toEqual([80, 85]);
    expect(merged).toMatchObject({ week: 1, is_deload: false });
    expect(Object.keys(merged ?? {})).not.toContain("source");
    expect(at("2026-10-05", "squat")?.sets[0]).toMatchObject({ rir: 4, rir_plus: true });
    expect(at("2026-09-29", "hspu")).toMatchObject({ hspu_step: "hspu_negative", pad_height: 10 });
    expect(at("2026-09-29", "pull_up")).not.toHaveProperty("bw_kg");
    expect(at("2026-09-30", "pull_up")).toMatchObject({ bw_kg: 71 });
    expect(at("2026-10-06", "pull_up")?.sets[0]).toMatchObject({ band: "red", assist_kg: 15 });
    expect(at("2026-10-07", "pull_up")?.sets[0]).toMatchObject({
      band: "unmapped",
      assist_kg: null,
    });
    // Logged bodyweight first, else the one stored with a session of that date.
    expect(data.bodyweight).toEqual([
      { date: "2026-09-28", kg: 70 },
      { date: "2026-09-29", kg: 72 },
      { date: "2026-09-30", kg: 70.5 },
      { date: "2026-10-06", kg: 71 },
      { date: "2026-10-07", kg: 71 },
    ]);
  });

  it("gives the summary the same e1RM and best reps as the engine and the charts", async () => {
    await history();
    const summary = summarize((await run()).data, ladder);
    const round = (n: number) => Math.round(n * 10) / 10;
    for (const slug of ["squat", "pull_up"]) {
      const { info, recs } = await engine(slug);
      const points = loadSeries(recs, info).flatMap((p) => (p.e1rm === null ? [] : [p.e1rm]));
      const strict =
        slug === "pull_up"
          ? recs.map((r) => ({
              ...r,
              sets: r.sets.filter((x) => !x.addedKg && !x.assistKg && x.band === null),
            }))
          : recs;
      const own = summary.exercises.find((e) => e.exercise === slug);
      expect(points.length).toBeGreaterThan(1);
      expect(own?.e1rm_kg).toEqual({
        first: round(points[0] as number),
        latest: round(points.at(-1) as number),
        best: round(Math.max(...points)),
        current: round(currentE1rm(recs, info)?.value as number),
      });
      expect(own?.best_clean_reps).toBe(
        Math.max(...repsSeries(strict, info).flatMap((p) => p.bestSet ?? [])),
      );
    }
    // Neither the mapped nor the unmapped band counts as an unassisted set.
    expect(summary.exercises.find((e) => e.exercise === "pull_up")?.best_clean_reps).toBe(7);
  });

  it("limits everything to the range, both ends included", async () => {
    await history();
    await sql`insert into class_logs (date, heavy_groups, source) values
      ('2026-09-24', '{legs}', 'bot'), ('2026-10-01', '{pull}', 'bot'), ('2026-10-08', '{push}', 'bot')`;
    await acceptHspu(2, "2026-10-09T10:00:00Z");
    const { data } = await run({ from: "2026-09-29", to: "2026-10-05" });
    expect(data.as_of).toBe("2026-10-05");
    expect([...new Set(data.sessions.map((s) => s.date))]).toEqual([
      "2026-09-29",
      "2026-09-30",
      "2026-10-05",
    ]);
    expect(data.classes).toEqual([{ date: "2026-10-01", heavy: ["pull"] }]);
    expect(data.bodyweight.map((b) => b.date)).toEqual(["2026-09-29", "2026-09-30"]);
    await expect(run({ from: "2026-10-06", to: "2026-10-05" })).rejects.toThrow("is after");
  });

  it("takes the frozen level of a date, else the level of a session", async () => {
    await group("squat", "2026-09-28", [{ reps: 5, load: 80, rir: 2 }], { level: "GREEN" });
    await group("squat", "2026-09-29", [{ reps: 5, load: 80, rir: 2 }], { level: "YELLOW" });
    await sql`insert into readiness_logs (date, at, kind, source, level, note) values
      ('2026-09-28', '2026-09-28T03:00:00Z', 'button_ok', 'derived', 'RED', 'x'),
      ('2026-09-30', '2026-09-30T03:00:00Z', 'button_ok', 'derived', 'GREEN', 'x')`;
    const { data } = await run();
    expect(data.readiness).toEqual([
      { date: "2026-09-28", level: "RED" },
      { date: "2026-09-29", level: "YELLOW" },
      { date: "2026-09-30", level: "GREEN" },
    ]);
    // The engine reads the level of the log group, so the difference is kept.
    expect(data.sessions.map((s) => s.readiness)).toEqual(["GREEN", undefined]);
  });

  it("keeps an accepted HSPU advance as a set-less session, not as training done", async () => {
    await history();
    await acceptHspu(2, "2026-10-09T10:00:00Z");
    const { data } = await run();
    expect(data.sessions.at(-1)).toMatchObject({
      date: "2026-10-09",
      exercise: "hspu",
      hspu_step: "partial_rom_wall_hspu",
      sets: [],
    });
    const summary = summarize(data, ladder);
    expect(summary.latest_hspu_step).toBe("partial_rom_wall_hspu");
    expect(summary.exercises.find((e) => e.exercise === "hspu")?.sessions_done).toBe(1);
    expect(summary.adherence.days_logged_per_week.reduce((a, b) => a + b, 0)).toBe(6);
  });

  it("fails on an HSPU step the seed ladder does not have", async () => {
    await sql`insert into hspu_ladder (step_order, slug, name) values (9, 'moon_step', 'Moon')`;
    await group("hspu", "2026-09-29", [{ reps: 1 }], { step: "moon_step" });
    await expect(run()).rejects.toThrow('HSPU step "moon_step"');
  });

  it("lists swap-created exercises apart", async () => {
    await swapCreated("sled_drag", "Sled drag");
    await group("sled_drag", "2026-09-28", [{ reps: 8 }]);
    await group("sled_drag", "2026-09-28", [{ reps: 8 }], { time: "09:00" });
    await group("sled_drag", "2026-10-05", [{ reps: 9 }]);
    const { data, leftOut } = await run();
    expect(data.sessions).toEqual([]);
    expect(leftOut).toEqual([{ exercise: "Sled drag", muscle_group: "back", sessions: 2 }]);
    expect(data.left_out).toEqual(leftOut);
  });

  it("never exports free text", async () => {
    await group("squat", "2026-09-28", [{ reps: 5, load: 80, rir: 2 }], { note: "SECRET note" });
    await sql`insert into class_logs (date, raw_text, photo_file_id, parsed, heavy_groups, source)
      values ('2026-10-01', 'SECRET board', 'SECRET-photo', '{"moves": ["SECRET move"]}',
        '{pull}', 'bot')`;
    await sql`insert into readiness_logs (date, at, kind, source, level, note) values
      ('2026-09-28', '2026-09-28T03:00:00Z', 'button_ok', 'derived', 'GREEN', 'SECRET day')`;
    const { data } = await run();
    expect(data.classes).toEqual([{ date: "2026-10-01", heavy: ["pull"] }]);
    expect(JSON.stringify(data)).not.toContain("SECRET");
  });

  it("writes nothing", async () => {
    await history();
    await acceptHspu(2, "2026-10-09T10:00:00Z");
    const snapshot = async () => {
      const tables = await sql`select tablename from pg_tables where schemaname = 'public'`;
      const out: Record<string, string> = {};
      for (const { tablename } of tables) {
        const [r] = await sql`
          select coalesce(string_agg(t.xmin::text || t.ctid::text, ',' order by t.ctid), '') as v
          from ${sql(tablename)} t`;
        out[tablename] = r?.v;
      }
      return out;
    };
    const before = await snapshot();
    await run();
    expect(await snapshot()).toEqual(before);
  });

  it("exports an empty history", async () => {
    const { data, leftOut } = await run();
    expect(data).toMatchObject({ sessions: [], bodyweight: [], readiness: [], classes: [] });
    expect(leftOut).toEqual([]);
    expect(summarize(data, ladder).exercises).toEqual([]);
  });

  it("needs a plan", async () => {
    await sql`truncate table plans cascade`;
    await expect(run()).rejects.toThrow("No plan in the database");
  });
});
