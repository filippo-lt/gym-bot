import { asc, eq, inArray } from "drizzle-orm";
import { Bot, type Context, InputFile, type Transformer } from "grammy";
import type { UserFromGetMe } from "grammy/types";
import type { ChartRequest, ChartResult } from "../charts/index.js";
import { exercises, logGroups } from "../db/schema/index.js";
import type { Db } from "../db/seed-plan.js";
import { trainingDate } from "../domain/calendar.js";
import { parseDayArg } from "../domain/day-ref.js";
import { findExtraGuide, hasGuide } from "../exercise-guide/find.js";
import type { ExerciseCardRequest, ExerciseCardResult } from "../exercise-guide/index.js";
import { loadSessionAdvice, type SessionAdvice } from "../progression/session-advice.js";
import { type ExerciseLookup, lookupExercise } from "../queries/exercise-lookup.js";
import { type ExerciseHistory, getExerciseHistory } from "../queries/history.js";
import { getPlanOverview, nextItem, type PlanOverview } from "../queries/plan-overview.js";
import { SHOW_FAILED } from "../queries/show-tool.js";
import {
  parseChartCallback,
  parseHistoryCallback,
  parseReviewCallback,
  parseShowCallback,
} from "./callbacks.js";
import { trySendFallback } from "./chart-fallback.js";
import { createExportCommand } from "./export-command.js";
import { esc, formatSession, formatWeek, hiddenItemIds } from "./format.js";
import { createInputs } from "./inputs-flow.js";
import {
  HELP_TEXT,
  inlineKeyboard,
  type Message,
  TEXT_ONLY,
  UNKNOWN_COMMAND,
} from "./log-format.js";
import { type AiSource, createFlow, type Flow, type MediaSource } from "./logging-flow.js";
import {
  CHART_FAILED,
  CHART_UNKNOWN,
  formatChartChoice,
  formatChartMenu,
  formatHistory,
  formatHistoryChoice,
  formatNext,
  formatPlan,
  formatShowChoice,
  formatShowMenu,
  HISTORY_UNKNOWN,
  HISTORY_USAGE,
  SESSION_USAGE,
  SHOW_UNKNOWN,
} from "./query-format.js";
import { getSession, getWeek, type Session, type WeekOverview } from "./session.js";

export interface BotDeps {
  db: Db;
  now: () => Date;
  token: string;
  botInfo?: UserFromGetMe;
  transformer?: Transformer;
  /** The AI model and token caps; a function is called only when free text arrives. */
  ai?: AiSource;
  /** Voice: STT provider and file download; commands and text work without it. */
  media?: MediaSource;
  /** Test seam: replace the DB queries. */
  sessions?: {
    getSession: (db: Db, date: string) => Promise<Session>;
    getWeek: (db: Db, date: string) => Promise<WeekOverview>;
  };
  /**
   * Test seam: the progression layer (suggested loads, readiness). By default it is real, except when `sessions` is
   * replaced: then there is no advice, so session tests need no progression tables.
   */
  advice?: (
    db: Db,
    date: string,
    now: Date,
    opts: { short?: boolean },
  ) => Promise<SessionAdvice | null>;
  /** Test seam: replace the read-only query DB calls (/history, /plan). */
  reads?: {
    lookupExercise: (db: Db, said: string) => Promise<ExerciseLookup>;
    getExerciseHistory: (db: Db, exerciseId: number) => Promise<ExerciseHistory | null>;
    getPlanOverview: (db: Db, today: string) => Promise<PlanOverview | null>;
  };
  /** Test seam: replace the chart builder (loaded lazily by default) and the main-lift buttons. */
  charts?: {
    buildChart: (db: Db, req: ChartRequest, now: Date) => Promise<ChartResult>;
    mainLifts?: (db: Db) => Promise<{ id: number; name: string }[]>;
  };
  /** Test seam: replace the exercise card builder (loaded lazily by default) and the /show queries. */
  cards?: {
    buildExerciseCard: (db: Db, req: ExerciseCardRequest, now: Date) => Promise<ExerciseCardResult>;
    exercisesBySlug?: (db: Db, slugs: string[]) => Promise<ShowExercise[]>;
    exerciseById?: (db: Db, id: number) => Promise<ShowExercise | null>;
  };
  /** Test seam: replace the logging flow. */
  flow?: Flow;
}

