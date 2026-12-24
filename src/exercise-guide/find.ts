/** Light lookups over the guide data: safe to import at startup (no renderer behind them). */
import { normalizeAlias } from "../logging/memory.js";
import { EXTRA_GUIDES, type ExerciseGuide, GUIDES } from "./guides.js";

export interface ExtraGuideRequest {
  kind: "extra";
  name: string;
  aliases: string[];
  guide: ExerciseGuide;
}

/** A picture for something that is not an exercise in the database (exact name, alias or slug). */
export function findExtraGuide(said: string): ExtraGuideRequest | null {
  const want = normalizeAlias(said);
  if (!want) return null;
  for (const [slug, e] of Object.entries(EXTRA_GUIDES)) {
    if ([slug, e.name, ...e.aliases].some((n) => normalizeAlias(n) === want)) {
      return { kind: "extra", name: e.name, aliases: [...e.aliases], guide: e.guide };
    }
  }
  return null;
}

export const hasGuide = (slug: string): boolean => Object.hasOwn(GUIDES, slug);
