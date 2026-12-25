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
import { COACH_SORRY, PAIN_LINE } from "../../src/coach/answer.js";
import { readCoachFacts } from "../../src/coach/context.js";
import { reviews } from "../../src/db/schema/review.js";
import { connect, exId, resetAndSeed } from "./logging-fixture.js";

const { sql, db } = connect();
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

/** Thu 8 Oct 2026 12:00 Rome, week 2. */
const NOW = new Date("2026-10-08T10:00:00Z");
const MARK = "SECRETMARK";

async function group(slug: string, date: string, load: number) {
  const [g] = await sql`
    insert into log_groups (session_date, performed_at, exercise_id, source, note)
    values (${date}, ${`${date}T08:00:00Z`}, ${await exId(sql, slug)}, 'text', ${MARK})
    returning id`;
  for (let i = 1; i <= 3; i += 1) {
    await sql`insert into log_entries (group_id, set_index, reps, load_kg, rir, note)
      values (${g?.id as number}, ${i}, 5, ${load}, 2, ${MARK})`;
  }
}

beforeEach(async () => {
  await resetAndSeed(db, sql);
  await sql`truncate table reviews restart identity`;
  await group("squat", "2026-09-01", 70);
  await group("squat", "2026-09-28", 80);
  await group("squat", "2026-10-05", 82.5);
  await sql`insert into memory_items (kind, content) values
    ('limitation', 'left knee sore'), ('limitation', 'right wrist')`;
  await sql`insert into class_logs (date, raw_text, heavy_groups, source)
    values ('2026-10-01', ${MARK}, ${["legs"]}, 'bot')`;
  await sql`insert into readiness_logs (date, at, kind, source, level)
    values ('2026-10-05', '2026-10-05T08:00:00Z', 'button_ok', 'derived', 'YELLOW')`;
});

const factsOf = async (input: Parameters<typeof readCoachFacts>[2]) =>
  (await readCoachFacts(db, NOW, input)).facts as Record<string, never>;

describe("readCoachFacts", () => {
  it("gives the exercise, the recent and the next days, without free text", async () => {
    const r = await readCoachFacts(db, NOW, { exercise: { said: "squat" }, pain: false });
    expect(r.facts).toMatchObject({
      found: true,
      exercise: {
        name: "squat",
        limitations: ["left knee sore"],
        last_sessions: [expect.stringContaining("82.5"), expect.stringContaining("80")],
      },
      last_14_days: {
        logged: [
          { date: "Mon 28 Sep", exercises: [{ name: "squat", sets: 3 }] },
          { date: "Thu 1 Oct", exercises: [], thursday_class_heavy: ["legs"] },
          { date: "Mon 5 Oct", exercises: [{ name: "squat", sets: 3 }] },
        ],
        yellow_and_red_days: ["Mon 5 Oct YELLOW"],
      },
      last_review: null,
    });
    const facts = r.facts as {
      last_14_days: { planned_days_not_logged: string[] };
      next_7_days: unknown[];
      hard_sets_last_28_days: Record<string, number>;
    };
    expect(facts.last_14_days.planned_days_not_logged).toContain("Tue 29 Sep");
    expect(facts.last_14_days.planned_days_not_logged).not.toContain("Mon 5 Oct");
    expect(facts.next_7_days.length).toBeGreaterThan(0);
    // Two squat sessions in the last 28 days; the one of 1 September is older.
    expect(Object.values(facts.hard_sets_last_28_days)).toEqual([6]);
    expect(r.fallback).toContain("Common mistake:");
    expect(JSON.stringify(r.facts)).not.toContain(MARK);
  });

  it("works with no exercise and for a move that is only a picture", async () => {
    const none = await readCoachFacts(db, NOW, { pain: false });
    expect(none.facts).not.toHaveProperty("exercise");
    expect(none.fallback).toBeNull();
    const pike = await factsOf({ exercise: { said: "pike push-up" }, pain: false });
    expect(pike.exercise).toMatchObject({ name: "Pike push-up", last_sessions: [] });
  });

  it("says when the exercise is unknown", async () => {
    const facts = await factsOf({ exercise: { said: "zzzzzz" }, pain: false });
    expect(facts).toMatchObject({ found: false, reason: "unknown" });
  });

  it("quotes a sent review for 30 days only", async () => {
    const result = {
      review: {
        summary: "s",
        improved: [],
        stuck: ["Ring row"],
        fatigue: "f",
        changes: [{ what: "w", why: "y" }],
      },
      text: "t",
    };
    const [plan] = await sql`select id from plans`;
    await db.insert(reviews).values({
      trigger: "asked",
      planId: plan?.id as number,
      fromDate: "2026-09-01",
      toDate: "2026-09-07",
      label: "x",
      status: "sent",
      result,
      finishedAt: new Date("2026-09-20T10:00:00Z"),
    });
    expect((await factsOf({ pain: false })).last_review).toMatchObject({ stuck: ["Ring row"] });
    await sql`update reviews set finished_at = '2026-09-01T10:00:00Z'`;
    expect((await factsOf({ pain: false })).last_review).toBeNull();
  });
});

