/** Sunday after the last week of a phase: queues the review that comes by itself. */
import { DateTime } from "luxon";
import { APP_TIMEZONE } from "../config/constants.js";
import type { Job } from "./runner.js";

/** Sunday 10:00 <= Rome time < 18:00. */
export const phaseReviewJob: Job = {
  name: "phase_review",
  window(now) {
    const local = DateTime.fromJSDate(now, { zone: APP_TIMEZONE });
    const date = local.toISODate();
    if (!date || local.weekday !== 7) return null;
    if (local.hour < 10 || local.hour >= 18) return null;
    return { date };
  },
  async run(ctx, date) {
    // Loaded here so the review code is not part of every cold start.
    const { queuePhaseReview } = await import("../review/queue.js");
    return (await queuePhaseReview(ctx.db, date, ctx.now)) ? "sent" : "skipped";
  },
};
