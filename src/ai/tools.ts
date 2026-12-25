import { z } from "zod";
import {
  editLastInputSchema,
  getAlternativesInputSchema,
  getCoachFactsInputSchema,
  getExerciseHistoryInputSchema,
  getSessionInputSchema,
  type LoggingBackend,
  logBodyweightInputSchema,
  logClassInputSchema,
  logReadinessInputSchema,
  logSetsInputSchema,
  type ReadResult,
  renderChartInputSchema,
  type StagedAction,
  type StageResult,
  saveMemoryInputSchema,
  setBandKgInputSchema,
  showExerciseInputSchema,
  skipItemsInputSchema,
  swapExerciseInputSchema,
  undoLastInputSchema,
} from "../logging/types.js";
import type { ToolDef } from "./model.js";

export type ToolName =
  | "get_session"
  | "get_exercise_history"
  | "get_alternatives"
  | "render_chart"
  | "show_exercise"
  | "offer_review"
  | "get_coach_facts"
  | "log_sets"
  | "edit_last_entry"
  | "undo_last_entry"
  | "save_memory"
  | "skip_items"
  | "log_readiness"
  | "log_bodyweight"
  | "log_class"
  | "set_band_kg"
  | "swap_exercise";

/** Read-only tools: their errors never make a confirm card "partly understood". */
export const READ_TOOLS: readonly string[] = [
  "get_session",
  "get_exercise_history",
  "get_alternatives",
  "render_chart",
  "show_exercise",
  "offer_review",
  "get_coach_facts",
];

