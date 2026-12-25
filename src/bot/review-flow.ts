/** /review, its period buttons and the tap that queues the paid review. */
import type { Context } from "grammy";
import type { Db } from "../db/seed-plan.js";
import { trainingDate } from "../domain/calendar.js";
import { loadVersionIndex } from "../plan/effective.js";
import { hasLoggedSets } from "../review/facts.js";
import {
  ALREADY_RUNNING,
  nothingLoggedText,
  OUT_OF_DATE,
  periodMenu,
  REVIEW_QUESTION,
  workingText,
} from "../review/format.js";
import { offeredPeriods } from "../review/periods.js";
import { byUpdate, insertReview, openAsked } from "../review/store.js";
import { inlineKeyboard, type Message } from "./log-format.js";

async function periodsNow(db: Db, now: Date) {
  return offeredPeriods(await loadVersionIndex(db), trainingDate(now));
}

export async function reviewMenu(db: Db, now: Date): Promise<Message> {
  return periodMenu(await periodsNow(db, now));
}

async function edit(ctx: Context, m: Message | string): Promise<void> {
  const msg = typeof m === "string" ? { text: m, keyboard: [] } : m;
  try {
    await ctx.editMessageText(msg.text, {
      parse_mode: "HTML",
      ...(msg.keyboard.length ? { reply_markup: inlineKeyboard(msg.keyboard) } : {}),
    });
  } catch (error) {
    const description = (error as { description?: unknown } | null)?.description;
    if (!String(description).includes("message is not modified")) throw error;
  }
}

async function answer(ctx: Context, text?: string): Promise<void> {
  try {
    await ctx.answerCallbackQuery(text ? { text } : undefined);
  } catch {
    // a slow or repeated answer must not fail the update
  }
}

/** The tap: checks the period again, queues one row and turns the message into "Working on …". */
export async function reviewTap(
  ctx: Context,
  db: Db,
  now: Date,
  picked: { from: string; to: string },
): Promise<void> {
  const updateId = ctx.update.update_id;
  const messageId = ctx.callbackQuery?.message?.message_id ?? null;
  // A retried update: its row is there, only the message may be missing.
  const prior = await byUpdate(db, updateId);
  if (prior) {
    await answer(ctx);
    if (prior.status === "queued" || prior.status === "running") {
      await edit(ctx, workingText(prior.label));
    }
    return;
  }
  const periods = await periodsNow(db, now);
  const period = periods.find((p) => p.from === picked.from && p.to === picked.to);
  if (!period) {
    await answer(ctx, OUT_OF_DATE);
    await edit(ctx, periodMenu(periods, `${OUT_OF_DATE} ${REVIEW_QUESTION}`));
    return;
  }
  const busy = async (rowMessage: number | null) => {
    await answer(ctx, ALREADY_RUNNING);
    // Its own message already says "Working on …".
    if (rowMessage !== messageId) await edit(ctx, ALREADY_RUNNING);
  };
  const open = await openAsked(db);
  if (open) return busy(open.messageId);
  if (!(await hasLoggedSets(db, period.from, period.to))) {
    await answer(ctx);
    await edit(ctx, periodMenu(periods, nothingLoggedText(period.label)));
    return;
  }
  const row = await insertReview(db, {
    trigger: "asked",
    planId: period.planId,
    fromDate: period.from,
    toDate: period.to,
    label: period.label,
    messageId,
    sourceUpdateId: updateId,
    createdAt: now,
  });
  if (!row) return busy((await openAsked(db))?.messageId ?? null);
  await answer(ctx);
  await edit(ctx, workingText(row.label));
}
