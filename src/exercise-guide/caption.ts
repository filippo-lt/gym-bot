/** Pure: the Telegram HTML under the exercise card. */
import { esc } from "../bot/format.js";
import type { ExerciseGuide } from "./guides.js";

/** Visible characters, under Telegram's 1024 limit with room for the "heard" line. */
export const CAPTION_MAX = 900;
const LIMIT_QUOTE_MAX = 120;

/** What Telegram counts: the text without tags, entities as one character. */
export function visibleLength(html: string): number {
  return html.replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot);/g, "x").length;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "");
  return `${cut.trimEnd()}…`;
}

export function exerciseCaption(name: string, guide: ExerciseGuide, limits: string[]): string {
  const head = [
    `<b>${esc(name)}</b> · ${esc(guide.muscles)}`,
    "",
    ...guide.cues.map((c) => `✅ ${esc(c)}`),
    `❌ ${esc(guide.mistake)}`,
  ];
  const note = guide.note ? [`ℹ️ ${esc(guide.note)}`] : [];
  const warnings = limits.map(
    (l) => `⚠️ You told me: "${esc(truncate(l.replace(/\s+/g, " ").trim(), LIMIT_QUOTE_MAX))}"`,
  );
  const full = [...head, ...note, ...warnings].join("\n");
  // Whole lines are dropped, so a tag or an entity is never cut: the note goes before a warning.
  if (visibleLength(full) <= CAPTION_MAX) return full;
  const lines = [...head, ...warnings];
  while (lines.length > 1 && visibleLength(lines.join("\n")) > CAPTION_MAX) lines.pop();
  return lines.join("\n");
}
