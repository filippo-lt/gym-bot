import type { Transformer } from "grammy";
import type { UserFromGetMe } from "grammy/types";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  createFakeModel,
  type ScriptedTurn,
  text,
  toolUse,
  turn,
} from "../../src/ai/fake-model.js";
import { createBot } from "../../src/bot/bot.js";
import type { Message } from "../../src/bot/log-format.js";
import { JOBS } from "../../src/jobs/index.js";
import { phaseReviewJob } from "../../src/jobs/phase-review.js";
import { type JobContext, runDueJobs } from "../../src/jobs/runner.js";
import type { Coach, CoachResponse } from "../../src/review/coach.js";
import { loadFacts } from "../../src/review/facts.js";
import { runReviews } from "../../src/review/run.js";
import { connect, exId, resetAndSeed } from "./logging-fixture.js";

const { sql, db } = connect();
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

/** Thu 22 Oct 2026 12:00 Rome, week 4 (the first of the Strength block). */
const NOW = new Date("2026-10-22T10:00:00Z");
const CHAT = 42;
const FROM = { id: CHAT, is_bot: false, first_name: "F" };
const CHAT_OBJ = { id: CHAT, type: "private" as const, first_name: "F" };
const botInfo = { id: 1, is_bot: true, first_name: "GymBot", username: "gymbot" } as UserFromGetMe;
const MARK = "SECRETMARK";

let clock = NOW;

async function group(slug: string, date: string, load: number | null, reps = 5, sets = 3) {
  const [g] = await sql`
    insert into log_groups (session_date, performed_at, exercise_id, source, note)
    values (${date}, ${`${date}T08:00:00Z`}, ${await exId(sql, slug)}, 'text', ${MARK})
    returning id`;
  for (let i = 1; i <= sets; i += 1) {
    await sql`insert into log_entries (group_id, set_index, reps, load_kg, rir, note)
      values (${g?.id as number}, ${i}, ${reps}, ${load}, 2, ${MARK})`;
  }
}

beforeEach(async () => {
  clock = NOW;
  await resetAndSeed(db, sql);
  await sql`truncate table job_runs, inbox restart identity`;
  const [v] = await sql`select id from plan_versions limit 1`;
  for (let w = 4; w <= 8; w += 1) {
    await sql`insert into plan_weeks (plan_version_id, week, phase, is_deload, is_test, start_date)
      values (${v?.id as number}, ${w}, 'Strength', false, false, (date '2026-09-28' + ${7 * (w - 1)}::int))`;
  }
  await group("squat", "2026-09-28", 80);
  await group("squat", "2026-10-05", 82.5);
  await group("squat", "2026-10-19", 85);
  await group("ring_row", "2026-10-20", null, 8);
});

const answer = {
  summary: "Squat moved up.",
  improved: ["Squat"],
  stuck: ["Ring row"],
  fatigue: "Fine.",
  changes: [{ what: "Add a pause", why: "squat is strong" }],
};

const response = (over: Partial<CoachResponse> = {}): CoachResponse => ({
  text: JSON.stringify(answer),
  stop_reason: "end_turn",
  usage: { input_tokens: 5000, output_tokens: 1000 },
  ...over,
});

function fakeCoach(reply: () => CoachResponse | Promise<CoachResponse> = () => response()) {
  const requests: string[] = [];
  const coach = (): Coach => ({
    monthlyCapUsd: 10,
    model: {
      name: "claude-opus-5-6",
      async create({ content }) {
        requests.push(content);
        return reply();
      },
    },
  });
  return { coach, requests };
}

const sent: Message[] = [];
beforeEach(() => {
  sent.length = 0;
});
const send = async (m: Message) => {
  sent.push(m);
};
const run = (coach: () => Coach, sender = send, left = 85_000) =>
  runReviews(db, sender, clock.getTime() + left, { now: () => clock, coach });

