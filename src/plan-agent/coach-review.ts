/**
 * One review of a drafted plan by a model with its own context: a Messages API call made by the
 * host. It never gets the writer's rationale, so it judges the draft freshly.
 */
import type { MessageStreamParams } from "@anthropic-ai/sdk/resources/messages/messages";
import { z } from "zod";
import { type CheckResult, DAY_KEYS, ROW_KEYS } from "./check-draft.js";
import { type AgentFile, compactPlan } from "./prepare.js";
import { REVIEW_SYSTEM } from "./prompt.js";

/** List price of claude-opus-5-6. Another `--model` is still counted at these prices. */
export const REVIEW_PRICE_USD_PER_MTOK = { input: 4, output: 20 };
export const REVIEW_MAX_TOKENS = 16_000;
/** A request estimated over this is not sent. */
export const REVIEW_MAX_INPUT_TOKENS = 60_000;
/** Low on purpose, so the estimate is high. */
const CHARS_PER_TOKEN = 2;

const usd = (input: number, output: number) =>
  (input * REVIEW_PRICE_USD_PER_MTOK.input + output * REVIEW_PRICE_USD_PER_MTOK.output) / 1e6;

/** The worst case of one review, taken from the budget before the session gets the rest. */
export const REVIEW_RESERVE_USD =
  // Rounded to a millionth first, or float noise adds a cent.
  Math.ceil(Math.round(usd(REVIEW_MAX_INPUT_TOKENS, REVIEW_MAX_TOKENS) * 1e6) / 1e4) / 100;

const VERDICTS = ["use", "use_with_changes", "redo"] as const;
const SEVERITIES = ["must", "should", "optional"] as const;

const ReviewSchema = z.object({
  verdict: z.enum(VERDICTS),
  summary: z.string(),
  findings: z.array(
    z.object({
      severity: z.enum(SEVERITIES),
      where: z.string(),
      problem: z.string(),
      change: z.string(),
    }),
  ),
  keep: z.array(z.string()),
  // Cut, not refused: a fourth question is no reason to lose a paid review.
  questions: z.array(z.string()).transform((q) => q.slice(0, 3)),
});
export type CoachReview = z.infer<typeof ReviewSchema>;

const text = { type: "string" };
const texts = { type: "array", items: text };
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
/** The same shape for the API, without keywords structured outputs do not take. */
export const REVIEW_JSON_SCHEMA = object({
  verdict: { type: "string", enum: VERDICTS },
  summary: text,
  findings: {
    type: "array",
    items: object({
      severity: { type: "string", enum: SEVERITIES },
      where: text,
      problem: text,
      change: text,
    }),
  },
  keep: texts,
  questions: texts,
});

/** The part of the SDK client the review uses. */
export interface ReviewClient {
  messages: {
    stream(
      params: MessageStreamParams,
      options: { maxRetries: 0; signal: AbortSignal },
    ): {
      finalMessage(): Promise<{
        content: { type: string }[];
        stop_reason: string | null;
        usage: {
          input_tokens: number;
          output_tokens: number;
          cache_creation_input_tokens?: number | null;
          cache_read_input_tokens?: number | null;
        };
      }>;
    };
  };
}

export interface ReviewInput {
  /** The prepared files; the review reads the goals, the summary and the last block from them. */
  files: AgentFile[];
  plan: string;
  newExercises?: string | undefined;
  check: CheckResult | null;
}

type Json = Record<string, unknown>;