export { HELP_TEXT, TEXT_ONLY, UNKNOWN_COMMAND };

interface ShowExercise {
  id: number;
  slug: string;
  name: string;
  aliases: string[];
}

const SHOW_MENU_MAX = 10;
const showColumns = {
  id: exercises.id,
  slug: exercises.slug,
  name: exercises.name,
  aliases: exercises.aliases,
};

export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(deps.token, deps.botInfo ? { botInfo: deps.botInfo } : undefined);
  if (deps.transformer) bot.api.config.use(deps.transformer);
  const queries = deps.sessions ?? { getSession, getWeek };
  const flow =
    deps.flow ??
    createFlow({
      db: deps.db,
      now: deps.now,
      ai: deps.ai,
      media: deps.media,
      buildChart: deps.charts?.buildChart,
      buildCard: deps.cards?.buildExerciseCard,
    });
  const reads = deps.reads ?? {
    lookupExercise,
    getExerciseHistory: (db: Db, id: number) => getExerciseHistory(db, id),
    getPlanOverview,
  };
  const charts = deps.charts ?? {
    // Vega and resvg load only when a chart is asked for, not on every webhook cold start.
    buildChart: async (db: Db, req: ChartRequest, now: Date) =>
      (await import("../charts/index.js")).buildChart(db, req, now),
  };
  const cards = deps.cards ?? {
    // resvg and the drawings load only when a picture is asked for.
    buildExerciseCard: async (db: Db, req: ExerciseCardRequest, now: Date) =>
      (await import("../exercise-guide/index.js")).buildExerciseCard(db, req, now),
  };
  const exercisesBySlug =
    cards.exercisesBySlug ??
    ((db: Db, slugs: string[]) =>
      db.select(showColumns).from(exercises).where(inArray(exercises.slug, slugs)));
  const exerciseById =
    cards.exerciseById ??
    (async (db: Db, id: number) => {
      const [row] = await db.select(showColumns).from(exercises).where(eq(exercises.id, id));
      return row ?? null;
    });
  const mainLifts =
    charts.mainLifts ??
    ((db: Db) =>
      db
        .selectDistinct({ id: exercises.id, name: exercises.name })
        .from(exercises)
        .innerJoin(logGroups, eq(logGroups.exerciseId, exercises.id))
        .where(eq(exercises.isMainLift, true))
        .orderBy(asc(exercises.id)));
  const html = { parse_mode: "HTML" as const };
  const today = () => trainingDate(deps.now());
  const adviceFor = deps.advice ?? (deps.sessions ? async () => null : loadSessionAdvice);

  /** The engine failing must never take the plain session away. */
  async function advise(date: string, short = false): Promise<SessionAdvice | null> {
    try {
      return await adviceFor(deps.db, date, deps.now(), { short });
    } catch (error) {
      console.error(
        `progression: advice failed (${error instanceof Error ? error.name : "error"})`,
      );
      return null;
    }
  }

  /** /today, /short, /session: the plan, then the adjusted loads; an HSPU advance card follows when due. */
  async function sendSession(ctx: Context, date: string, short = false): Promise<void> {
    const session = await queries.getSession(deps.db, date);
    const advice = session.kind === "session" ? await advise(date, short) : null;
    await ctx.reply(formatSession(session, advice, { short }), html);
    await inputs.hspuProposal(ctx, advice);
    await inputs.deloadProposal(ctx, advice);
  }
  const inputs = createInputs({
    db: deps.db,
    now: deps.now,
    sendToday: (ctx) => sendSession(ctx, today()),
  });
  const withKeyboard = (m: Message) => ({ ...html, reply_markup: inlineKeyboard(m.keyboard) });

  bot.command(["start", "help"], (ctx) => ctx.reply(HELP_TEXT, html));

  bot.command("today", (ctx) => sendSession(ctx, today()));
  bot.command("short", (ctx) => sendSession(ctx, today(), true));
  bot.command("readiness", (ctx) => inputs.readinessCommand(ctx));
  bot.command("bw", (ctx) => inputs.bodyweightCommand(ctx));
  bot.command("class", (ctx) => inputs.classCommand(ctx));
  bot.command("export", createExportCommand({ db: deps.db, now: deps.now }));

  bot.command("week", async (ctx) => {
    const week = await queries.getWeek(deps.db, trainingDate(deps.now()));
    await ctx.reply(formatWeek(week), html);
  });

  bot.command("next", async (ctx) => {
    const session = await queries.getSession(deps.db, today());
    const advice = session.kind === "session" ? await advise(today()) : null;
    const heavy =
      session.kind === "session" && session.thursday && session.thursday !== "not_reported"
        ? session.thursday.heavy
        : [];
    await ctx.reply(formatNext(nextItem(session, hiddenItemIds(advice)), advice, heavy), html);
  });

  bot.command("session", async (ctx) => {
    const arg = ctx.match.trim();
    if (!arg) return void (await ctx.reply(SESSION_USAGE, html));
    const day = parseDayArg(arg, today());
    if (!day.ok) return void (await ctx.reply(`${day.error}\n${SESSION_USAGE}`, html));
    await sendSession(ctx, day.date);
  });

  bot.command("history", async (ctx) => {
    const said = ctx.match.trim();
    if (!said) return void (await ctx.reply(HISTORY_USAGE, html));
    const found = await reads.lookupExercise(deps.db, said);
    if (found.kind === "unknown") return void (await ctx.reply(HISTORY_UNKNOWN, html));
    if (found.kind === "ambiguous") {
      const choice = formatHistoryChoice(said, found.candidates);
      return void (await ctx.reply(choice.text, withKeyboard(choice)));
    }
    await sendHistory(ctx, found.exercise.id);
  });

  bot.command("chart", async (ctx) => {
    const said = ctx.match.trim();
    if (!said) {
      const menu = formatChartMenu(await mainLifts(deps.db));
      return void (await ctx.reply(menu.text, withKeyboard(menu)));
    }
    if (said.toLowerCase() === "volume") return void (await sendChart(ctx, { kind: "volume" }));
    const found = await reads.lookupExercise(deps.db, said);
    if (found.kind === "unknown") return void (await ctx.reply(CHART_UNKNOWN, html));
    if (found.kind === "ambiguous") {
      const choice = formatChartChoice(said, found.candidates);
      return void (await ctx.reply(choice.text, withKeyboard(choice)));
    }
    await sendChart(ctx, { kind: "exercise", exerciseId: found.exercise.id, metric: "auto" });
  });

  bot.command("plan", async (ctx) => {
    const overview = await reads.getPlanOverview(deps.db, today());
    await ctx.reply(overview ? formatPlan(overview) : "No plan found in the database.", html);
  });

  async function sendHistory(ctx: Context, exerciseId: number) {
    const history = await reads.getExerciseHistory(deps.db, exerciseId);
    await ctx.reply(history ? formatHistory(history) : HISTORY_UNKNOWN, html);
  }

  bot.command("swap", async (ctx) => {
    const said = ctx.match.trim();
    if (said) return void (await flow.text(ctx, said));
    const session = await queries.getSession(deps.db, today());
    const names =
      session.kind === "session"
        ? [...new Set(session.items.flatMap((i) => i.options.map((o) => o.name)))]
        : [];
    const hint = 'Tell me what to swap, e.g. "swap face pulls for band pull-aparts only today".';
    await ctx.reply(names.length ? `${hint} Today: ${names.map(esc).join(", ")}.` : hint, html);
  });

  async function sendChart(ctx: Context, req: ChartRequest) {
    try {
      const result = await charts.buildChart(deps.db, req, deps.now());
      if (!result.ok) return void (await ctx.reply(result.text, html));
      await ctx.replyWithPhoto(new InputFile(result.png, "chart.png"), {
        caption: result.caption,
        ...html,
      });
    } catch (error) {
      // A renderer that fails to load or draw must not turn into silence and an inbox retry.
      console.error("chart: render failed", error instanceof Error ? error.name : "");
      await trySendFallback(() => ctx.reply(CHART_FAILED, html));
    }
  }

  async function sendCard(ctx: Context, req: ExerciseCardRequest) {
    try {
      const result = await cards.buildExerciseCard(deps.db, req, deps.now());
      if (!result.ok) return void (await ctx.reply(esc(result.text), html));
      await ctx.replyWithPhoto(new InputFile(result.png, "exercise.png"), {
        caption: result.caption,
        ...html,
      });
    } catch (error) {
      console.error("show: failed", error instanceof Error ? error.name : "");
      await trySendFallback(() => ctx.reply(SHOW_FAILED, html));
    }
  }

  const cardRequest = (e: ShowExercise): ExerciseCardRequest => ({
    kind: "exercise",
    slug: e.slug,
    name: e.name,
    aliases: e.aliases,
  });

  /** Today's exercises that have a picture, in session order. */
  async function todayWithGuides(): Promise<ShowExercise[]> {
    const session = await queries.getSession(deps.db, today());
    if (session.kind !== "session") return [];
    const slugs = [...new Set(session.items.flatMap((i) => i.options.map((o) => o.slug)))].filter(
      hasGuide,
    );
    if (!slugs.length) return [];
    const rows = await exercisesBySlug(deps.db, slugs);
    return slugs.flatMap((s) => rows.filter((r) => r.slug === s)).slice(0, SHOW_MENU_MAX);
  }

  bot.command("show", async (ctx) => {
    const said = ctx.match.trim();
    if (!said) {
      const menu = formatShowMenu(await todayWithGuides());
      return void (await ctx.reply(menu.text, withKeyboard(menu)));
    }
    const extra = findExtraGuide(said);
    if (extra) return void (await sendCard(ctx, extra));
    const found = await reads.lookupExercise(deps.db, said);
    if (found.kind === "unknown") return void (await ctx.reply(SHOW_UNKNOWN, html));
    if (found.kind === "ambiguous") {
      const choice = formatShowChoice(said, found.candidates);
      return void (await ctx.reply(choice.text, withKeyboard(choice)));
    }
    await sendCard(ctx, cardRequest(found.exercise));
  });

  // The review code loads only when a review is asked for.
  bot.command("review", async (ctx) => {
    const { reviewMenu } = await import("./review-flow.js");
    const menu = await reviewMenu(deps.db, deps.now());
    await ctx.reply(menu.text, withKeyboard(menu));
  });

  bot.command("undo", (ctx) => flow.undoCommand(ctx));
  bot.command("memory", (ctx) => flow.memoryCommand(ctx));
  bot.command("usage", (ctx) => flow.usageCommand(ctx));
  bot.command("skip", (ctx) => flow.skipCommand(ctx));

  // /history buttons: before the generic handler, which would hand them to the logging flow.
  bot.callbackQuery(/^hx:\d{1,9}$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const parsed = parseHistoryCallback(ctx.callbackQuery.data);
    if (parsed) await sendHistory(ctx, parsed.exerciseId);
  });

  bot.callbackQuery(/^ch:(v|\d{1,9})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const parsed = parseChartCallback(ctx.callbackQuery.data);
    if (!parsed) return;
    await sendChart(
      ctx,
      "volume" in parsed
        ? { kind: "volume" }
        : { kind: "exercise", exerciseId: parsed.exerciseId, metric: "auto" },
    );
  });

  bot.callbackQuery(/^sh:\d{1,9}$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const parsed = parseShowCallback(ctx.callbackQuery.data);
    if (!parsed) return;
    const exercise = await exerciseById(deps.db, parsed.exerciseId);
    if (!exercise) return void (await ctx.reply(SHOW_UNKNOWN, html));
    await sendCard(ctx, cardRequest(exercise));
  });

  bot.callbackQuery(/^rv:/, async (ctx) => {
    const parsed = parseReviewCallback(ctx.callbackQuery.data);
    if (!parsed) return void (await ctx.answerCallbackQuery());
    const { reviewTap } = await import("./review-flow.js");
    await reviewTap(ctx, deps.db, deps.now(), parsed);
  });

  // /readiness, /class and the HSPU card: their own handlers, not the logging flow's.
  bot.callbackQuery(/^(rd|cg|pr):/, (ctx) => inputs.callback(ctx));
  bot.on("callback_query:data", (ctx) => flow.callback(ctx));
  bot.on("callback_query", (ctx) => ctx.answerCallbackQuery());

  // Commands the bot does not know must not reach the model.
  bot.on("message:entities:bot_command", (ctx) => ctx.reply(UNKNOWN_COMMAND, html));
  // Garbled commands ("/week/help") carry no entity but still never reach the model.
  bot.on("message:text", (ctx) =>
    ctx.message.text.trimStart().startsWith("/")
      ? ctx.reply(UNKNOWN_COMMAND, html)
      : flow.text(ctx),
  );
  bot.on("message:voice", (ctx) => flow.voice(ctx));
  bot.on("message:photo", (ctx) => flow.photo(ctx));
  bot.on("message", (ctx) => ctx.reply(TEXT_ONLY, html));

  return bot;
}
