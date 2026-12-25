/** The `reviews` table: the queue, its claims and the money. */
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { APP_TIMEZONE } from "../config/constants.js";
import { reviews } from "../db/schema/review.js";
import type { Db } from "../logging/db.js";
import type { ReviewResult } from "./types.js";

export type ReviewRow = typeof reviews.$inferSelect;

/** A `running` row older than this crashed: it is failed, never paid again. */
export const RUNNING_STALE_MS = 5 * 60_000;
/** How long one invocation holds a `ready` row while it sends it. */
export const SEND_LEASE_MS = 2 * 60_000;
export const MAX_SEND_ATTEMPTS = 5;

const OPEN = ["queued", "running", "ready"] as const;

export function openRows(db: Db): Promise<ReviewRow[]> {
  return db
    .select()
    .from(reviews)
    .where(inArray(reviews.status, [...OPEN]))
    .orderBy(asc(reviews.id));
}

export async function byUpdate(db: Db, updateId: number): Promise<ReviewRow | null> {
  const [row] = await db.select().from(reviews).where(eq(reviews.sourceUpdateId, updateId));
  return row ?? null;
}

export async function openAsked(db: Db): Promise<ReviewRow | null> {
  const [row] = await db
    .select()
    .from(reviews)
    .where(and(eq(reviews.trigger, "asked"), inArray(reviews.status, [...OPEN])));
  return row ?? null;
}

/** Null when a unique index says it is already there. */
export async function insertReview(
  db: Db,
  values: typeof reviews.$inferInsert,
): Promise<ReviewRow | null> {
  const [row] = await db.insert(reviews).values(values).onConflictDoNothing().returning();
  return row ?? null;
}

/** Rows whose invocation died during the call; the reserve stays counted. */
export function failStale(db: Db, now: Date): Promise<ReviewRow[]> {
  return db
    .update(reviews)
    .set({ status: "failed", error: "stale", finishedAt: now })
    .where(
      and(
        eq(reviews.status, "running"),
        lt(reviews.claimedAt, new Date(now.getTime() - RUNNING_STALE_MS)),
      ),
    )
    .returning();
}

/** The oldest queued row, now `running`; only one review runs at a time. */
export function claimQueued(db: Db, now: Date): Promise<ReviewRow | null> {
  return db.transaction(async (tx) => {
    // Two invocations (webhook and tick) take turns here, so both can't see "nothing running".
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('reviews'))`);
    const [running] = await tx
      .select({ id: reviews.id })
      .from(reviews)
      .where(eq(reviews.status, "running"))
      .limit(1);
    if (running) return null;
    const [next] = await tx
      .select({ id: reviews.id })
      .from(reviews)
      .where(eq(reviews.status, "queued"))
      .orderBy(asc(reviews.id))
      .limit(1);
    if (!next) return null;
    const [row] = await tx
      .update(reviews)
      .set({ status: "running", claimedAt: now })
      .where(and(eq(reviews.id, next.id), eq(reviews.status, "queued")))
      .returning();
    return row ?? null;
  });
}

/** What the reviews of this Rome month cost, the reserves of unknown calls included. */
export async function monthCostUsd(db: Db, now: Date): Promise<number> {
  const start = DateTime.fromJSDate(now, { zone: APP_TIMEZONE }).startOf("month");
  const [row] = await db
    .select({ usd: sql<number>`coalesce(sum(${reviews.costUsd}), 0)::float8` })
    .from(reviews)
    .where(
      sql`${reviews.calledAt} >= ${start.toUTC().toISO()}::timestamptz and ${reviews.calledAt} < ${start.plus({ months: 1 }).toUTC().toISO()}::timestamptz`,
    );
  return Number(row?.usd ?? 0);
}

export async function setCall(
  db: Db,
  id: number,
  values: Partial<
    Pick<ReviewRow, "calledAt" | "model" | "inputTokens" | "outputTokens" | "costUsd">
  >,
): Promise<void> {
  await db.update(reviews).set(values).where(eq(reviews.id, id));
}

/** The paid answer is saved before anything is sent. The caller holds the send. */
export async function saveReady(
  db: Db,
  id: number,
  result: ReviewResult,
  now: Date,
): Promise<ReviewRow | null> {
  const [row] = await db
    .update(reviews)
    .set({ status: "ready", result, claimedAt: now })
    .where(and(eq(reviews.id, id), eq(reviews.status, "running")))
    .returning();
  return row ?? null;
}

/** Takes a saved answer nobody is sending. */
export async function claimSend(db: Db, id: number, now: Date): Promise<boolean> {
  const rows = await db
    .update(reviews)
    .set({ claimedAt: now })
    .where(
      and(
        eq(reviews.id, id),
        eq(reviews.status, "ready"),
        or(
          isNull(reviews.claimedAt),
          lt(reviews.claimedAt, new Date(now.getTime() - SEND_LEASE_MS)),
        ),
      ),
    )
    .returning({ id: reviews.id });
  return rows.length > 0;
}

export async function markSent(db: Db, id: number, now: Date): Promise<void> {
  await db
    .update(reviews)
    .set({ status: "sent", finishedAt: now })
    .where(and(eq(reviews.id, id), eq(reviews.status, "ready")));
}

/** Telegram refused: the next run sends it again, a few times at most. */
export async function releaseSend(db: Db, row: ReviewRow, now: Date): Promise<boolean> {
  const attempts = row.attempts + 1;
  const giveUp = attempts >= MAX_SEND_ATTEMPTS;
  await db
    .update(reviews)
    .set(
      giveUp
        ? { status: "failed", error: "send", attempts, finishedAt: now }
        : { claimedAt: null, attempts },
    )
    .where(and(eq(reviews.id, row.id), eq(reviews.status, "ready")));
  return giveUp;
}

export async function markFailed(db: Db, id: number, error: string, now: Date): Promise<void> {
  await db
    .update(reviews)
    .set({ status: "failed", error, finishedAt: now })
    .where(eq(reviews.id, id));
}
