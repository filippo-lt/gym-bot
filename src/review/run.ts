/**
 * The background job of the reviews: run after the chat in the webhook and again in the tick. The
 * paid call happens at most once per row, and its answer is saved before it is sent. It never
 * throws: a review must not affect the inbox, the jobs or the HTTP answer.
 */
import type { Message } from "../bot/log-format.js";
import { trainingDate } from "../domain/calendar.js";
import { classify, describeFailure } from "../failures/classify.js";
import { failureText } from "../failures/messages.js";
import type { Db } from "../logging/db.js";
import {
  COACH_TIMEOUT_MS,
  type Coach,
  costUsd,
  createCoach,
  fits,
  parseReview,
  reserveUsd,
} from "./coach.js";
import { hasLoggedSets, loadFacts } from "./facts.js";
import { budgetText, failedText, formatReview, nothingLoggedText } from "./format.js";
import * as store from "./store.js";

/** A call is only started with this much of the invocation left. */
export const REVIEW_MIN_LEFT_MS = 75_000;
/** Kept after the call to save and send. */
const AFTER_CALL_MS = 5_000;

export type Send = (m: Message) => Promise<void>;

export interface RunOptions {
  now?: () => Date;
  coach?: () => Coach;
}

const log = (what: string, error: unknown) =>
  console.error(`review: ${what}`, describeFailure(classify(error, "other")));

async function tell(send: Send, text: string): Promise<void> {
  try {
    await send({ text, keyboard: [] });
  } catch (error) {
    log("notice not sent", error);
  }
}

async function deliver(db: Db, send: Send, row: store.ReviewRow, now: Date): Promise<void> {
  if (!row.result) return;
  try {
    await send({ text: row.result.text, keyboard: [] });
  } catch (error) {
    log("not sent", error);
    if (await store.releaseSend(db, row, now)) {
      await tell(send, failedText(row.label, "Telegram didn't take the message."));
    }
    return;
  }
  await store.markSent(db, row.id, now);
}

/** One claimed row: facts, budget, the call, the saved answer, the message. */
async function review(
  db: Db,
  send: Send,
  row: store.ReviewRow,
  deadline: number,
  clock: () => Date,
  makeCoach: () => Coach,
): Promise<void> {
  const fail = async (error: string, message: string) => {
    console.error(`review ${row.id}: failed (${error})`);
    await store.markFailed(db, row.id, error, clock());
    await tell(send, message);
  };
  const because = (why: string) => failedText(row.label, why);

  if (!(await hasLoggedSets(db, row.fromDate, row.toDate))) {
    return fail("nothing logged", nothingLoggedText(row.label));
  }
  let coach: Coach;
  try {
    coach = makeCoach();
  } catch {
    return fail("not configured", because("The coach isn't configured yet."));
  }
  const facts = await loadFacts(db, {
    from: row.fromDate,
    to: row.toDate,
    label: row.label,
    today: trainingDate(clock()),
  });
  const content = JSON.stringify(facts);
  if (!fits(content)) return fail("too large", because("There is too much data for one review."));

  const model = coach.model.name;
  const reserve = reserveUsd(model);
  if ((await store.monthCostUsd(db, clock())) + reserve > coach.monthlyCapUsd) {
    return fail("budget", budgetText(row.label, coach.monthlyCapUsd, clock()));
  }
  // Counted as the largest call until the real usage is known.
  await store.setCall(db, row.id, { calledAt: clock(), model, costUsd: reserve });

  let response: Awaited<ReturnType<typeof coach.model.create>>;
  try {
    const timeout = Math.min(COACH_TIMEOUT_MS, deadline - clock().getTime() - AFTER_CALL_MS);
    response = await coach.model.create({ content, signal: AbortSignal.timeout(timeout) });
  } catch (error) {
    const failure = classify(error, "ai");
    // An error the API answered with is not billed; anything else may have been.
    if (typeof (error as { status?: unknown } | null)?.status === "number") {
      await store.setCall(db, row.id, { costUsd: 0 });
    }
    return fail(describeFailure(failure), because(failureText(failure, "text")));
  }
  const u = response.usage;
  const inputTokens =
    u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  await store.setCall(db, row.id, {
    inputTokens,
    outputTokens: u.output_tokens,
    costUsd: costUsd(model, inputTokens, u.output_tokens),
  });
  const answer = response.stop_reason === "end_turn" ? parseReview(response.text) : null;
  if (!answer) {
    const why = response.stop_reason === "end_turn" ? "bad answer" : `${response.stop_reason}`;
    return fail(why, because("The coach's answer was not complete."));
  }
  const text = formatReview({
    label: row.label,
    from: row.fromDate,
    to: row.toDate,
    review: answer,
    facts: content,
    hasGoal: facts.saved_by_user.goals.length > 0,
  });
  const ready = await store.saveReady(db, row.id, { review: answer, text }, clock());
  if (ready) await deliver(db, send, ready, clock());
}

/** `deadline` is the epoch ms the invocation must be done by. */
export async function runReviews(
  db: Db,
  send: Send,
  deadline: number,
  options: RunOptions = {},
): Promise<void> {
  const clock = options.now ?? (() => new Date());
  try {
    // The cheap way out: nearly every run has nothing to do.
    const open = await store.openRows(db);
    if (open.length === 0) return;
    for (const row of await store.failStale(db, clock())) {
      console.error(`review ${row.id}: failed (stale)`);
      await tell(send, failedText(row.label, "It took too long."));
    }
    for (const row of open) {
      if (row.status === "ready" && (await store.claimSend(db, row.id, clock()))) {
        await deliver(db, send, row, clock());
      }
    }
    if (deadline - clock().getTime() < REVIEW_MIN_LEFT_MS) return;
    const row = await store.claimQueued(db, clock());
    if (!row) return;
    try {
      await review(db, send, row, deadline, clock, options.coach ?? createCoach);
    } catch (error) {
      log("failed", error);
      // A `ready` row keeps its paid answer for the next run.
      const [still] = (await store.openRows(db)).filter((r) => r.id === row.id);
      if (still?.status === "running") {
        const failure = classify(error, "other");
        await store.markFailed(db, row.id, describeFailure(failure), clock());
        await tell(send, failedText(row.label, failureText(failure, "text")));
      }
    }
  } catch (error) {
    log("run failed", error);
  }
}