export function inputSchema(schema: z.ZodType): ToolDef["input_schema"] {
  const json = z.toJSONSchema(schema, { io: "input", target: "draft-7" }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return { ...json, type: "object" } as ToolDef["input_schema"];
}

const UNITS = `Units: barbell load_kg is the TOTAL including the bar. Dumbbell load_kg is PER HAND; if the user gives the sum of both dumbbells use pair_total_kg instead. For "bar plus 20 each side" use plates_per_side_kg: 20 (code adds the bar). Pull-ups: added_kg for extra weight, assist_kg for assistance. Machines: the stack value. NEVER compute or convert numbers yourself: pass exactly what the user said.`;

export const TOOLS: ToolDef[] = [
  {
    name: "get_session",
    description:
      "Read-only. Returns the planned session for a day with each item's prescription, the suggested load (a ready-made 'suggestion' text in code-formatted units, with its labels), what is already logged and the plan's coaching note (plan_note: pain rules, stop rules, missed-day rules), plus the next open item and today's readiness level. With no day and no date it is today. Pass day or date only when the user named one (day: today, yesterday, tomorrow, mon..sun; date: YYYY-MM-DD). Never both.",
    input_schema: inputSchema(getSessionInputSchema),
  },
  {
    name: "get_exercise_history",
    description:
      "Read-only. Returns the user's logged sessions of ONE exercise, newest first, each with a ready-made 'line' in code-formatted text, plus the current e1RM estimate when there is one. Use it for 'what did I do', 'when did I last', 'my history of X'. Give exercise.said (the user's words) and slug only when sure. last_n is how many sessions (default 5, max 10). period (this_week or last_week) or plan_week (week number of the plan) narrows the dates: code turns them into dates, never you. Never both period and plan_week. If the result says found:false, tell the user briefly (ambiguous: name the candidates).",
    input_schema: inputSchema(getExerciseHistoryInputSchema),
  },
  {
    name: "get_alternatives",
    description:
      "Read-only. For 'X is busy', 'what can I do instead of X' or 'a machine version of X'. Give exercise.said and slug only when sure; 'want' is what the user asked for in their words (e.g. 'machine version'); busy = true when X is busy or taken; options = up to 5 catalog slugs you would use instead, best first. If X is still to do today, the bot sends buttons and the result says buttons_sent: end with no text. Otherwise it returns facts: the exercise, its movement tags, where it is planned, other catalog exercises with the same movement pattern, and the user's saved limitations and preferences.",
    input_schema: inputSchema(getAlternativesInputSchema),
  },
  {
    name: "render_chart",
    description:
      "Read-only. Renders a progress chart image for an exercise (load = e1RM per session, reps = most reps in one set) or weekly volume per muscle group (hard sets); the image is sent after your reply. Returns the chart's key numbers. Call it when the user asks about trends, progress or a chart.",
    input_schema: inputSchema(renderChartInputSchema),
  },
  {
    name: "show_exercise",
    description:
      "Read-only. Shows one exercise: a picture card with form tips is sent to the user after your reply. Returns its muscles, tips and common mistake. Call it for 'show me X', 'how do I do X', 'what does X look like' and form or technique questions. Give exercise.said (the user's words) and slug only when sure.",
    input_schema: inputSchema(showExerciseInputSchema),
  },
  {
    name: "offer_review",
    description:
      "Read-only. For general questions about how training is going ('how is my training going?', 'review my training', 'am I making progress overall?'). The bot sends buttons to pick the period of a coach review: end your turn with NO text. Not for one exercise (render_chart).",
    input_schema: inputSchema(z.strictObject({})),
  },
  {
    name: "get_coach_facts",
    description:
      "Read-only. The facts for a coaching question: 'why do I feel X in my Y?', 'should my knees ...?', 'is it normal that ...?', 'I feel it in my ...', 'do I train back enough compared to chest?'. Returns the last 14 and next 7 days of training, the hard sets per muscle group of the last 28 days, the last coach review, and for one exercise its tips, common mistake, saved limitations, last sessions and planned dates. Give exercise only when the question is about one (said = the user's words, slug only when sure). pain = true when the user mentions pain or something hurting. You then answer in text. Not for 'show me X' or 'how do I do X' (show_exercise).",
    input_schema: inputSchema(getCoachFactsInputSchema),
  },
  {
    name: "log_sets",
    description: `Stage the logging of sets for ONE exercise (nothing is saved yet; code decides whether to save or ask the user). Call it once per exercise: two exercises in one message means two calls. ${UNITS} Give exercise.slug only when you are sure, and always give exercise.said (the user's own words). Use "sets" as an array with one object per set, or as a uniform block with count (e.g. 3x8 at 60). If the user gives one RIR for the whole group, put it in "rir" (not on each set). List in guessed_fields anything the user did not say (e.g. "sets" when only reps were said, "reps", "load_kg"). For HSPU pass hspu_step only when the user names the variation. Omit day unless the user named one. Use day "today" only when the user says it was today or rejects an earlier day (then no make-up of an earlier session is proposed); otherwise a weekday only when named. Set clean for pull-ups/HSPU only when the user says it.`,
    input_schema: inputSchema(logSetsInputSchema),
  },
  {
    name: "edit_last_entry",
    description: `Stage a correction to the most recent logged entry (nothing is saved yet). Put only the changed fields in "changes". Use set_indexes (1-based) only when the user refers to specific sets. A bare "rir 3" or "clean" after a log is an edit of the last entry. ${UNITS} List in guessed_fields anything the user did not say.`,
    input_schema: inputSchema(editLastInputSchema),
  },
  {
    name: "undo_last_entry",
    description:
      "Stage the removal of the most recent logged entry (nothing is removed until the user confirms). Use for 'undo', 'delete that', 'remove the last one'.",
    input_schema: inputSchema(undoLastInputSchema),
  },
  {
    name: "skip_items",
    description:
      "Stage marking a planned item of today (or of a named weekday) as skipped, or the whole session (nothing is saved yet; code decides whether to save or ask). Give exercise.said (the user's words) and slug only when sure, or whole_session: true. Use it when the user says they skipped, will skip or won't do an exercise, or today's session. Omit day unless the user named one.",
    input_schema: inputSchema(skipItemsInputSchema),
  },
  {
    name: "save_memory",
    description:
      "Stage remembering a LASTING limitation (injury, sore joint, exercise to avoid), preference (equipment, exercise variant) or training goal (kind goal) the user states about themselves. Nothing is saved until the user confirms. Write content as a short neutral fact (e.g. 'left shoulder sensitive on dips'). Never use it for a one-off feeling or today's condition ('slept badly', 'tired today'): just reply.",
    input_schema: inputSchema(saveMemoryInputSchema),
  },
  {
    name: "log_readiness",
    description:
      "Save how the user feels TODAY when they say it: slept badly (bad_sleep), sore muscles or heavy legs (sore), exhausted/wiped out (exhausted). Use good ONLY when the user explicitly says they feel great or strong today. It saves directly with an Undo button. Not for lasting limitations (use save_memory) and not for a normal mood. Never state what it will change: just stage it.",
    input_schema: inputSchema(logReadinessInputSchema),
  },
  {
    name: "log_bodyweight",
    description:
      "Save the user's bodyweight in kg when they state it ('I'm 78.5 kg today', 'weighed 79'). Pass exactly the number said. It saves directly with an Undo button.",
    input_schema: inputSchema(logBodyweightInputSchema),
  },
  {
    name: "log_class",
    description:
      "Save how Thursday's calisthenics class went: heavy_groups lists the muscle groups it loaded heavily (pull, push, legs). 'Class was easy' or 'not heavy' is an empty list. Use it for 'class was heavy on legs', not for training logged as sets. Heavy groups alone save directly with an Undo button. When the user describes the class's moves ('class was 5x10 pistols, pull-ups 4x8, burpees'), pass moves instead: one entry per move with name, sets, reps or duration_s only if said, and groups (every group it loads: pull, push, legs, core, other). Moves always go through a card where the user picks the heavy parts; do not guess heavy_groups then.",
    input_schema: inputSchema(logClassInputSchema),
  },
  {
    name: "set_band_kg",
    description:
      "Stage how many kg of assistance a pull-up band colour gives ('red band is 15 kg'). The colour is the colour word only. Nothing is saved until the user confirms.",
    input_schema: inputSchema(setBandKgInputSchema),
  },
  {
    name: "swap_exercise",
    description:
      "Stage replacing ONE exercise in the plan with another (nothing is saved; code asks the user to confirm). Use it only when the user asks to swap or replace an exercise ('swap face pulls for band pull-aparts', 'use leg press instead of hack squat from now on'), never right after you listed alternatives. exercise = what to replace, replacement = what to use; give each said (the user's words) and slug only when sure. Set scope only when the user said it: 'today' for only today or just this time, 'rest' for from now on or the rest of the plan. Set days only when said: 'this_day' for only that weekday, 'every_day' for all days. Set day only when the user named a session. If the replacement is not in the catalog, give replacement.new with name, type, muscle_group, and load_basis or equipment_slug only when sure; when unsure of the type use bodyweight_reps. Pass no numbers.",
    input_schema: inputSchema(swapExerciseInputSchema),
  },
];

export interface ToolExecution {
  toolResultContent: string;
  isError: boolean;
  staged?: StagedAction;
  /** Set for read tools: the code-formatted answer, used when the reply fails the number guard. */
  read?: { fallbackHtml: string | null };
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.length ? i.path.join(".") : "(input)"}: ${i.message}`)
    .join("; ");
}

function fromStage(result: StageResult): ToolExecution {
  if (!result.ok) return { toolResultContent: result.error, isError: true };
  return { toolResultContent: result.preview, isError: false, staged: result.action };
}

function fromRead(result: ReadResult): ToolExecution {
  return {
    toolResultContent: JSON.stringify(result.facts),
    isError: result.isError === true,
    read: { fallbackHtml: result.fallbackHtml },
  };
}

export async function executeTool(
  name: string,
  rawInput: unknown,
  backend: LoggingBackend,
): Promise<ToolExecution> {
  const invalid = (error: z.ZodError): ToolExecution => ({
    toolResultContent: `Invalid input for ${name}. Fix and call again. ${describeIssues(error)}`,
    isError: true,
  });
  switch (name) {
    case "get_session": {
      const p = getSessionInputSchema.safeParse(rawInput ?? {});
      if (!p.success) return invalid(p.error);
      return fromRead(await backend.getSession(p.data));
    }
    case "get_exercise_history": {
      const p = getExerciseHistoryInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromRead(await backend.getExerciseHistory(p.data));
    }
    case "get_alternatives": {
      const p = getAlternativesInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromRead(await backend.getAlternatives(p.data));
    }
    case "render_chart": {
      const p = renderChartInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromRead(await backend.renderChart(p.data));
    }
    case "show_exercise": {
      const p = showExerciseInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromRead(await backend.showExercise(p.data));
    }
    case "offer_review":
      return fromRead(await backend.offerReview());
    case "get_coach_facts": {
      const p = getCoachFactsInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromRead(await backend.getCoachFacts(p.data));
    }
    case "save_memory": {
      const p = saveMemoryInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageSaveMemory(p.data));
    }
    case "log_readiness": {
      const p = logReadinessInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageReadiness(p.data));
    }
    case "log_bodyweight": {
      const p = logBodyweightInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageBodyweight(p.data));
    }
    case "log_class": {
      const p = logClassInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageClass(p.data));
    }
    case "set_band_kg": {
      const p = setBandKgInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageBandKg(p.data));
    }
    case "log_sets": {
      const p = logSetsInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageLogSets(p.data));
    }
    case "edit_last_entry": {
      const p = editLastInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageEdit(p.data));
    }
    case "undo_last_entry": {
      const p = undoLastInputSchema.safeParse(rawInput ?? {});
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageUndoLast(p.data));
    }
    case "swap_exercise": {
      const p = swapExerciseInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageSwap(p.data));
    }
    case "skip_items": {
      const p = skipItemsInputSchema.safeParse(rawInput);
      if (!p.success) return invalid(p.error);
      return fromStage(await backend.stageSkip(p.data));
    }
    default:
      return { toolResultContent: `Unknown tool: ${name}`, isError: true };
  }
}