function content({ files, plan, newExercises, check }: ReviewInput): string {
  const read = (name: string): Json | undefined => {
    const file = files.find((f) => f.name === name);
    return file && (JSON.parse(file.content) as Json);
  };
  const data = read("export.json");
  const last = (read("previous-plan.json")?.weeks as Json[] | undefined)?.[0];
  const draft = JSON.parse(plan) as Json & { weeks: Json[] };
  // Only plan fields go on: anything else the writer put in the file could argue its case.
  const rows = (list: unknown) =>
    (list as Json[]).map((r) =>
      Object.fromEntries(ROW_KEYS.flatMap((k) => (k in r ? [[k, r[k]]] : []))),
    );
  const weeks = draft.weeks.map((w) => ({
    week: w.week,
    phase: w.phase,
    days: Object.fromEntries(
      DAY_KEYS.flatMap((d) => {
        const list = (w.days as Json)[d];
        return list ? [[d, rows(list)]] : [];
      }),
    ),
  }));
  const proposed = newExercises
    ? (JSON.parse(newExercises) as Json[]).map(({ reason: _writer, ...p }) => p)
    : [];
  const stats = check && {
    hard_sets_per_week: check.stats.hard_sets_per_week,
    sets_per_muscle_group: check.stats.sets_per_muscle_group,
    timed_sets_per_muscle_group: check.stats.timed_sets_per_muscle_group,
    longest_day_minutes: check.stats.max_day_minutes,
  };
  const { title, start_date, duration_weeks } = draft;
  const sections: [string, unknown][] = [
    ["goals", data?.goals],
    ["constraints", data?.constraints],
    ["history_summary", read("summary.json")],
    ["last_block_week_1", last],
    ["new_exercises", proposed.length > 0 ? proposed : undefined],
    ["checker_stats", stats],
  ];
  return [
    ...sections.flatMap(([tag, value]) =>
      value ? [`<${tag}>\n${JSON.stringify(value)}\n</${tag}>`] : [],
    ),
    `<draft>\n${compactPlan({ title, start_date, duration_weeks, weeks })}</draft>`,
  ].join("\n");
}

export interface ReviewOutcome {
  review: CoachReview | null;
  /** Why there is no review. */
  problem: string | null;
  /** Null when no request was sent. `cost_usd` null: sent, but the cost is not known. */
  usage: {
    input_tokens: number | null;
    output_tokens: number | null;
    cost_usd: number | null;
  } | null;
}

/** Never throws: a failed review must not lose the draft. */
export async function coachReview(
  client: ReviewClient,
  model: string,
  input: ReviewInput,
  timeoutMs: number,
): Promise<ReviewOutcome> {
  let usage: ReviewOutcome["usage"] = null;
  const no = (why: string): ReviewOutcome => ({
    review: null,
    problem: `No coach review: ${why}`,
    usage,
  });
  try {
    if (timeoutMs <= 0) return no("the time limit was reached.");
    const request = content(input);
    const chars = REVIEW_SYSTEM.length + request.length + JSON.stringify(REVIEW_JSON_SCHEMA).length;
    if (chars / CHARS_PER_TOKEN > REVIEW_MAX_INPUT_TOKENS) {
      return no("the draft and history are too large for the money reserved.");
    }
    usage = { input_tokens: null, output_tokens: null, cost_usd: null };
    const stream = client.messages.stream(
      {
        model,
        max_tokens: REVIEW_MAX_TOKENS,
        system: REVIEW_SYSTEM,
        messages: [{ role: "user", content: request }],
        thinking: { type: "adaptive" },
        output_config: {
          effort: "medium",
          format: { type: "json_schema", schema: REVIEW_JSON_SCHEMA },
        },
      },
      // A retry would be paid again.
      { maxRetries: 0, signal: AbortSignal.timeout(timeoutMs) },
    );
    const message = await stream.finalMessage();
    const u = message.usage;
    const inputTokens =
      u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    usage = {
      input_tokens: inputTokens,
      output_tokens: u.output_tokens,
      cost_usd: usd(inputTokens, u.output_tokens),
    };
    if (message.stop_reason !== "end_turn") return no(`the model stopped: ${message.stop_reason}.`);
    const answer = message.content
      .map((b) => (b.type === "text" && "text" in b ? String(b.text) : ""))
      .join("");
    const parsed = ReviewSchema.safeParse(JSON.parse(answer));
    if (!parsed.success) return no("the answer does not have the expected shape.");
    return { review: parsed.data, problem: null, usage };
  } catch (e) {
    return no(e instanceof Error ? e.message : String(e));
  }
}

export function formatReview(r: CoachReview, note: string): string {
  const list = (title: string, items: string[]) =>
    items.length > 0 ? ["", `## ${title}`, "", ...items.map((i) => `- ${i}`)] : [];
  return [
    "# Coach review",
    "",
    `Verdict: ${r.verdict}`,
    note,
    "",
    r.summary,
    ...SEVERITIES.flatMap((s) =>
      list(
        s,
        r.findings
          .filter((f) => f.severity === s)
          .map((f) => `${f.where}: ${f.problem} Change: ${f.change}`),
      ),
    ),
    ...list("Keep", r.keep),
    ...list("Questions", r.questions),
    "",
  ].join("\n");
}
