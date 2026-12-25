/** Where one exercise stands in a day's session: is there anything left to do, and how many sets. */
import { and, eq, inArray } from "drizzle-orm";
import { sessionItems } from "../db/schema/log.js";
import type { Q } from "../logging/db.js";
import { loggedSets, type PlanDayItem, planDayOn } from "./effective.js";

export interface OpenItem {
  item: PlanDayItem;
  /** Sets logged on the item that day, with any exercise. */
  logged: number;
  /** Planned sets still to do; null when the item has no set count. */
  left: number | null;
  /** The same for the low end of a set range ("3 to 4 sets"), at least 1. */
  leftMin: number | null;
}

/**
 * The first item of `date` that holds the exercise and is not finished: still planned, or marked done
 * by a first log while sets are left. Skipped and finished items give null.
 */
export async function openItem(q: Q, date: string, exerciseId: number): Promise<OpenItem | null> {
  const day = await planDayOn(q, date);
  if (day.kind !== "day") return null;
  const items = day.items.filter((i) => i.options.some((o) => o.id === exerciseId));
  if (items.length === 0) return null;
  const ids = items.map((i) => i.plannedItemId);
  const statusRows = await q
    .select({ id: sessionItems.plannedItemId, status: sessionItems.status })
    .from(sessionItems)
    .where(and(eq(sessionItems.sessionDate, date), inArray(sessionItems.plannedItemId, ids)));
  const sets = await loggedSets(q, [date], ids);
  for (const item of items) {
    const mine = sets.filter((s) => s.plannedItemId === item.plannedItemId);
    const logged = mine.reduce((sum, s) => sum + s.sets, 0);
    // `setsMax` of a swapped item is already what was left for the new options.
    const onOptions = mine
      .filter((s) => item.options.some((o) => o.id === s.exerciseId))
      .reduce((sum, s) => sum + s.sets, 0);
    const left = item.setsMax === null ? null : item.setsMax - onOptions;
    const status = statusRows.find((s) => s.id === item.plannedItemId)?.status ?? "planned";
    const open =
      (status === "planned" || (status === "done" && onOptions > 0)) &&
      (left === null ? onOptions === 0 : left > 0);
    if (!open) continue;
    const leftMin = item.setsMin === null ? left : Math.max(1, item.setsMin - onOptions);
    return { item, logged, left, leftMin };
  }
  return null;
}
