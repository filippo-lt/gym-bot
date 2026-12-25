/** Exercise card entry point. Lazily imported by /show and the show_exercise tool. */
import type { Db } from "../logging/db.js";
import { listMemory } from "../logging/memory.js";
import { exerciseCaption } from "./caption.js";
import { renderCard } from "./card.js";
import type { ExtraGuideRequest } from "./find.js";
import { GUIDES } from "./guides.js";
import { relevantLimits } from "./limits.js";

export { findExtraGuide } from "./find.js";

export type ExerciseCardRequest =
  | { kind: "exercise"; slug: string; name: string; aliases: string[] }
  | ExtraGuideRequest;

export type ExerciseCardResult =
  | { ok: true; png: Buffer; caption: string; facts: Record<string, unknown> }
  | { ok: false; text: string };

/** A memory read that fails must not take the picture away. */
async function savedLimitations(db: Db): Promise<string[]> {
  try {
    return (await listMemory(db)).filter((m) => m.kind === "limitation").map((m) => m.content);
  } catch (error) {
    console.error("show: memory read failed", error instanceof Error ? error.name : "");
    return [];
  }
}

export async function buildExerciseCard(
  db: Db,
  req: ExerciseCardRequest,
  _now: Date = new Date(),
): Promise<ExerciseCardResult> {
  const guide =
    req.kind === "extra" ? req.guide : Object.hasOwn(GUIDES, req.slug) ? GUIDES[req.slug] : null;
  if (!guide) return { ok: false, text: `I don't have a picture for ${req.name} yet.` };
  const names = [req.name, ...req.aliases];
  const limits = relevantLimits(await savedLimitations(db), guide, names);
  return {
    ok: true,
    png: renderCard(req.name, guide),
    caption: exerciseCaption(req.name, guide, limits),
    facts: {
      name: req.name,
      muscles: guide.muscles,
      tips: guide.cues,
      common_mistake: guide.mistake,
      note: guide.note ?? null,
      limitations: limits,
    },
  };
}
