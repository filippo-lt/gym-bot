/** Telegram texts of the reviews. Pure: the layout is code's, and every model line is escaped. */
import { DateTime } from "luxon";
import { checkNumbers } from "../ai/number-guard.js";
import { cb } from "../bot/callbacks.js";
import { esc, guardLength } from "../bot/format.js";
import { type Message, stripMarkdown } from "../bot/log-format.js";
import { APP_TIMEZONE } from "../config/constants.js";
import { dateLabel } from "../logging/describe.js";
import type { Period } from "./periods.js";
import type { Review } from "./types.js";

export const ESTIMATE = " (coach's estimate)";
export const NO_GOAL_LINE =
  'Tell me your goal (e.g. "my goal is 10 clean pull-ups") and the next review will use it.';
export const REVIEW_QUESTION = "Which period should I review?";
export const NOTHING_TO_REVIEW = "There is nothing to review yet.";
export const OUT_OF_DATE = "Those buttons are out of date.";
export const ALREADY_RUNNING = "A review is already on its way.";

/** /review: one button per period. `head` replaces the question. */
export function periodMenu(periods: Period[], head = REVIEW_QUESTION): Message {
  if (periods.length === 0) return { text: NOTHING_TO_REVIEW, keyboard: [] };
  return {
    text: head,
    keyboard: periods.map((p) => [{ text: p.button, data: cb.review(p.from, p.to) }]),
  };
}

export const workingText = (label: string) =>
  `Working on your review of ${esc(label)}. You can keep logging.`;

export const nothingLoggedText = (label: string) =>
  `Nothing logged in that period (${esc(label)}).`;

const RETRY = "/review to try again.";

export const failedText = (label: string, why: string) =>
  `I couldn't finish your review of ${esc(label)}. ${esc(why)}\n${RETRY}`;

export function budgetText(label: string, capUsd: number, now: Date): string {
  const reset = DateTime.fromJSDate(now, { zone: APP_TIMEZONE })
    .plus({ months: 1 })
    .startOf("month")
    .setLocale("en")
    .toFormat("d LLL");
  return `The coach budget for this month ($${capUsd.toFixed(2)}) is used up, so I didn't review ${esc(label)}. It resets on ${reset}.`;
}

export interface ReviewView {
  label: string;
  from: string;
  to: string;
  review: Review;
  /** The facts as sent to the model: the only numbers it may state unmarked. */
  facts: string;
  hasGoal: boolean;
}

export function formatReview(v: ReviewView): string {
  /** One model line: plain, short, marked when it states a number the facts don't have. */
  const say = (raw: string, max: number) => {
    const clean = stripMarkdown(raw).replace(/\s+/g, " ").trim();
    const chars = [...clean]; // whole characters: half an emoji is not valid text
    const cut =
      chars.length > max
        ? `${chars
            .slice(0, max - 1)
            .join("")
            .trimEnd()}…`
        : clean;
    return `${esc(cut)}${checkNumbers(cut, [v.facts]).ok ? "" : ESTIMATE}`;
  };
  const section = (title: string, lines: string[]) =>
    lines.length ? ["", `<b>${title}</b>`, ...lines] : [];
  const r = v.review;
  return guardLength(
    [
      `<b>Training review: ${esc(v.label)}</b>`,
      `${dateLabel(v.from)} – ${dateLabel(v.to)}`,
      "",
      say(r.summary, 500),
      ...section(
        "Improved",
        r.improved.map((l) => `• ${say(l, 280)}`),
      ),
      ...section(
        "Stuck",
        r.stuck.map((l) => `• ${say(l, 280)}`),
      ),
      ...section("Fatigue", [say(r.fatigue, 400)]),
      ...section(
        "Try this",
        r.changes.map((c) => `• ${say(c.what, 160)} — ${say(c.why, 280)}`),
      ),
      ...(v.hasGoal ? [] : ["", NO_GOAL_LINE]),
    ].join("\n"),
  );
}
