/** How a review row gets into the queue. */
import type { Db } from "../logging/db.js";
import { loadVersionIndex } from "../plan/effective.js";
import { hasLoggedSets } from "./facts.js";
import { blockEndingOn, phaseLabel } from "./periods.js";
import { insertReview } from "./store.js";

/** True when a row was queued: `date` ends a phase block with something logged in it. */
export async function queuePhaseReview(db: Db, date: string, now: Date): Promise<boolean> {
  const block = blockEndingOn(await loadVersionIndex(db), date);
  if (!block || !(await hasLoggedSets(db, block.from, date))) return false;
  const row = await insertReview(db, {
    trigger: "phase_end",
    planId: block.planId,
    fromDate: block.from,
    toDate: date,
    label: phaseLabel(block),
    createdAt: now,
  });
  return row !== null;
}