function setup(script: ScriptedTurn[] = []) {
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  let mid = 1000;
  const transformer: Transformer = async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    if (method === "sendMessage") {
      return {
        ok: true,
        result: { message_id: ++mid, date: 0, chat: CHAT_OBJ, text: "x" },
      } as never;
    }
    return { ok: true, result: true } as never;
  };
  const model = createFakeModel(script);
  const bot = createBot({
    db,
    now: () => clock,
    token: "123:abc",
    botInfo,
    transformer,
    ai: { model, dailyTokenCap: 1_000_000, monthlyTokenCap: 10_000_000 },
  });
  let uid = 1000;
  const say = (body: string) => {
    const updateId = ++uid;
    return bot.handleUpdate({
      update_id: updateId,
      message: {
        message_id: updateId,
        date: 0,
        chat: CHAT_OBJ,
        from: FROM,
        text: body,
        entities: body.startsWith("/")
          ? [{ type: "bot_command", offset: 0, length: body.split(" ")[0]?.length ?? 0 }]
          : undefined,
      },
    });
  };
  const tap = (data: string, messageId = 1001, updateId = ++uid) =>
    bot.handleUpdate({
      update_id: updateId,
      callback_query: {
        id: `cb${updateId}`,
        chat_instance: "x",
        from: FROM,
        message: { message_id: messageId, date: 0, chat: CHAT_OBJ },
        data,
      },
    });
  const of = (method: string) => calls.filter((c) => c.method === method);
  const last = (method: string) => String(of(method).at(-1)?.payload.text);
  const buttons = (method: string): { text: string; data: string }[] =>
    (
      (
        of(method).at(-1)?.payload.reply_markup as {
          inline_keyboard?: { text: string; callback_data: string }[][];
        }
      )?.inline_keyboard ?? []
    )
      .flat()
      .map((b) => ({ text: b.text, data: b.callback_data }));
  return { model, say, tap, of, last, buttons };
}

const rows = () => sql`select * from reviews order by id`;
const PHASE = "rv:20261019:20261022";
const PLAN = "rv:20260928:20261022";

/** /review, then the tap on "Whole plan". */
async function asked(t = setup()) {
  await t.say("/review");
  await t.tap(PLAN, 1001, 5000);
  return t;
}

describe("asking", () => {
  it("/review → buttons → tap → row → job → one message; no paid call before the tap", async () => {
    const t = setup();
    await t.say("/review");
    expect(t.buttons("sendMessage")).toEqual([
      { text: "This phase", data: PHASE },
      { text: "Last 4 weeks", data: "rv:20260928:20261022" },
    ]);
    expect(await rows()).toHaveLength(0);

    // An unanswered confirm card stays as it is.
    await sql`insert into pending_actions (chat_id, kind, actions, expires_at)
      values (${CHAT}, 'confirm', '[]', ${new Date(NOW.getTime() + 3_600_000).toISOString()})`;
    await t.tap(PLAN, 1001, 5000);
    expect(t.last("editMessageText")).toBe(
      "Working on your review of the last 4 weeks. You can keep logging.",
    );
    expect(await rows()).toMatchObject([
      { trigger: "asked", status: "queued", message_id: 1001, to_date: "2026-10-22" },
    ]);

    const coach = fakeCoach();
    await run(coach.coach);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain("<b>Training review: the last 4 weeks</b>");
    expect(sent[0]?.text).toContain("Squat moved up.");
    expect(sent[0]?.text).toContain("Tell me your goal");
    const [row] = await rows();
    expect(row).toMatchObject({
      status: "sent",
      model: "claude-opus-5-6",
      input_tokens: 5000,
      output_tokens: 1000,
      cost_usd: "0.0400",
    });
    await run(coach.coach);
    expect(coach.requests).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect((await sql`select status from pending_actions`)[0]?.status).toBe("open");
    expect(await sql`select 1 from usage_logs`).toHaveLength(0);
  });

  it("a retried tap adds nothing; a second tap says it is on its way", async () => {
    const t = await asked();
    await t.tap(PLAN, 1001, 5000);
    expect(await rows()).toHaveLength(1);
    expect(t.last("editMessageText")).toContain("Working on your review");

    const edits = t.of("editMessageText").length;
    await t.tap(PHASE, 1001);
    expect(t.of("editMessageText")).toHaveLength(edits);
    expect(t.last("answerCallbackQuery")).toBe("A review is already on its way.");
    await t.tap(PHASE, 77);
    expect(t.last("editMessageText")).toBe("A review is already on its way.");
    expect(await rows()).toHaveLength(1);

    // A retry after the review went out changes neither the message nor the table.
    await run(fakeCoach().coach);
    const after = t.of("editMessageText").length;
    await t.tap(PLAN, 1001, 5000);
    expect(t.of("editMessageText")).toHaveLength(after);
    expect(await rows()).toHaveLength(1);
  });

  it("nothing logged in the period, or old buttons: no row", async () => {
    const t = setup();
    await t.tap("rv:20260101:20260102");
    expect(t.last("editMessageText")).toContain("Those buttons are out of date.");
    await sql`delete from log_groups where session_date >= '2026-10-19'`;
    await t.tap(PHASE);
    expect(t.last("editMessageText")).toBe(
      "Nothing logged in that period (the Strength phase (weeks 4–8)).",
    );
    expect(await rows()).toHaveLength(0);
  });
});

