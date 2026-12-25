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
import { connect, exId, MON, resetAndSeed, TUE } from "./logging-fixture.js";

const { sql, db } = connect();
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const botInfo: UserFromGetMe = {
  id: 1,
  is_bot: true,
  first_name: "GymBot",
  username: "gymbot",
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};
const CHAT = 42;
const FROM = { id: CHAT, is_bot: false, first_name: "F" };
const CHAT_OBJ = { id: CHAT, type: "private" as const, first_name: "F" };
const DATE = "2026-09-28";

type Call = { method: string; payload: Record<string, unknown> };

let clock = MON;
beforeEach(async () => {
  clock = MON;
  await resetAndSeed(db, sql);
  await sql`insert into bodyweight_logs (date, kg, source) values (${DATE}, 70, 'bot')`;
  // Substitutes that are in no session: the fixture's muscle group is "x" everywhere.
  await sql`insert into exercises (slug, name, aliases, muscle_group, type, load_basis, equipment_id, is_main_lift)
    values ('inverted_row', 'Inverted row', '{}', 'x', 'bodyweight_reps', null, null, false),
           ('band_row', 'Band row <easy>', '{}', 'x', 'bodyweight_reps', null, null, false),
           ('towel_row', 'Towel row', '{}', 'x', 'bodyweight_reps', null, null, false)`;
});

