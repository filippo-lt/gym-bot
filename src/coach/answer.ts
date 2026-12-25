/**
 * Pure: what may be in a coach answer, and what code puts there instead or after it. Code decides:
 * no loads, only known or technique numbers, and the pain line.
 */
import { checkNumbers } from "../ai/number-guard.js";
import { guardLength } from "../bot/format.js";
import type { ExerciseGuide } from "../exercise-guide/guides.js";
import { normalizeAlias } from "../logging/memory.js";
import type { PromptContext, ReadRecord } from "../logging/types.js";

export const PAIN_LINE = "Stop if the pain is sharp or getting worse, and see a professional.";
export const PAIN_LINE_IT =
  "Fermati se il dolore è forte o peggiora, e rivolgiti a un professionista.";
export const COACH_SORRY = "Sorry, I can't answer that well. Try asking about one exercise.";
const MAX_ANSWER_CHARS = 3000;

/** What the coach read of one message leaves for the reply. */
export interface CoachRead {
  /** The model saw a mention of pain. */
  pain: boolean;
  /** The code-built answer about the asked exercise; null without one. */
  fallback: string | null;
}

const NUM = String.raw`\d+(?:[.,]\d+)?`;
const WEIGHT =
  "(?:kgs?|kilos?|kilograms?|kilogramm[oi]|chil[oi]|chilogramm[oi]|lbs?|pounds?|libbr[ae]|quintal[ei])";
const PERCENT = "(?:%|per ?cent(?:o|uale)?)";
/** A weight unit counts without digits too ("sixty kilos"); a percentage needs its number. */
const LOAD = new RegExp(
  String.raw`(?<!\p{L})${WEIGHT}(?!\p{L})|${NUM}\s*-?\s*${PERCENT}(?!\p{L})`,
  "iu",
);
/** Loads in the facts, lists and ranges included ("60/62.5 kg"): their numbers prove nothing. */
const LOAD_FACT = new RegExp(
  String.raw`${NUM}(?:\s*[/–-]\s*${NUM})*\s*-?\s*(?:${WEIGHT}|${PERCENT})(?!\p{L})`,
  "giu",
);
/** A time, a length or an angle, ranges included ("2-3 seconds", "tra 30 e 45 gradi"). */
const TECHNIQUE = new RegExp(
  String.raw`(?<![\d.,])(?:(?:between|tra|fra)\s+${NUM}\s+(?:and|e)\s+|${NUM}\s*(?:-|–|to|or|a|o)\s*)?${NUM}[\s-]*(?:(?:seconds?|secs?|s|second[oi]|minutes?|mins?|minut[oi]|hours?|or[ae]|days?|giorn[oi]|weeks?|settiman[ae]|mm|cms?|millimet(?:er|re)s?|millimetri|centimet(?:er|re)s?|centimetri|met(?:er|re)s?|metr[oi]|inch(?:es)?|pollic[ei]|degrees?|deg|grad[oi])(?![\p{L}\p{N}])|°)`,
  "giu",
);

export const hasLoad = (text: string): boolean => LOAD.test(text);

/** Numbers outside the sources are rejected, unless they are technique numbers. */
export function answerAllowed(answer: string, sources: string[]): boolean {
  if (hasLoad(answer)) return false;
  return checkNumbers(
    answer.replace(TECHNIQUE, " "),
    sources.map((s) => s.replace(LOAD_FACT, " ")),
  ).ok;
}

/** Whole words only, on normalized text. */
const PAIN_WORDS_EN = [
  "pain",
  "pains",
  "painful",
  "hurt",
  "hurts",
  "hurting",
  "ache",
  "aches",
  "aching",
  "achy",
  "backache",
  "headache",
  "twinge",
];
const PAIN_WORDS_IT = [
  "bruciore",
  "dolore",
  "dolori",
  "doloroso",
  "dolorosa",
  "dolorante",
  "duole",
  "fitta",
  "fitte",
  "fa male",
  "fanno male",
  "fa molto male",
  "fa un po male",
  "mi ha fatto male",
  "ho male",
  "ho un po male",
  "sento male",
  "mal di",
];

function hasWord(text: string, list: readonly string[]): boolean {
  const words = ` ${normalizeAlias(text)} `;
  return list.some((w) => words.includes(` ${w} `));
}

export const hasPainWord = (text: string): boolean =>
  hasWord(text, PAIN_WORDS_EN) || hasWord(text, PAIN_WORDS_IT);

export function guideFallback(
  name: string,
  guide: Pick<ExerciseGuide, "cues" | "mistake">,
): string {
  const tips = guide.cues.map((c) => `• ${c}`).join("\n");
  return `${name}\n${tips}\nCommon mistake: ${guide.mistake}`;
}

/** What a number of the answer may come from: this run's facts, the message, the prompt's items. */
export function coachSources(
  context: PromptContext,
  reads: ReadRecord[],
  message: string,
): string[] {
  return [
    ...reads.map((r) => r.content),
    message,
    ...context.todayItems.map((i) => `${i.name} ${i.prescription}`),
    ...context.memory.map((m) => m.content),
  ];
}

/** The reply to a coach question, as plain text. `reply` is null when the model gave none. */
export function coachAnswer(input: {
  reply: string | null;
  sources: string[];
  message: string;
  read: CoachRead;
}): { text: string; rejected: boolean } {
  const { reply, read } = input;
  const ok = !!reply && answerAllowed(reply, input.sources);
  const body = ok ? guardLength(reply, MAX_ANSWER_CHARS) : (read.fallback ?? COACH_SORRY);
  return { text: withPainLine(body, read, input.message), rejected: !!reply && !ok };
}

/** The pain line goes last, once. */
export function withPainLine(body: string, read: CoachRead, message: string): string {
  if (!read.pain && !hasPainWord(message)) return body;
  const line = hasWord(message, PAIN_WORDS_IT) ? PAIN_LINE_IT : PAIN_LINE;
  return `${body.replaceAll(line, "").trim()}\n\n${line}`.trim();
}