describe("the job", () => {
  it("a timeout is told once and counts as the reserve", async () => {
    await asked();
    const coach = fakeCoach(() => {
      throw new DOMException("x", "TimeoutError");
    });
    await run(coach.coach);
    await run(coach.coach);
    expect(sent.map((m) => m.text)).toEqual([
      "I couldn't finish your review of the last 4 weeks. Claude took too long to answer. Please try again. Commands still work.\n/review to try again.",
    ]);
    expect(await rows()).toMatchObject([{ status: "failed", cost_usd: "0.3200" }]);
  });

  it("an API error is not billed", async () => {
    await asked();
    await run(
      fakeCoach(() => {
        throw Object.assign(new Error("x"), { status: 529 });
      }).coach,
    );
    expect(await rows()).toMatchObject([{ status: "failed", cost_usd: "0.0000" }]);
  });

  it.each(["refusal", "max_tokens", "schema_enforcement_failed"])(
    "stop reason %s is a failure with its usage stored",
    async (stop_reason) => {
      await asked();
      await run(fakeCoach(() => response({ stop_reason })).coach);
      expect(sent[0]?.text).toContain("The coach's answer was not complete.");
      expect(await rows()).toMatchObject([
        { status: "failed", error: stop_reason, output_tokens: 1000, cost_usd: "0.0400" },
      ]);
    },
  );

  it("refuses when the reserve would pass the month's cap", async () => {
    await sql`insert into reviews (trigger, plan_id, from_date, to_date, label, status, called_at, cost_usd)
      values ('asked', (select id from plans), '2026-09-28', '2026-10-01', 'old', 'sent', '2026-10-01T10:00:00Z', 9.7),
             ('asked', (select id from plans), '2026-09-28', '2026-10-01', 'older', 'sent', '2026-09-30T10:00:00Z', 9)`;
    await asked();
    const coach = fakeCoach();
    await run(coach.coach);
    expect(coach.requests).toHaveLength(0);
    expect(sent[0]?.text).toContain("The coach budget for this month ($10.00) is used up");
    expect(sent[0]?.text).toContain("It resets on 1 Nov.");
    const t = setup();
    await t.say("/usage");
    expect(t.last("sendMessage")).toContain("Coach this month: $9.70");
  });

  it("a send that fails is sent later without a second call", async () => {
    await asked();
    const coach = fakeCoach();
    await run(coach.coach, async () => {
      throw new Error("telegram down");
    });
    expect(await rows()).toMatchObject([{ status: "ready", attempts: 1 }]);
    await run(coach.coach);
    expect(sent).toHaveLength(1);
    expect(coach.requests).toHaveLength(1);
    expect(await rows()).toMatchObject([{ status: "sent" }]);
  });

  it("a crash before the send: held for two minutes, then sent", async () => {
    await asked();
    const coach = fakeCoach();
    await run(coach.coach);
    await sql`update reviews set status = 'ready'`;
    sent.length = 0;
    await run(coach.coach);
    expect(sent).toHaveLength(0);
    clock = new Date(NOW.getTime() + 3 * 60_000);
    await run(coach.coach);
    expect(sent).toHaveLength(1);
    expect(coach.requests).toHaveLength(1);
  });

  it("a running row older than five minutes is failed, not paid again", async () => {
    await asked();
    await sql`update reviews set status = 'running', claimed_at = ${new Date(NOW.getTime() - 6 * 60_000).toISOString()}`;
    const coach = fakeCoach();
    await run(coach.coach);
    await run(coach.coach);
    expect(coach.requests).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain("It took too long.");
    expect(await rows()).toMatchObject([{ status: "failed", error: "stale" }]);
  });

  it("two runs at once call once, also with a second row queued", async () => {
    await asked();
    await sql`insert into reviews (trigger, plan_id, from_date, to_date, label)
      values ('phase_end', (select id from plans), '2026-09-28', '2026-10-18', 'the Base phase')`;
    const coach = fakeCoach(async () => {
      await new Promise((r) => setTimeout(r, 300));
      return response();
    });
    await Promise.all([run(coach.coach), run(coach.coach)]);
    expect(coach.requests).toHaveLength(1);
    expect((await rows()).map((r) => r.status)).toEqual(["sent", "queued"]);
  });

  it("waits for an invocation with enough time", async () => {
    await asked();
    const coach = fakeCoach();
    await run(coach.coach, send, 74_000);
    expect(coach.requests).toHaveLength(0);
    expect(await rows()).toMatchObject([{ status: "queued" }]);
  });

  it("a missing key is a failure in plain words; errors never escape", async () => {
    await asked();
    await run(() => {
      throw new Error("no key");
    });
    expect(sent[0]?.text).toContain("The coach isn't configured yet.");
    await expect(runReviews({} as typeof db, send, Date.now() + 85_000)).resolves.toBeUndefined();
  });
});