const botInfo = { id: 1, is_bot: true, first_name: "GymBot", username: "gymbot" } as UserFromGetMe;

async function ask(body: string, script: ScriptedTurn[]) {
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  const transformer: Transformer = async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: true } as never;
  };
  const bot = createBot({
    db,
    now: () => NOW,
    token: "123:abc",
    botInfo,
    transformer,
    ai: { model: createFakeModel(script), dailyTokenCap: 1e6, monthlyTokenCap: 1e7 },
  });
  await bot.handleUpdate({
    update_id: 7000,
    message: {
      message_id: 1,
      date: 0,
      chat: { id: 42, type: "private", first_name: "F" },
      from: { id: 42, is_bot: false, first_name: "F" },
      text: body,
    },
  });
  return { methods: calls.map((c) => c.method), reply: String(calls[0]?.payload.text) };
}

const facts = (said: string | null, pain = false) =>
  turn(toolUse("get_coach_facts", { ...(said ? { exercise: { said } } : {}), pain }));
const says = (value: string) => turn(text(value));

const counts = () => sql`select
  (select count(*) from log_groups) as groups,
  (select count(*) from memory_items) as memory,
  (select count(*) from pending_actions) as pending,
  (select count(*) from write_ledger) as ledger`;

describe("a coach question in chat", () => {
  it("sends the model's answer and writes nothing", async () => {
    const before = await counts();
    const t = await ask("should my knees pass my toes?", [
      facts("squat"),
      says("Yes, that is fine. Lower for 3 seconds."),
    ]);
    expect(t.methods).toEqual(["sendMessage"]);
    expect(t.reply).toBe("Yes, that is fine. Lower for 3 seconds.");
    expect(await counts()).toEqual(before);
  });

  it.each([
    ["a load from the facts", "Stay at 82.5 kg."],
    ["an unknown number", "Do 17 reps."],
    ["an empty answer", ""],
  ])("falls back on %s", async (_name, reply) => {
    const t = await ask("why?", [facts("squat"), says(reply)]);
    expect(t.reply).toContain("Common mistake:");
    expect(t.reply).not.toContain("kg");
  });

  it("adds the pain line once, from the tool or from the words", async () => {
    const tool = await ask("why does my knee complain?", [
      facts("squat", true),
      says("Keep it easy."),
    ]);
    expect(tool.reply.split(PAIN_LINE)).toHaveLength(2);
    const words = await ask("my knee hurts, why?", [facts("squat"), says("Use 60 kg.")]);
    expect(words.reply).toContain("Common mistake:");
    expect(words.reply.split(PAIN_LINE)).toHaveLength(2);
  });

  it("says sorry without an exercise or with an unknown one", async () => {
    expect((await ask("why am I tired?", [facts(null), says("")])).reply).toBe(COACH_SORRY);
    const unknown = await ask("why zzzzzz?", [facts("zzzzzz"), says("Do 17.")]);
    expect(unknown.reply).toBe(COACH_SORRY);
  });

  it("answers in place of the plan text when another tool was read too", async () => {
    const t = await ask("what is today, and why squats?", [
      turn(toolUse("get_session", {}), toolUse("get_coach_facts", { pain: false })),
      says("Squat 80 kg today."),
    ]);
    expect(t.reply).toBe(COACH_SORRY);
  });

  it("keeps the pain line next to a staged card", async () => {
    const t = await ask("my knee hurts, skip squats? and remember it", [
      turn(toolUse("get_coach_facts", { pain: true })),
      turn(toolUse("save_memory", { kind: "limitation", content: "knee sore on squats" })),
      says(""),
    ]);
    expect(t.reply).toBe(PAIN_LINE);
    expect(t.methods.filter((m) => m === "sendMessage")).toHaveLength(2);
    expect((await counts())[0]?.pending).toBe("1");
  });
});
