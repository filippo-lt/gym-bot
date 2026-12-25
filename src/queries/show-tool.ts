/** The show_exercise read tool: builds one picture card; the flow sends it after the reply. */
import { esc } from "../bot/format.js";
import { findExtraGuide } from "../exercise-guide/find.js";
import type { ExerciseCardRequest, ExerciseCardResult } from "../exercise-guide/index.js";
import type { Db } from "../logging/db.js";
import type { ReadResult, ShowExerciseInput } from "../logging/types.js";
import type { ChartSlot } from "./chart-tool.js";
import { lookupExercise } from "./exercise-lookup.js";
import { notFound } from "./read-tools.js";

export type CardBuilder = (
  db: Db,
  req: ExerciseCardRequest,
  now: Date,
) => Promise<ExerciseCardResult>;

const lazyBuild: CardBuilder = async (db, req, now) =>
  (await import("../exercise-guide/index.js")).buildExerciseCard(db, req, now);

export const SHOW_FAILED = "Sorry, I couldn't send that picture right now.";

const refuse = (message: string): ReadResult => ({
  facts: { error: message },
  fallbackHtml: null,
  isError: true,
});

export async function readShowExercise(
  db: Db,
  now: Date,
  input: ShowExerciseInput,
  slot: ChartSlot,
  build: CardBuilder = lazyBuild,
): Promise<ReadResult> {
  if (slot.chart) return refuse("one picture per message");
  let req: ExerciseCardRequest | null = findExtraGuide(input.exercise.said);
  if (!req) {
    const found = await lookupExercise(db, input.exercise.said, input.exercise.slug);
    if (found.kind !== "ok") return notFound(found);
    const { slug, name, aliases } = found.exercise;
    req = { kind: "exercise", slug, name, aliases };
  }
  let result: ExerciseCardResult;
  try {
    result = await build(db, req, now);
  } catch (error) {
    console.error("show: tool failed", error instanceof Error ? error.name : "");
    return refuse("couldn't draw the picture");
  }
  if (!result.ok) {
    return {
      facts: { found: true, picture: false, text: result.text },
      fallbackHtml: esc(result.text),
    };
  }
  slot.chart = {
    png: result.png,
    caption: result.caption,
    filename: "exercise.png",
    failureText: SHOW_FAILED,
  };
  return {
    facts: { found: true, picture: "will be sent after your reply", ...result.facts },
    fallbackHtml: null,
  };
}