function setup(script: ScriptedTurn[] = []) {
  const calls: Call[] = [];
  let mid = 1000;
  const transformer: Transformer = async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    if (method === "sendMessage") {
      return {
        ok: true,
        result: {
          message_id: ++mid,
          date: 0,
          chat: CHAT_OBJ,
          text: (payload as { text: string }).text,
        },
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

const tool = (name: string, input: unknown) => turn(toolUse(name, input));
const ok = turn(text("some words"));

const busy = (slug: string, options: string[] = ["inverted_row"]) =>
  tool("get_alternatives", { exercise: { said: slug, slug }, busy: true, options });
const log = (slug: string, count: number) =>
  tool("log_sets", {
    exercise: { slug, said: slug },
    sets: { count, reps: 8 },
    guessed_fields: [],
    needs_confirmation: false,
  });

const count = async (table: string) =>
  ((await sql.unsafe(`select count(*)::int as n from ${table}`))[0]?.n ?? -1) as number;
const itemStatus = async () =>
  (
    await sql`select s.status from session_items s join planned_items p on p.id = s.planned_item_id
      where p.plan_name = 'Chest-supported row' and s.session_date = ${DATE}`
  )[0]?.status as string | undefined;
const groupOf = async (slug: string) =>
  (
    await sql`select g.id from log_groups g join exercises e on e.id = g.exercise_id where e.slug = ${slug}`
  )[0]?.id as number;
const sb = async (from: string, to: string, date = DATE) =>
  `sb:${await exId(sql, from)}:${await exId(sql, to)}:${date.replaceAll("-", "")}`;
const line = (body: string, name: string) => body.split("\n").find((l) => l.includes(name)) ?? "";

describe("substitute buttons", () => {
  it("busy → buttons → tap swaps for today, shows the item and Undo; Undo restores", async () => {
    const t = setup([busy("ring_row", ["inverted_row"]), ok]);
    await t.say("the rings are busy");
    const card = t.last("sendMessage");
    expect(card).toContain("Instead of <b>ring_row</b>, for today only.");
    expect(card).not.toContain("some words");
    const buttons = t.buttons("sendMessage");
    expect(buttons[0]).toEqual({
      text: "Inverted row",
      data: await sb("ring_row", "inverted_row"),
    });
    expect(buttons).toHaveLength(4);
    expect(buttons.at(-1)).toEqual({ text: "Cancel", data: "sb:x" });
    expect(await count("session_overrides")).toBe(0);
    const [memory] =
      await sql`select text from conversation_messages where role = 'assistant' order by id desc limit 1`;
    expect(memory?.text).toContain("1. Inverted row, 2. ");

    await t.tap(buttons[0]?.data as string, 1001, 5000);
    expect(await count("session_overrides")).toBe(1);
    expect(await count("plan_versions")).toBe(1);
    const done = t.last("editMessageText");
    expect(done).toMatch(/^<b>ring_row → Inverted row<\/b>, today only\.\n\n/);
    expect(done).not.toContain("left.");
    expect(done).toContain("3. <b>Inverted row (instead of ring_row today)</b> — 3 × 6–8");
    expect(t.buttons("editMessageText")).toEqual([{ text: "Undo", data: "up:u:5000:0" }]);

    await t.tap("up:u:5000:0");
    expect(await count("session_overrides")).toBe(0);
    expect(t.last("editMessageText")).toBe("Undone. The plan is back as it was.");
  });

  it("a retry of the tap writes once and re-renders; a second tap leaves the message", async () => {
    const t = setup([busy("ring_row"), ok]);
    await t.say("rings busy");
    const data = t.buttons("sendMessage")[0]?.data as string;
    await t.tap(data, 1001, 5000);
    const first = t.last("editMessageText");
    await t.tap(data, 1001, 5000);
    expect(t.last("editMessageText")).toBe(first);
    expect(t.last("answerCallbackQuery")).toBe("Swapped.");
    expect(await count("session_overrides")).toBe(1);

    const edits = t.of("editMessageText").length;
    await t.tap(data);
    expect(t.last("answerCallbackQuery")).toBe("Already swapped.");
    expect(t.of("editMessageText")).toHaveLength(edits);
    // The same old buttons on another message are refused and lose their buttons.
    await t.tap(data, 77);
    expect(t.last("editMessageText")).toContain("nothing changed");
    expect(t.buttons("editMessageText")).toEqual([]);
    expect(await count("session_overrides")).toBe(1);
  });

  it("another day's buttons and Cancel write nothing", async () => {
    const t = setup([busy("ring_row"), ok]);
    await t.say("rings busy");
    const data = t.buttons("sendMessage")[0]?.data as string;
    clock = TUE;
    await t.tap(data);
    expect(t.last("editMessageText")).toBe("These buttons were for Mon 28 Sep; nothing changed.");
    clock = MON;
    await t.tap("sb:x");
    expect(t.last("editMessageText")).toBe("Cancelled. Nothing changed.");
    expect(t.buttons("editMessageText")).toEqual([]);
    expect(await count("session_overrides")).toBe(0);
  });

  it("an exercise that is not in today's session or already done gets the text answer", async () => {
    const t = setup([
      log("ring_row", 3),
      ok,
      busy("ring_row"),
      turn(text("Try the inverted row.")),
      busy("face_pull"),
      turn(text("Try band work.")),
    ]);
    await t.say("3x8 ring row");
    await t.say("rings busy");
    expect(t.last("sendMessage")).toBe("Try the inverted row.");
    await t.say("face pull busy");
    expect(t.last("sendMessage")).toBe("Try band work.");
  });

  it("a tap leaves an open card alone", async () => {
    const t = setup([
      tool("save_memory", { kind: "preference", content: "cables" }),
      ok,
      busy("ring_row"),
      ok,
    ]);
    await t.say("I like cables");
    await t.say("rings busy");
    await t.tap(t.buttons("sendMessage")[0]?.data as string, 1002);
    expect(await count("session_overrides")).toBe(1);
    expect((await sql`select status from pending_actions`).map((r) => r.status)).toEqual(["open"]);
  });

  it("after 1 of 3 sets the substitute takes 2, in /today and /next; undo in either order", async () => {
    const t = setup([log("ring_row", 1), ok, busy("ring_row"), ok, log("inverted_row", 2), ok]);
    await t.say("1x8 ring row");
    expect(await itemStatus()).toBe("done");
    await t.say("rings busy");
    await t.tap(t.buttons("sendMessage")[0]?.data as string, 1002, 5000);
    expect(await itemStatus()).toBe("planned");
    expect(t.last("editMessageText")).toContain("It takes the sets that are left.");
    expect(line(t.last("editMessageText"), "Inverted row (instead")).toContain("— 2 × 6–8");
    await t.say("/today");
    expect(line(t.last("sendMessage"), "Inverted row")).toContain("— 2 × 6–8");

    // Undo of the swap before the substitute is logged: done again, three sets.
    await t.tap("up:u:5000:0");
    expect(await itemStatus()).toBe("done");
    await t.say("/today");
    expect(line(t.last("sendMessage"), "ring_row")).toContain("— 3 × 6–8");
  });

  it("logging the substitute finishes the item; undoing that log reopens it", async () => {
    const t = setup([log("ring_row", 1), ok, busy("ring_row"), ok, log("inverted_row", 2), ok]);
    await t.say("1x8 ring row");
    await t.say("rings busy");
    await t.tap(t.buttons("sendMessage")[0]?.data as string, 1002, 5000);
    // /next walks to the reopened item once the earlier ones are out of the way.
    await sql`insert into session_items (session_date, planned_item_id, status, source)
      select ${DATE}, id, 'skipped', 'bot' from planned_items
      where week = 1 and weekday = 'mon' and item_order < 2`;
    await t.say("/next");
    expect(line(t.last("sendMessage"), "Inverted row")).toContain("— 2 × 6–8");

    await t.say("2x8 inverted row");
    expect(await itemStatus()).toBe("done");
    // The day keeps its two sets when it is looked at later.
    clock = TUE;
    await t.say("/session 28/9");
    expect(line(t.last("sendMessage"), "Inverted row")).toContain("— 2 × 6–8");
    clock = MON;
    await t.tap("up:u:5000:0");
    expect(t.last("answerCallbackQuery")).toMatch(/^Too late to undo/);

    await t.tap(`ug:${await groupOf("inverted_row")}`);
    expect(await itemStatus()).toBe("planned");
    await t.tap("up:u:5000:0");
    expect(await itemStatus()).toBe("done");
  });

  it("removing the first log before undoing the swap leaves the item planned", async () => {
    const t = setup([log("ring_row", 1), ok, busy("ring_row"), ok]);
    await t.say("1x8 ring row");
    await t.say("rings busy");
    await t.tap(t.buttons("sendMessage")[0]?.data as string, 1002, 5000);
    await t.tap(`ug:${await groupOf("ring_row")}`);
    await t.say("/today");
    expect(line(t.last("sendMessage"), "Inverted row")).toContain("— 3 × 6–8");
    await t.tap("up:u:5000:0");
    expect(await itemStatus()).toBeUndefined();
  });

  it("with every set logged the tap is refused", async () => {
    const t = setup([busy("ring_row"), ok, log("ring_row", 3), ok]);
    await t.say("rings busy");
    const data = t.buttons("sendMessage")[0]?.data as string;
    await t.say("3x8 ring row");
    await t.tap(data);
    expect(t.last("editMessageText")).toContain("nothing changed");
    expect(t.buttons("editMessageText")).toEqual([]);
    expect(await count("session_overrides")).toBe(0);
  });

  it("a busy substitute can be swapped again; the first Undo then comes too late", async () => {
    const t = setup([busy("ring_row"), ok, busy("inverted_row", ["towel_row"]), ok]);
    await t.say("rings busy");
    await t.tap(t.buttons("sendMessage")[0]?.data as string, 1001, 5000);
    await t.say("that is taken too");
    const buttons = t.buttons("sendMessage");
    // Neither the planned exercise nor the busy one comes back.
    expect(buttons.map((b) => b.text)).toEqual(["Towel row", "Band row <easy>", "Cancel"]);
    await t.tap(buttons[0]?.data as string, 1002, 5001);
    await t.say("/today");
    expect(t.last("sendMessage")).toContain("Towel row (instead of Inverted row today)");
    await t.tap("up:u:5000:0");
    expect(t.last("answerCallbackQuery")).toMatch(/^Too late to undo/);
    await t.tap("up:u:5001:0");
    await t.tap("up:u:5000:0");
    expect(await count("session_overrides")).toBe(0);
  });

  it("quotes a saved limitation once, escaped, and puts that option last", async () => {
    await sql`insert into memory_items (kind, content, confirmed, active)
      values ('limitation', 'towel row hurts <wrist>', true, true)`;
    const t = setup([busy("ring_row", []), ok]);
    await t.say("rings busy");
    expect(t.last("sendMessage")).toContain("⚠️ You told me: towel row hurts &lt;wrist&gt;");
    expect(t.last("sendMessage")).toContain("• Band row &lt;easy&gt;");
    expect(t.buttons("sendMessage").map((b) => b.text)).toEqual([
      "Band row <easy>",
      "Inverted row",
      "Towel row",
      "Cancel",
    ]);
  });

  it("the typed swap card says how many sets are left", async () => {
    const t = setup([
      log("ring_row", 1),
      ok,
      tool("swap_exercise", {
        exercise: { said: "ring_row", slug: "ring_row" },
        replacement: { said: "inverted_row", slug: "inverted_row" },
        scope: "today",
      }),
      ok,
    ]);
    await t.say("1x8 ring row");
    await t.say("swap ring row for inverted row today");
    expect(t.last("sendMessage")).toContain("2 sets left.");
    const [p] = await sql`select id from pending_actions order by id desc limit 1`;
    await t.tap(`pa:${p?.id}:ok`, 1002);
    expect(await count("session_overrides")).toBe(1);
    expect(await itemStatus()).toBe("planned");
  });

  it("two busy exercises get one card each, and another answer still goes out", async () => {
    const two = turn(
      toolUse("get_alternatives", {
        exercise: { said: "ring_row", slug: "ring_row" },
        busy: true,
        options: ["inverted_row"],
      }),
      toolUse("get_alternatives", {
        exercise: { said: "squat", slug: "squat" },
        busy: true,
        options: ["towel_row"],
      }),
      toolUse("get_alternatives", { exercise: { said: "face_pull", slug: "face_pull" } }),
    );
    const t = setup([two, turn(text("For face pulls try a band."))]);
    await t.say("rings and rack are busy, and what instead of face pulls?");
    const sent = t.of("sendMessage").map((c) => String(c.payload.text));
    expect(sent).toHaveLength(3);
    expect(sent[0]).toContain("Instead of <b>");
    expect(sent[1]).toContain("Instead of <b>");
    expect(sent[2]).toContain("band");
  });

  it("on a tired day a dropped item reads as dropped, like /today", async () => {
    const t = setup([tool("log_readiness", { signal: "bad_sleep" }), ok, busy("ring_row"), ok]);
    await t.tap("rd:t", 900);
    await t.say("I slept badly");
    await t.say("rings are busy");
    const offer = t.buttons("sendMessage")[0]?.data ?? "";
    await t.tap(offer);
    const card = t.last("editMessageText");
    await t.say("/today");
    const today = t.last("sendMessage");
    const dropped = /Dropped today: .*Inverted row/;
    expect(today).toMatch(dropped);
    expect(card).toMatch(dropped);
    expect(card).not.toContain("Inverted row (instead");
  });

  it("a retry after 03:00 still shows the day of the swap", async () => {
    const t = setup([busy("ring_row"), ok]);
    await t.say("rings are busy");
    const offer = t.buttons("sendMessage")[0]?.data ?? "";
    clock = new Date("2026-09-29T00:59:00Z");
    await t.tap(offer, 1001, 5000);
    const first = t.last("editMessageText");
    clock = new Date("2026-09-29T01:01:00Z");
    await t.tap(offer, 1001, 5000);
    expect(t.last("editMessageText")).toBe(first);
    expect(await count("session_overrides")).toBe(1);
  });
});
