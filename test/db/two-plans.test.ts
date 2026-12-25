/**
 * Two plans in one database (docs/superpowers/specs/2026-12-24-two-plans-design.md). Plan 1 is the
 * real seed (Mon 2026-09-28, 12 weeks, ends Sun 2026-12-20); plan 2 is its first 6 weeks with a new
 * start date, by default Mon 2027-01-11 (ends Sun 2027-02-21).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { buildBackup } from "../../src/backup/export.js";
import { parseBackupFile, restoreBackup } from "../../src/backup/restore.js";
import { formatNext, formatPlan } from "../../src/bot/query-format.js";
import { getSession, getWeek } from "../../src/bot/session.js";
import { buildChart } from "../../src/charts/index.js";
import { loadVolumeRows } from "../../src/charts/load.js";
import * as schema from "../../src/db/schema/index.js";
import { SeedConflictError, seedPlan } from "../../src/db/seed-plan.js";
import { morningJob } from "../../src/jobs/morning.js";
import { runDueJobs } from "../../src/jobs/runner.js";
import { applyDeloadProposal, ensureDeloadProposal } from "../../src/plan/deload-proposal.js";
import { loadVersionIndex, planDayOn, planDaysBetween } from "../../src/plan/effective.js";
import { executeSwap } from "../../src/plan/swap-execute.js";
import { resolveSwap } from "../../src/plan/swap-stage.js";
import { undoPlanChange } from "../../src/plan/undo.js";
import { addDays } from "../../src/plan-import/build-plan.js";
import {
  applyOverrides,
  buildPlan,
  loadEquipment,
  loadHspuLadder,
  loadOverrides,
  parseDayFocus,
  readPlanFile,
} from "../../src/plan-import/index.js";
import type { ResolvedPlan } from "../../src/plan-import/types.js";
import { currentE1rm } from "../../src/progression/e1rm.js";
import {
  loadDriftSignals,
  loadExerciseInfos,
  loadGateEvents,
  loadPullupExercise,
  loadReadinessSignals,
  loadSessionInput,
  loadSessionRecs,
} from "../../src/progression/load-history.js";
import { loadSessionAdvice } from "../../src/progression/session-advice.js";
import { getPlanOverview, nextItem } from "../../src/queries/plan-overview.js";
import { readExerciseHistory } from "../../src/queries/read-tools.js";
import { connect, exId, resetAndSeed } from "./logging-fixture.js";

const { sql, db } = connect();

const PLAN_FILE = readPlanFile("seed/hybrid-strength-plan.json");
const PLAN_1 = applyOverrides(
  buildPlan(PLAN_FILE, {
    equipment: loadEquipment("seed/equipment.json"),
    hspuLadder: loadHspuLadder("seed/hspu-ladder.json"),
  }),
  loadOverrides("seed/plan-overrides.json"),
);

const GAP = "2027-01-11";
const BACK_TO_BACK = "2026-12-21";
const OVERLAP = "2026-12-07";

function planTwo(start: string = GAP, name = "Plan Two"): ResolvedPlan {
  const p = structuredClone(PLAN_1);
  p.resolved_hash = `resolved-${name}`;
  p.plan.name = name;
  p.plan.source_hash = `hash-${name}`;
  p.plan.start_date = start;
  p.plan.weeks = p.plan.weeks
    .filter((w) => w.week <= 6)
    .map((w) => ({ ...w, start_date: addDays(start, 7 * (w.week - 1)) }));
  p.plan.weeks_count = 6;
  p.plan.items = p.plan.items.filter((i) => i.week <= 6);
  return p;
}

const seedTwo = (start: string = GAP) =>
  seedPlan(db, planTwo(start), { dayFocus: { mon: "Yoga" } });

async function truncateAll() {
  await sql`truncate table suggestions, readiness_logs, user_state, proposals, write_ledger, pending_actions, memory_items, conversation_messages, usage_logs, job_runs, log_entries, log_groups, session_items, class_logs, weekly_metrics, bodyweight_logs, session_overrides, planned_item_options, planned_items, plan_weeks, plan_versions, plans, hspu_ladder, exercises, equipment restart identity cascade`;
}

beforeEach(async () => {
  await truncateAll();
  await seedPlan(db, PLAN_1);
});

// Later files expect the shared baseline.
afterAll(async () => {
  await truncateAll();
  await resetAndSeed(db, sql);
  await sql.end({ timeout: 5 });
});

const PLAN_1_ID = 1;
const PLAN_2_ID = 2;

async function log(
  slug: string,
  date: string,
  sets: { reps: number; load?: number; rir?: number; clean?: boolean }[],
  suggestionId: number | null = null,
) {
  const [g] = await sql`
    insert into log_groups (session_date, performed_at, exercise_id, source, bw_kg, suggestion_id)
    values (${date}, ${`${date}T08:00:00Z`}, ${await exId(sql, slug)}, 'text', 70, ${suggestionId})
    returning id`;
  for (const [i, s] of sets.entries()) {
    await sql`insert into log_entries (group_id, set_index, reps, load_kg, rir, clean)
      values (${g?.id}, ${i + 1}, ${s.reps}, ${s.load ?? null}, ${s.rir ?? null}, ${s.clean ?? null})`;
  }
}

const metric = (planId: number, week: number, name: string, value: number) =>
  sql`insert into weekly_metrics (plan_id, plan_week, metric, value_num, source)
    values (${planId}, ${week}, ${name}, ${value}, 'bot')`;

const versionsByPlan = async () =>
  (
    await sql`select plan_id, count(*)::int as n from plan_versions group by plan_id order by plan_id`
  ).map((r) => [r.plan_id, r.n]);

describe("which plan owns a date", () => {
  it("covers the last day, the gap, plan 2 and after it", async () => {
    await seedTwo();
    expect(await planDayOn(db, "2026-09-27")).toEqual({
      kind: "before_start",
      startDate: "2026-09-28",
    });
    expect(await planDayOn(db, "2026-12-20")).toMatchObject({
      kind: "rest",
      planId: PLAN_1_ID,
      week: 12,
    });
    for (const date of ["2026-12-21", "2027-01-10"]) {
      expect(await planDayOn(db, date)).toEqual({ kind: "before_start", startDate: GAP });
    }
    expect(await planDayOn(db, GAP)).toMatchObject({
      kind: "day",
      planId: PLAN_2_ID,
      week: 1,
      weeksTotal: 6,
      focus: "Yoga",
    });
    expect(await planDayOn(db, "2027-02-21")).toMatchObject({ planId: PLAN_2_ID, week: 6 });
    expect(await planDayOn(db, "2027-02-22")).toEqual({
      kind: "finished",
      lastDate: "2027-02-21",
    });
    const index = await loadVersionIndex(db);
    expect(index.weekOf("2026-12-28")).toBeNull();
    expect(index.startedVersionFor("2026-12-28")?.planId).toBe(PLAN_1_ID);
    expect(index.startedVersionFor("2026-09-27")).toBeNull();
    expect(index.nextPlanAfter(PLAN_1_ID)).toEqual({ planId: PLAN_2_ID, startDate: GAP });
    expect(index.nextPlanAfter(PLAN_2_ID)).toBeNull();
  });

  it("back to back: plan 2 follows with no gap", async () => {
    await seedTwo(BACK_TO_BACK);
    expect(await planDayOn(db, "2026-12-20")).toMatchObject({ planId: PLAN_1_ID, week: 12 });
    expect(await planDayOn(db, BACK_TO_BACK)).toMatchObject({ planId: PLAN_2_ID, week: 1 });
  });

  it("overlap: plan 2 takes over on its start date", async () => {
    await seedTwo(OVERLAP);
    expect(await planDayOn(db, "2026-12-06")).toMatchObject({ planId: PLAN_1_ID, week: 10 });
    expect(await planDayOn(db, OVERLAP)).toMatchObject({ planId: PLAN_2_ID, week: 1 });
  });

  it("seeding plan 2 changes nothing for plan 1", async () => {
    const squat = await exId(sql, "squat");
    const [item] = await sql`
      select i.id from planned_items i join planned_item_options o on o.planned_item_id = i.id
      where o.exercise_id = ${squat} and i.week = 3 and i.weekday = 'fri'`;
    const [sug] = await sql`
      insert into suggestions (session_date, planned_item_id, exercise_id, sets, reps_min, reps_max,
        rir_min, rir_max, rir_mid, load_kg, system_load)
      values ('2026-10-16', ${item?.id}, ${squat}, 3, 6, 6, 2, 3, 2.5, 80, 80) returning id`;
    await log("squat", "2026-10-16", [{ reps: 4, load: 80, rir: 0 }], sug?.id as number);
    await log("squat", "2026-10-19", [{ reps: 8, load: 100, rir: 1 }]); // deload week
    await log("squat", "2026-12-14", [{ reps: 3, load: 90, rir: 1 }]); // test week
    await log("pull_up", "2026-10-12", [{ reps: 7, rir: 2, clean: true }]);
    await metric(PLAN_1_ID, 2, "pullups", 7);

    const snapshot = async () => {
      const env = await loadVersionIndex(db);
      const pullup = await loadPullupExercise(db);
      if (!pullup) throw new Error("no pull-up");
      const infos = await loadExerciseInfos(db, [squat, pullup.id]);
      const recs = await loadSessionRecs(db, env, infos, [squat, pullup.id], null);
      return {
        days: await planDaysBetween(db, "2026-09-28", "2026-12-20"),
        recs: [...recs.entries()],
        e1rm: currentE1rm(recs.get(squat) ?? [], infos[squat] as never),
        gate: await loadGateEvents(db, env, pullup, null),
        drift: await loadDriftSignals(db, env, "2026-10-19"),
      };
    };
    const before = await snapshot();
    const squatRecs = before.recs.find(([id]) => id === squat)?.[1] ?? [];
    expect(squatRecs.map((r) => [r.week, r.isDeload, r.isTest])).toEqual([
      [12, false, true],
      [4, true, false],
      [3, false, false],
    ]);
    expect(before.drift).toHaveLength(1);
    expect(before.gate.length).toBeGreaterThan(1);
    await seedTwo();
    expect(await snapshot()).toEqual(before);
  });
});

describe("weekly metrics per plan", () => {
  it("dates the same week to each plan's own Friday", async () => {
    await seedTwo();
    await metric(PLAN_1_ID, 2, "pullups", 9);
    await metric(PLAN_2_ID, 2, "pullups", 11);
    const env = await loadVersionIndex(db);
    const pullup = await loadPullupExercise(db);
    if (!pullup) throw new Error("no pull-up");
    expect(await loadGateEvents(db, env, pullup, null)).toEqual([
      { kind: "test_max", date: "2026-10-09", reps: 9 },
      { kind: "test_max", date: "2027-01-22", reps: 11 },
    ]);
  });

  it("recovery signals and the deload hint use the right plan", async () => {
    await seedTwo();
    await metric(PLAN_1_ID, 2, "recovery", 5);
    await metric(PLAN_2_ID, 2, "recovery", 1);
    const env = await loadVersionIndex(db);
    const low = async (date: string) =>
      (await loadReadinessSignals(db, env, date)).filter((s) => s.kind === "recovery_low");
    expect(await low("2026-10-09")).toEqual([]);
    expect((await low("2027-01-22")).map((s) => s.at.slice(0, 10))).toEqual(["2027-01-22"]);

    // Plan 1 ended on two low scores: plan 2 must not inherit them.
    await metric(PLAN_1_ID, 10, "recovery", 1);
    await metric(PLAN_1_ID, 11, "recovery", 1);
    const hint = async (date: string) =>
      (await loadSessionAdvice(db, date, new Date(`${date}T09:00:00Z`)))?.earlierDeloadHint;
    expect(await hint("2027-01-12")).toBeNull();
    await metric(PLAN_2_ID, 1, "recovery", 2);
    expect(await hint("2027-01-13")).toBe("recovery"); // plan 2's own two scores
    await sql`delete from readiness_logs`;
  });
});

describe("swaps with two plans", () => {
  async function swap(today: string) {
    const r = await resolveSwap(
      db,
      {
        exercise: { said: "face_pull", slug: "face_pull" },
        replacement: { said: "lateral_raise", slug: "lateral_raise" },
        scope: "rest",
      } as never,
      today,
    );
    if (!r.ok) return { reply: r.reply, referenceDate: null, out: null };
    const out = await db.transaction((tx) => executeSwap(tx, r.resolved, "x", today));
    return { reply: null, referenceDate: r.resolved.referenceDate, out };
  }
  const slugsOn = async (date: string) => {
    const d = await planDayOn(db, date);
    return d.kind === "day" ? d.items.flatMap((i) => i.options.map((o) => o.slug)) : [];
  };
  const undo = async (out: unknown) => {
    await sql`delete from write_ledger`;
    await sql`insert into write_ledger (source_key, action_index, result) values ('p:1', 0, ${JSON.stringify(out)}::jsonb)`;
    return db.transaction((tx) => undoPlanChange(tx, "p:1", 0));
  };

  it.each([
    { where: "the last weeks of plan 1", today: "2026-12-07", ref: "2026-12-11", planId: 1 },
    { where: "the gap", today: "2026-12-28", ref: "2027-01-15", planId: 2 },
    { where: "plan 2", today: "2027-01-12", ref: "2027-01-15", planId: 2 },
  ])("in $where versions only that plan, and Undo works", async ({ today, ref, planId }) => {
    await seedTwo();
    const res = await swap(today);
    expect(res.referenceDate).toBe(ref);
    expect(await versionsByPlan()).toEqual([
      [1, planId === 1 ? 2 : 1],
      [2, planId === 2 ? 2 : 1],
    ]);
    expect(await slugsOn(ref)).toContain("lateral_raise");
    expect(await slugsOn(ref)).not.toContain("face_pull");
    const otherDate = planId === 1 ? "2027-01-15" : "2026-12-11";
    expect(await slugsOn(otherDate)).toContain("face_pull");
    expect(await undo(res.out)).toEqual({ ok: true, dropped: [] });
    expect(await versionsByPlan()).toEqual([
      [1, 1],
      [2, 1],
    ]);
    expect(await slugsOn(ref)).toContain("face_pull");
  });

  it("overlap: only sessions before plan 2 takes over count as future ones", async () => {
    await seedTwo(OVERLAP);
    const r = await resolveSwap(
      db,
      {
        exercise: { said: "face_pull", slug: "face_pull" },
        replacement: { said: "lateral_raise", slug: "lateral_raise" },
        scope: "rest",
      } as never,
      "2026-12-01",
    );
    // Plan 1 also has face pulls on later Fridays, but plan 2 owns those dates.
    expect(r).toMatchObject({
      ok: true,
      resolved: { referenceDate: "2026-12-04", sessionsByWeekday: { fri: 1 } },
    });
  });
});

describe("progression input with two plans", () => {
  it("missed sessions of plan 1 are not occurrences of plan 2", async () => {
    await seedTwo(BACK_TO_BACK);
    const count = async (date: string) =>
      (await loadSessionInput(db, date))?.occurrences.flatMap((o) => o.occurrences).length;
    expect(await count("2026-11-23")).toBeGreaterThan(0);
    expect(await count(BACK_TO_BACK)).toBe(0);
    expect(await count(addDays(BACK_TO_BACK, 7))).toBeGreaterThan(0);
  });
});

describe("earlier deload with two plans", () => {
  const apply = (id: number, today: string) =>
    db.transaction((tx) => applyDeloadProposal(tx, id, today));

  it("changes the plan that owns the date", async () => {
    await seedTwo();
    const p = await ensureDeloadProposal(db, "2027-01-12", "sessions");
    expect(p?.preview.insertedWeek).toBe(2);
    expect(await apply(p?.id as number, "2027-01-12")).toMatchObject({ ok: true });
    expect(await versionsByPlan()).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it("is offered on plan 1 when the longer plan still ends before plan 2", async () => {
    await seedTwo();
    const p = await ensureDeloadProposal(db, "2026-10-27", "sessions");
    expect(p?.preview.newWeeks).toBe(13);
    expect(await apply(p?.id as number, "2026-10-27")).toMatchObject({ ok: true });
    expect(await versionsByPlan()).toEqual([
      [1, 2],
      [2, 1],
    ]);
  });

  it("is not offered, and not applied, when it would run into plan 2", async () => {
    const p = await ensureDeloadProposal(db, "2026-10-27", "sessions");
    expect(p).not.toBeNull();
    await seedTwo(BACK_TO_BACK);
    expect(await apply(p?.id as number, "2026-10-27")).toMatchObject({
      ok: false,
      reason: "closed",
    });
    await sql`delete from proposals`;
    expect(await ensureDeloadProposal(db, "2026-10-27", "sessions")).toBeNull();
    expect(await versionsByPlan()).toEqual([
      [1, 1],
      [2, 1],
    ]);
  });

  it("an old plan's proposal does not block, and only own recovery scores reset", async () => {
    await seedTwo();
    await ensureDeloadProposal(db, "2026-10-27", "sessions");
    await sql`update proposals set status = 'declined', decided_at = now()`;
    expect(await ensureDeloadProposal(db, "2027-01-12", "sessions")).not.toBeNull();
    await sql`update proposals set status = 'declined', decided_at = now()`;
    await metric(PLAN_1_ID, 6, "recovery", 5);
    expect(await ensureDeloadProposal(db, "2027-01-13", "sessions")).toBeNull();
    await metric(PLAN_2_ID, 1, "recovery", 5);
    expect(await ensureDeloadProposal(db, "2027-01-13", "sessions")).not.toBeNull();
  });
});

describe("reads with two plans", () => {
  it("/plan shows the owning plan and names the next one", async () => {
    await seedTwo();
    const first = await getPlanOverview(db, "2026-10-27");
    expect(first?.nextPlan).toEqual({ name: "Plan Two", startDate: GAP });
    expect(formatPlan(first as never)).toContain("Next plan: Plan Two, starts Mon 11 Jan");
    const gap = await getPlanOverview(db, "2026-12-28");
    expect(gap).toMatchObject({
      status: "before_start",
      startDate: GAP,
      nextPlan: null,
      nextTrainingDay: { date: GAP, weekday: "mon", focus: "Yoga" },
    });
    expect(await getPlanOverview(db, "2027-01-12")).toMatchObject({ status: "active", week: 1 });
  });

  it("the last weekend of a plan finds a plan that starts right after", async () => {
    await seedTwo(BACK_TO_BACK);
    expect((await getPlanOverview(db, "2026-12-19"))?.nextTrainingDay).toEqual({
      date: BACK_TO_BACK,
      weekday: "mon",
      focus: "Yoga",
    });
  });

  it("the last weekend of a plan finds the next plan after a gap", async () => {
    await seedTwo();
    for (const today of ["2026-12-19", "2026-12-20"]) {
      expect((await getPlanOverview(db, today))?.nextTrainingDay).toEqual({
        date: GAP,
        weekday: "mon",
        focus: "Yoga",
      });
    }
  });

  it("overlap: a deload week that plan 2 replaces is not announced", async () => {
    const deload = PLAN_1.plan.weeks.filter((w) => w.is_deload).at(-1);
    if (!deload) throw new Error("plan 1 has no deload week");
    const before = addDays(deload.start_date, -6);
    expect((await getPlanOverview(db, before))?.nextDeload?.week).toBe(deload.week);
    await seedTwo(deload.start_date);
    expect((await getPlanOverview(db, before))?.nextDeload).toBeNull();
  });

  it("/week, /today and /next use each plan's day titles and name the date in the gap", async () => {
    await seedTwo();
    const focus = async (date: string) => {
      const w = await getWeek(db, date);
      return w.kind === "week" ? w.days.map((d) => d.focus).slice(0, 2) : w;
    };
    expect(await focus("2026-10-05")).toEqual(["Pull + hinge", "HSPU + push + squat"]);
    expect(await focus(GAP)).toEqual(["Yoga", "HSPU + push + squat"]);
    expect(await focus("2026-12-28")).toEqual({ kind: "before_start", startDate: GAP });
    expect(await getSession(db, GAP)).toMatchObject({ kind: "session", week: 1, focus: "Yoga" });
    expect(formatNext(nextItem(await getSession(db, "2026-12-28")), null, [])).toBe(
      "The plan starts on Mon 11 Jan. Try /plan.",
    );
  });

  it("plan week N is a week of the started plan", async () => {
    await seedTwo();
    const facts = async (today: string) =>
      (
        await readExerciseHistory(db, new Date(`${today}T09:00:00Z`), {
          exercise: { said: "squat", slug: "squat" },
          plan_week: 5,
        })
      ).facts as { range_label: string };
    const label = async (today: string) => (await facts(today)).range_label;
    expect(await label("2026-10-27")).toBe("plan week 5 (26 Oct – 1 Nov)");
    expect(await label("2026-12-28")).toBe("plan week 5 (26 Oct – 1 Nov)");
    expect(await label("2027-01-25")).toBe("plan week 5 (8–14 Feb)");
  });

  it("the volume chart covers the started plan only", async () => {
    await seedTwo();
    await log("squat", "2026-09-28", [
      { reps: 5, load: 80 },
      { reps: 5, load: 80 },
    ]);
    await log("squat", GAP, [{ reps: 5, load: 80 }]);
    const index = await loadVersionIndex(db);
    const weeks = async (planId: number) =>
      (await loadVolumeRows(db, undefined, index, planId)).map((r) => [r.sets, r.week]).sort();
    expect(await weeks(PLAN_1_ID)).toEqual([
      [1, null],
      [2, 1],
    ]);
    const chart = async (today: string) => {
      const r = await buildChart(db, { kind: "volume" }, new Date(`${today}T09:00:00Z`));
      return r.ok ? r.facts : r.reason;
    };
    expect(await chart("2026-10-01")).toMatchObject({ currentWeek: 1, thisWeekSets: 2 });
    expect(await chart("2026-12-28")).toMatchObject({ currentWeek: 12, thisWeekSets: 0 });
    expect(await chart("2027-01-12")).toMatchObject({ currentWeek: 1, thisWeekSets: 1 });
  });
});

describe("morning job between plans", () => {
  async function morning(date: string): Promise<string[]> {
    const sent: string[] = [];
    await runDueJobs(
      {
        db,
        now: new Date(`${date}T06:00:00Z`),
        send: async (m) => {
          sent.push(m.text);
        },
        sendFile: async () => {},
      },
      [morningJob],
    );
    return sent;
  }

  it("says finished once, stays silent in the gap, then sends the session", async () => {
    await seedTwo();
    expect(await morning("2026-12-21")).toEqual([
      "The plan is finished. The next one starts on Mon 11 Jan.",
    ]);
    expect(await morning("2026-12-21")).toEqual([]);
    expect(await morning("2026-12-22")).toEqual([]);
    expect(await morning("2027-01-08")).toEqual([]);
    const first = await morning(GAP);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("Yoga");
  });
});

describe("seeding a second plan", () => {
  const counts = async () =>
    (
      await sql`select (select count(*)::int from plans) as plans,
        (select count(*)::int from planned_items) as items,
        (select count(*)::int from exercises) as exercises`
    )[0];

  const refused = async (plan: ResolvedPlan, why: RegExp) => {
    const before = await counts();
    // An extra exercise shows that the reference upserts are rolled back too.
    const [ex] = plan.plan.exercises;
    plan.plan.exercises.push({ ...(ex as NonNullable<typeof ex>), slug: "brand_new" });
    const error = await seedPlan(db, plan).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SeedConflictError);
    expect((error as Error).message).toMatch(why);
    expect(await counts()).toEqual(before);
  };

  it("refuses a start that is not a Monday, also for the first plan", async () => {
    await refused(planTwo("2027-01-12"), /not a Monday/);
    await truncateAll();
    await refused(planTwo("2027-01-12"), /not a Monday/);
  });

  it("refuses a start that is not after every other plan", async () => {
    await refused(planTwo("2026-09-28"), /starts on 2026-09-28/);
    await refused(planTwo("2026-09-21"), /starts on 2026-09-28/);
  });

  it("refuses when something is already logged on or after the start", async () => {
    await log("squat", GAP, [{ reps: 5, load: 80 }]);
    await refused(planTwo(), /a log dated 2027-01-11/);
    await sql`delete from log_groups`;
    const [item] = await sql`select id from planned_items limit 1`;
    await sql`insert into session_items (session_date, planned_item_id, status, source)
      values ('2027-01-20', ${item?.id}, 'skipped', 'bot')`;
    await refused(planTwo(), /a session item dated 2027-01-20/);
  });

  it("dry run writes nothing; both plans re-seed as unchanged", async () => {
    const before = await counts();
    expect((await seedPlan(db, planTwo(), { dryRun: true })).action).toBe("inserted");
    expect(await counts()).toEqual(before);
    await seedTwo();
    expect((await seedPlan(db, PLAN_1, { dayFocus: parseDayFocus(PLAN_FILE) })).action).toBe(
      "unchanged",
    );
    expect((await seedTwo()).action).toBe("unchanged");
    const rows = await db.select().from(schema.plans).orderBy(schema.plans.id);
    expect(rows.map((r) => r.dayFocus)).toEqual([null, { mon: "Yoga" }]);
  });

  it("reads day_focus from the plan file", () => {
    expect(parseDayFocus(PLAN_FILE)).toMatchObject({
      mon: "Pull + hinge",
      thu: "Calisthenics class",
    });
    expect(parseDayFocus("{}")).toBeUndefined();
  });
});

describe("backup and restore", () => {
  it("round-trips two plans and their metrics", async () => {
    await seedTwo();
    await metric(PLAN_1_ID, 3, "pullups", 8);
    await metric(PLAN_2_ID, 3, "pullups", 9);
    const now = new Date("2027-01-12T17:00:00Z");
    const backup = await buildBackup(db, now);
    const days = await planDaysBetween(db, "2026-12-14", "2027-01-17");
    await truncateAll();
    await sql`truncate table inbox, chat_lease`;
    await restoreBackup(db, parseBackupFile(new TextEncoder().encode(backup.json), "b.json"), {
      dryRun: false,
      now,
    });
    const rows =
      await sql`select plan_id, plan_week, value_num::int as v from weekly_metrics order by plan_id`;
    expect(rows.map((r) => [r.plan_id, r.plan_week, r.v])).toEqual([
      [1, 3, 8],
      [2, 3, 9],
    ]);
    expect(await planDaysBetween(db, "2026-12-14", "2027-01-17")).toEqual(days);
  });
});