describe("facts", () => {
  it("has the computed numbers and no free text", async () => {
    await sql`insert into class_logs (date, raw_text, photo_file_id, parsed, heavy_groups, source)
      values ('2026-10-15', ${MARK}, ${MARK}, ${`{"moves":"${MARK}"}`}::jsonb, '{legs}', 'bot')`;
    await sql`insert into session_items (session_date, planned_item_id, status, note, source)
      values ('2026-10-05', (select id from planned_items where week = 2 and weekday = 'mon' and plan_name = 'Lateral raise'), 'skipped', ${MARK}, 'bot')`;
    await sql`insert into readiness_logs (date, at, kind, source, level) values
      ('2026-10-05', '2026-10-05T08:00:00Z', 'button_ok', 'derived', 'YELLOW'),
      ('2026-10-06', '2026-10-06T08:00:00Z', 'button_ok', 'derived', 'GREEN')`;
    await sql`insert into bodyweight_logs (date, kg, source) values ('2026-09-29', 70, 'bot'), ('2026-10-20', 71, 'bot')`;
    await sql`insert into memory_items (kind, content, confirmed) values
      ('goal', '10 clean pull-ups', true), ('limitation', 'left wrist', true)`;
    const facts = await loadFacts(db, {
      from: "2026-09-28",
      to: "2026-10-22",
      label: "the whole plan",
      today: "2026-10-22",
    });
    expect(JSON.stringify(facts)).not.toContain(MARK);
    expect(facts.period).toMatchObject({
      plan_weeks: [1, 2, 3, 4],
      phases: ["Base", "Strength"],
      deload_weeks: [3],
    });
    expect(facts.weeks).toHaveLength(4);
    expect(facts.weeks[1]).toMatchObject({
      days_trained: 1,
      planned_items_skipped: 1,
      sets_per_muscle_group: { x: 3 },
    });
    expect(facts.weeks[0]?.planned_training_days).toBeGreaterThan(0);
    // Ring row is bodyweight reps with one session; squat has three.
    expect(facts.exercises.map((e) => [e.name, e.sessions.length, e.trend])).toEqual([
      ["squat", 3, "improving"],
      ["ring_row", 1, "not enough data"],
    ]);
    expect(facts.exercises[0]?.sessions[0]).toContain("Mon 28 Sep · W1 — 3 × 5 · 80 kg");
    expect(facts.readiness_days).toMatchObject({
      green: 1,
      yellow: 1,
      red: 0,
      yellow_and_red: ["Mon 5 Oct YELLOW"],
    });
    expect(facts.thursday_class).toMatchObject({
      // Today's Thursday is not over yet.
      thursdays: 3,
      reported: 1,
      times_heavy: { legs: 1, pull: 0 },
    });
    expect(facts.bodyweight).toEqual({
      first: "70 kg on Tue 29 Sep",
      latest: "71 kg on Tue 20 Oct",
    });
    expect(facts.saved_by_user).toMatchObject({
      goals: ["10 clean pull-ups"],
      limitations: ["left wrist"],
    });
    expect(facts.pullup_gate).toBe("closed");
    expect(facts.previous_review).toBeNull();
  });

  it("today is not a missed session, and a running week says so", async () => {
    const week3 = async (today: string) =>
      (await loadFacts(db, { from: "2026-09-28", to: today, label: "x", today })).weeks[2];
    expect(await week3("2026-10-12")).toMatchObject({
      in_progress: true,
      planned_training_days: 0,
      days_trained: 0,
    });
    expect(await week3("2026-10-13")).toMatchObject({ planned_training_days: 1, days_trained: 0 });
    expect(await week3("2026-10-18")).toMatchObject({ in_progress: false });
  });

  it("names the next block and the previous review", async () => {
    await asked();
    await run(fakeCoach().coach);
    const facts = await loadFacts(db, {
      from: "2026-09-28",
      to: "2026-10-18",
      label: "the Base phase",
      today: "2026-10-22",
    });
    expect(facts.next_block).toMatchObject({ from: "Mon 19 Oct", phases: ["Strength"] });
    expect(facts.previous_review).toMatchObject({
      period: "the last 4 weeks",
      changes: answer.changes,
    });
  });
});

