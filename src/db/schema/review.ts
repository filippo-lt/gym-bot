import { sql } from "drizzle-orm";
import {
  bigint,
  date,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { ReviewResult } from "../../review/types.js";
import { plans } from "./plan.js";

export const REVIEW_TRIGGERS = ["asked", "phase_end"] as const;
export const REVIEW_STATUSES = ["queued", "running", "ready", "sent", "failed"] as const;
export const reviewTrigger = pgEnum("review_trigger", REVIEW_TRIGGERS);
export const reviewStatus = pgEnum("review_status", REVIEW_STATUSES);

/** One training review: the queue of the background job, its answer and what it cost. */
export const reviews = pgTable(
  "reviews",
  {
    id: serial("id").primaryKey(),
    trigger: reviewTrigger("trigger").notNull(),
    planId: integer("plan_id")
      .notNull()
      .references(() => plans.id),
    fromDate: date("from_date", { mode: "string" }).notNull(),
    toDate: date("to_date", { mode: "string" }).notNull(),
    label: text("label").notNull(),
    status: reviewStatus("status").notNull().default("queued"),
    /** The chat message of the tap that asked for it. */
    messageId: integer("message_id"),
    /** The update of that tap: a Telegram retry finds its own row. */
    sourceUpdateId: bigint("source_update_id", { mode: "number" }).unique(),
    /** Who holds the row now: the paid call, or the send. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /** When the paid call started: the month it is counted in. */
    calledAt: timestamp("called_at", { withTimezone: true }),
    /** Sends tried. */
    attempts: integer("attempts").notNull().default(0),
    result: jsonb("result").$type<ReviewResult>(),
    error: text("error"),
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    /** The reserve while the call runs or when its usage is unknown. */
    costUsd: numeric("cost_usd", { precision: 8, scale: 4, mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("reviews_open_asked_unique")
      .on(t.trigger)
      .where(sql`${t.trigger} = 'asked' AND ${t.status} IN ('queued', 'running', 'ready')`),
    uniqueIndex("reviews_phase_end_unique")
      .on(t.planId, t.fromDate, t.toDate)
      .where(sql`${t.trigger} = 'phase_end'`),
  ],
).enableRLS();
