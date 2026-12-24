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
import { createLoggingBackend } from "../../src/logging/resolve.js";
import { SHOW_FAILED } from "../../src/queries/show-tool.js";
import { connect, MON, resetAndSeed } from "./logging-fixture.js";

const { sql, db } = connect();
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

beforeEach(async () => {
  await resetAndSeed(db, sql);
  await sql`insert into memory_items (kind, content) values
    ('limitation', 'left knee <sore>'), ('preference', 'knee sleeves')`;
});

const botInfo = {
  id: 1,
  is_bot: true,
  first_name: "GymBot",
  username: "gymbot",
} as unknown as UserFromGetMe;

function setup(script: ScriptedTurn[], failPhoto = false) {
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  const transformer: Transformer = async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    if (failPhoto && method === "sendPhoto") throw new Error("photo refused");
    return { ok: true, result: true } as never;
  };
  const model = createFakeModel(script);
  const bot = createBot({
    db,
    now: () => MON,
    token: "123:abc",
    botInfo,
    transformer,
    ai: { model, dailyTokenCap: 1_000_000, monthlyTokenCap: 10_000_000 },
  });
  const say = (body: string) =>
    bot.handleUpdate({
      update_id: 6000,
      message: {
        entities: body.startsWith("/")
          ? [{ type: "bot_command", offset: 0, length: body.split(" ")[0]?.length ?? 0 }]
          : undefined,
        message_id: 1,
        date: 0,
        chat: { id: 42, type: "private", first_name: "F" },
        from: { id: 42, is_bot: false, first_name: "F" },
        text: body,
      },
    });
  const tap = (data: string) =>
    bot.handleUpdate({
      update_id: 6001,
      callback_query: {
        id: "cb",
        chat_instance: "x",
        from: { id: 42, is_bot: false, first_name: "F" },
        data,
        message: { message_id: 5, date: 0, chat: { id: 42, type: "private", first_name: "F" } },
      },
    });
  return { calls, say, tap, model, methods: () => calls.map((c) => c.method) };
}

const show = (said: string) => turn(toolUse("show_exercise", { exercise: { said } }));

describe("backend.showExercise", () => {
  it("finds the exercise and quotes the limitation that matters", async () => {
    const backend = createLoggingBackend(db, MON);
    const r = await backend.showExercise({ exercise: { said: "squat" } });
    expect(r.facts).toMatchObject({
      found: true,
      picture: "will be sent after your reply",
      name: "squat",
      limitations: ["left knee <sore>"],
    });
    const picture = backend.takeChart();
    expect(picture?.filename).toBe("exercise.png");
    expect(picture?.caption).toContain('⚠️ You told me: "left knee &lt;sore&gt;"');
    expect(picture?.caption).not.toContain("sleeves");
    const second = await backend.showExercise({ exercise: { said: "face pull" } });
    expect(second.isError).toBe(true);
  });

  it("draws nothing for an unknown exercise", async () => {
    const backend = createLoggingBackend(db, MON);
    const r = await backend.showExercise({ exercise: { said: "zzzzzz" } });
    expect(r.facts).toMatchObject({ found: false });
    expect(backend.takeChart()).toBeNull();
  });
});

describe("/show with the real queries", () => {
  it("offers today's exercises and a tap sends the picture", async () => {
    const t = setup([]);
    await t.say("/show");
    const markup = t.calls[0]?.payload.reply_markup as
      | { inline_keyboard: { callback_data: string }[][] }
      | undefined;
    const data = markup?.inline_keyboard[0]?.[0]?.callback_data ?? "";
    expect(data).toMatch(/^sh:\d+$/);
    await t.tap(data);
    expect(t.methods()).toEqual(["sendMessage", "answerCallbackQuery", "sendPhoto"]);
  });
});

describe("show_exercise in chat", () => {
  it("no text from the model: the photo and its caption are the whole answer", async () => {
    const t = setup([show("face pull"), turn(text(""))]);
    await t.say("show me how to do a face pull");
    expect(t.methods()).toEqual(["sendPhoto"]);
    expect(String(t.calls[0]?.payload.caption)).toContain("<b>Face pull</b>");
  });

  it("a failed upload says so, without the chart text", async () => {
    const t = setup([show("face pull"), turn(text(""))], true);
    await t.say("show me a face pull");
    expect(t.methods()).toEqual(["sendPhoto", "sendMessage"]);
    expect(t.calls[1]?.payload.text).toBe(SHOW_FAILED);
  });
});