describe("phase_review job", () => {
  const ctx = (iso: string): JobContext => ({
    db,
    now: new Date(iso),
    send,
    sendFile: async () => {},
  });
  const tick = (iso: string) => runDueJobs(ctx(iso), [phaseReviewJob]);

  it("runs on Sunday 10:00-18:00 Rome and queues the block that ends, once", async () => {
    expect(JOBS).toContain(phaseReviewJob);
    expect(await tick("2026-10-18T07:45:00Z")).toEqual([]);
    expect(await tick("2026-10-18T16:00:00Z")).toEqual([]);
    expect(await tick("2026-10-17T10:00:00Z")).toEqual([]);
    expect((await tick("2026-10-18T08:00:00Z"))[0]?.outcome).toBe("sent");
    expect(await rows()).toMatchObject([
      {
        trigger: "phase_end",
        status: "queued",
        from_date: "2026-09-28",
        to_date: "2026-10-18",
        label: "the Base phase (weeks 1–3)",
      },
    ]);
    await sql`truncate table job_runs`;
    expect((await tick("2026-10-18T09:00:00Z"))[0]?.outcome).toBe("skipped");
    expect(await rows()).toHaveLength(1);
    expect(sent).toHaveLength(0);

    // An asked review of the same period is possible too.
    clock = new Date("2026-10-18T09:00:00Z");
    const t = setup();
    await t.tap("rv:20260928:20261018");
    expect(await rows()).toHaveLength(2);
  });

  it("skips a Sunday inside a block, and a block with nothing logged", async () => {
    expect((await tick("2026-10-11T08:00:00Z"))[0]?.outcome).toBe("skipped");
    await sql`delete from log_groups`;
    expect((await tick("2026-10-18T08:00:00Z"))[0]?.outcome).toBe("skipped");
    expect(await rows()).toHaveLength(0);
  });
});

describe("chat", () => {
  it("offer_review sends the buttons and no model text", async () => {
    const t = setup([turn(toolUse("offer_review", {})), turn(text("here you go"))]);
    await t.say("how is my training going?");
    expect(t.of("sendMessage")).toHaveLength(1);
    expect(t.last("sendMessage")).toBe("Which period should I review?");
    expect(t.buttons("sendMessage")[0]).toEqual({ text: "This phase", data: PHASE });
    expect(await rows()).toHaveLength(0);
  });

  it("a goal is saved with a card, listed, and sent with the next message", async () => {
    const t = setup([
      turn(toolUse("save_memory", { kind: "goal", content: "10 clean pull-ups" })),
      turn(text("")),
      turn(text("ok")),
    ]);
    await t.say("my goal is 10 clean pull-ups");
    expect(t.last("sendMessage")).toContain("Remember (goal): 10 clean pull-ups");
    await t.tap(t.buttons("sendMessage")[0]?.data as string);
    await t.say("/memory");
    expect(t.last("sendMessage")).toContain("• Goal: 10 clean pull-ups");
    await t.say("hi");
    expect(JSON.stringify(t.model.requests.at(-1)?.system)).toContain("- goal: 10 clean pull-ups");
  });
});
