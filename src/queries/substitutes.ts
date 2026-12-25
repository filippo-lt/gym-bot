/**
 * Substitutes for a busy exercise of today: which exercises are allowed and in what order. The model
 * only proposes slugs; code filters them, fills the list and writes the texts.
 */
import { eq } from "drizzle-orm";
import { logGroups } from "../db/schema/log.js";
import { equipment, exercises, sessionOverrides } from "../db/schema/plan.js";
import { GUIDES } from "../exercise-guide/guides.js";
import { relevantLimits } from "../exercise-guide/limits.js";
import { loadLadder } from "../logging/catalog.js";
import type { Q } from "../logging/db.js";
import type { SubstituteOffer } from "../logging/types.js";
import { planDayOn, versionOn } from "../plan/effective.js";
import { openItem } from "../plan/open-item.js";
import {
  type AlternativeFacts,
  FRONT_LEVER_SLUGS,
  STRENGTH_TYPES,
  samePattern,
} from "./alternatives.js";

export const MAX_SUBSTITUTES = 3;
/** Equipment that stands for many stations: one busy dumbbell or machine says nothing about the next. */
const MANY_STATIONS = new Set(["dumbbells", "kettlebell", "stack_machine", "plate_machine"]);

export interface SubstituteCandidate {
  id: number;
  slug: string;
  name: string;
  type: string;
  muscleGroup: string;
  /** Equipment slug. */
  equipment: string | null;
}

/**
 * Pure. The model's allowed options come first, in its order; then the ranked same-pattern list
 * fills up to three, options a saved limitation touches last.
 */
export function pickSubstitutes(args: {
  self: Pick<SubstituteCandidate, "id" | "muscleGroup" | "equipment">;
  all: SubstituteCandidate[];
  /** The model's slugs, best first. */
  preferred: string[];
  /** Same movement pattern, best first. */
  ranked: number[];
  /** False for a front lever position: only the other positions stand in for it. */
  sameMuscle: boolean;
  /** In today's session (before or after swaps) or logged today. */
  taken: ReadonlySet<number>;
  busy: boolean;
  limited: (c: SubstituteCandidate) => boolean;
}): SubstituteCandidate[] {
  const { self } = args;
  const inPattern = new Set(args.ranked);
  const station = args.busy && self.equipment !== null && !MANY_STATIONS.has(self.equipment);
  const allowed = (c: SubstituteCandidate | undefined): c is SubstituteCandidate =>
    c !== undefined &&
    c.id !== self.id &&
    STRENGTH_TYPES.has(c.type) &&
    !args.taken.has(c.id) &&
    !(station && c.equipment === self.equipment) &&
    (inPattern.has(c.id) || (args.sameMuscle && c.muscleGroup === self.muscleGroup));
  const mine = args.preferred.map((slug) => args.all.find((c) => c.slug === slug)).filter(allowed);
  const rest = args.ranked.map((id) => args.all.find((c) => c.id === id)).filter(allowed);
  const filler = [...rest.filter((c) => !args.limited(c)), ...rest.filter(args.limited)];
  return [...new Set([...mine, ...filler])].slice(0, MAX_SUBSTITUTES);
}

/** Exercises that are in the day's session, before or after swaps, or already logged that day. */
export async function takenOn(q: Q, date: string): Promise<Set<number>> {
  const day = await planDayOn(q, date);
  const taken = new Set<number>(
    day.kind === "day" ? day.items.flatMap((i) => i.options.map((o) => o.id)) : [],
  );
  const swaps = await q
    .select({ id: sessionOverrides.replacedExerciseId })
    .from(sessionOverrides)
    .where(eq(sessionOverrides.sessionDate, date));
  const logged = await q
    .select({ id: logGroups.exerciseId })
    .from(logGroups)
    .where(eq(logGroups.sessionDate, date));
  for (const r of [...swaps, ...logged]) taken.add(r.id);
  return taken;
}

/** The offer for one exercise, or null when it is not open today or nothing can stand in. */
export async function buildOffer(
  q: Q,
  facts: AlternativeFacts,
  input: { busy?: boolean; options?: string[] },
  today: string,
): Promise<SubstituteOffer | null> {
  const rows = await q
    .select({
      id: exercises.id,
      slug: exercises.slug,
      name: exercises.name,
      aliases: exercises.aliases,
      type: exercises.type,
      muscleGroup: exercises.muscleGroup,
      equipment: equipment.slug,
    })
    .from(exercises)
    .leftJoin(equipment, eq(equipment.id, exercises.equipmentId));
  const self = rows.find((e) => e.slug === facts.exercise.slug);
  // HSPU (a skill ladder) can be busy too: its wall or its bars.
  if (!self || !(STRENGTH_TYPES.has(self.type) || self.type === "skill_ladder")) return null;
  if (!(await openItem(q, today, self.id))) return null;

  const version = await versionOn(q, today);
  const ranked = await samePattern(q, self, facts.movementTags, version?.versionId);
  // A ladder step is not a plan change: the step is tracked from the logs.
  const steps = new Set((await loadLadder(q)).map((s) => s.slug));
  const all = rows.filter((e) => !steps.has(e.slug));
  const touching = (c: SubstituteCandidate) => {
    const aliases = rows.find((e) => e.id === c.id)?.aliases ?? [];
    return relevantLimits(facts.limitations, GUIDES[c.slug] ?? { joints: [] }, [
      c.name,
      ...aliases,
    ]);
  };
  const picked = pickSubstitutes({
    self,
    all,
    preferred: input.options ?? [],
    ranked: ranked.map((e) => e.id),
    sameMuscle: !FRONT_LEVER_SLUGS.has(self.slug),
    taken: await takenOn(q, today),
    busy: input.busy === true,
    limited: (c) => touching(c).length > 0,
  });
  if (picked.length === 0) return null;
  return {
    from: { id: self.id, name: self.name },
    date: today,
    options: picked.map((c) => ({ id: c.id, name: c.name })),
    limits: [...new Set(picked.flatMap(touching))],
  };
}
