import type { Tag } from "../plan-import/types.js";
import type { FridayAdjustment, HeavyGroup, ItemTarget } from "./types.js";

/** Friday: a heavy Thursday group reduces items with these tags. */
const REDUCE_TAGS: Record<HeavyGroup, Tag[]> = {
  pull: ["row", "vertical_pull", "front_lever"],
  push: ["horizontal_press"],
  legs: ["squat"],
};
/** ... and only offers a skip for these. */
const SKIP_TAGS: Record<HeavyGroup, Tag[]> = {
  pull: [],
  push: ["vertical_press"],
  legs: ["unilateral_leg"],
};
/** Every tag a heavy group touches (the session view names that group next to the item). */
export const HEAVY_TAGS: Record<HeavyGroup, Tag[]> = {
  pull: [...REDUCE_TAGS.pull, ...SKIP_TAGS.pull],
  push: [...REDUCE_TAGS.push, ...SKIP_TAGS.push],
  legs: [...REDUCE_TAGS.legs, ...SKIP_TAGS.legs],
};

/**
 * Friday auto-regulation by tags (SPEC 5.2): pull -> reduce `row`, `vertical_pull`, `front_lever`; push -> reduce
 * `horizontal_press`, offer a skip for `vertical_press`; legs -> reduce `squat`, offer a skip for `unilateral_leg`
 * (skipped on a deload Friday). A reduction is 2 sets of reps_min, or of the planned hold for a timed item, and never
 * more sets than planned (test items keep 2). Keyed by plannedItemId. Items not hit are absent.
 *
 * Deload Friday + heavy group: reduced items drop to 1 easy set (skippable).
 * The caller only invokes this on a Friday. When Thursday was not reported (`classReported` false) the engine must ask
 * first and pass `heavy = []` meanwhile (this function then returns an empty map).
 */
export function fridayAdjust(
  items: ItemTarget[],
  heavy: HeavyGroup[],
  isDeload: boolean,
): Map<number, FridayAdjustment> {
  const out = new Map<number, FridayAdjustment>();
  const reduceTags = new Set<Tag>(heavy.flatMap((g) => REDUCE_TAGS[g]));
  const skipTags = new Set<Tag>(heavy.flatMap((g) => SKIP_TAGS[g]));
  for (const item of items) {
    const tags = item.tags;
    if (tags.some((t) => reduceTags.has(t))) {
      const reps = item.repsMin ?? item.repsMax;
      const planned = item.setsMin ?? item.setsMax;
      // A duration without sets is a block of time, not a hold: nothing to cut into sets.
      const holdS =
        item.isTest || planned === null ? null : (item.durationSMin ?? item.durationSMax ?? null);
      const sets = item.isTest ? 2 : Math.min(2, planned ?? 2);
      const reduce = { kind: "reduce", sets, rirMin: 3, rirMax: 4, skippable: true } as const;
      if (isDeload)
        out.set(item.plannedItemId, { kind: "deload_reduce", sets: 1, skippable: true });
      else if (reps !== null) out.set(item.plannedItemId, { ...reduce, reps });
      else if (holdS !== null) out.set(item.plannedItemId, { ...reduce, reps: null, holdS });
      else out.set(item.plannedItemId, { kind: "offer_skip" });
    } else if (tags.some((t) => skipTags.has(t))) {
      const skipped = isDeload && tags.includes("unilateral_leg") && heavy.includes("legs");
      out.set(item.plannedItemId, skipped ? { kind: "skip" } : { kind: "offer_skip" });
    }
  }
  return out;
}
