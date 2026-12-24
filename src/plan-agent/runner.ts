/**
 * Runs one plan-drafting session of a Claude Managed Agent, then a coach review and at most one
 * revision in the same session. The API client, clock and timers are injected, so tests use fakes.
 */
import { createHash } from "node:crypto";
import { toFile } from "@anthropic-ai/sdk";
import type {
  AgentCreateParams,
  AgentUpdateParams,
} from "@anthropic-ai/sdk/resources/beta/agents/agents";
import type {
  EnvironmentCreateParams,
  EnvironmentUpdateParams,
} from "@anthropic-ai/sdk/resources/beta/environments/environments";
import type {
  BetaManagedAgentsSessionEvent,
  EventSendParams,
} from "@anthropic-ai/sdk/resources/beta/sessions/events";
import type {
  BetaManagedAgentsSessionUsage,
  SessionCreateParams,
} from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { type CheckContext, type CheckResult, checkDraft } from "./check-draft.js";
import {
  type CoachReview,
  coachReview,
  REVIEW_RESERVE_USD,
  type ReviewClient,
  type ReviewInput,
  type ReviewOutcome,
} from "./coach-review.js";
import type { AgentFile } from "./prepare.js";
import { MOUNT_DIR, RUBRIC, revisionMessage, SYSTEM_PROMPT, TASK } from "./prompt.js";

export const DEFAULT_MODEL = "claude-opus-5-6";
export const DEFAULT_BUDGET_USD = 3;
export const DEFAULT_WALL_CLOCK_MS = 45 * 60_000;
export const OUTPUT_NAMES = [
  "plan.json",
  "rationale.md",
  "new-exercises.json",
  "coach-response.md",
] as const;
export type OutputName = (typeof OUTPUT_NAMES)[number];
export type Outputs = Partial<Record<OutputName, string>>;

/** The smallest session cap worth starting, on top of the review reserve. */
export const MIN_SESSION_USD = 0.5;
const REVIEW_ONLY_TIMEOUT_MS = 10 * 60_000;

const BETAS = ["managed-agents-2026-04-01" as const];
/** A retried create or kickoff could start a second paid job, so the SDK must not repeat them. */
const NO_RETRY = { maxRetries: 0 } as const;
/** After the interrupt, how long to wait for the session to go idle. */
const INTERRUPT_GRACE_MS = 60_000;
/** Reconnects in a row that bring no new event before giving up. */
const MAX_IDLE_RECONNECTS = 8;
const MAX_OUTPUT_BYTES = 5_000_000;
const OUTPUT_LIST_TRIES = 5;

/** The part of the SDK client the runner uses. */
export interface AgentClient extends ReviewClient {
  beta: {
    agents: {
      create(params: AgentCreateParams): PromiseLike<{ id: string; version: number }>;
      update(id: string, params: AgentUpdateParams): PromiseLike<{ id: string; version: number }>;
    };
    environments: {
      create(params: EnvironmentCreateParams): PromiseLike<{ id: string }>;
      update(id: string, params: EnvironmentUpdateParams): PromiseLike<{ id: string }>;
    };
    sessions: {
      create(params: SessionCreateParams, options: typeof NO_RETRY): PromiseLike<{ id: string }>;
      retrieve(id: string): PromiseLike<{ status: string; usage?: BetaManagedAgentsSessionUsage }>;
      events: {
        stream(id: string): PromiseLike<AsyncIterable<unknown>>;
        list(id: string): AsyncIterable<unknown>;
        send(id: string, params: EventSendParams, options?: typeof NO_RETRY): PromiseLike<unknown>;
      };
    };
    files: {
      upload(params: { file: Awaited<ReturnType<typeof toFile>> }): PromiseLike<{ id: string }>;
      list(params: { scope_id: string; betas: typeof BETAS }): AsyncIterable<{
        id: string;
        filename: string;
        created_at: string;
        downloadable?: boolean;
        size_bytes?: number;
      }>;
      download(id: string, params: { betas: typeof BETAS }): PromiseLike<Response>;
    };
  };
}

export interface AgentState {
  agent?: { id: string; version: number; hash: string };
  environment?: { id: string; hash: string };
}

export interface StateStore {
  read(): AgentState;
  write(state: AgentState): void;
}

const hashOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

export function agentConfig(model: string) {
  return {
    name: "gymbot-plan-agent",
    model,
    system: SYSTEM_PROMPT,
    tools: [
      {
        type: "agent_toolset_20260401",
        default_config: { enabled: true, permission_policy: { type: "always_allow" } },
        configs: [
          { name: "web_fetch", enabled: false },
          { name: "web_search", enabled: false },
        ],
      },
    ],
  } satisfies AgentCreateParams;
}

export function environmentConfig() {
  return {
    name: "gymbot-plan-agent",
    config: {
      type: "cloud",
      networking: {
        type: "limited",
        allowed_hosts: [],
        allow_package_managers: false,
        allow_mcp_servers: false,
      },
    },
  } satisfies EnvironmentCreateParams;
}

export async function ensureAgent(client: AgentClient, store: StateStore, model: string) {
  const config = agentConfig(model);
  const hash = hashOf(config);
  const state = store.read();
  if (state.agent?.hash === hash) return state.agent;
  const saved = state.agent
    ? await client.beta.agents.update(state.agent.id, {
        ...config,
        version: state.agent.version,
      })
    : await client.beta.agents.create(config);
  const agent = { id: saved.id, version: saved.version, hash };
  store.write({ ...store.read(), agent });
  return agent;
}

export async function ensureEnvironment(client: AgentClient, store: StateStore) {
  const config = environmentConfig();
  const hash = hashOf(config);
  const state = store.read();
  if (state.environment?.hash === hash) return state.environment;
  const saved = state.environment
    ? await client.beta.environments.update(state.environment.id, config)
    : await client.beta.environments.create(config);
  const environment = { id: saved.id, hash };
  store.write({ ...store.read(), environment });
  return environment;
}

const cents = (usd: number) => Math.round(usd * 100);
/** What the session may cost: the budget less the money kept for the review. */
const sessionCents = (budgetUsd: number) => cents(budgetUsd) - cents(REVIEW_RESERVE_USD);

/** Why a paid command must not start, or null. */
export function refusalReason(o: {
  spend: boolean;
  allowRealData: boolean;
  synthetic: boolean;
  budgetUsd: number;
  /** `review`: no session, only the coach review. */
  reviewOnly?: boolean;
}): string | null {
  if (!(Number.isFinite(o.budgetUsd) && o.budgetUsd >= 0.01))
    return "--budget must be a positive number of dollars.";
  const need = o.reviewOnly ? REVIEW_RESERVE_USD : REVIEW_RESERVE_USD + MIN_SESSION_USD;
  if (cents(o.budgetUsd) < cents(need)) {
    return `--budget must be at least $${need.toFixed(2)}: the coach review reserves $${REVIEW_RESERVE_USD}.`;
  }
  if (!o.spend) {
    return [
      "Not started: add --spend to allow the cost.",
      o.reviewOnly
        ? `A review sends the goals, the history summary and the plan to Anthropic in one request (up to $${REVIEW_RESERVE_USD}, list price).`
        : [
            `A run uploads the input files to Anthropic, creates or reuses an agent and an environment, and starts one session capped at $${sessionCents(o.budgetUsd) / 100} (list price).`,
            `Then a coach review may cost up to $${REVIEW_RESERVE_USD}.`,
            "The session cap is checked before each model request, so the last request can go a little over it.",
          ].join("\n"),
    ].join("\n");
  }
  if (!o.synthetic && !o.allowRealData) {
    return [
      "Not started: this export is not marked synthetic.",
      "Anthropic keeps session transcripts and uploaded files until you delete them.",
      "Add --allow-real-data if you accept that.",
    ].join("\n");
  }
  return null;
}

/** `review`: the coach review alone, for a plan that already exists. Same guards as a run. */
export async function reviewPlan(
  o: ReviewInput & {
    client: ReviewClient;
    spend: boolean;
    allowRealData: boolean;
    synthetic: boolean;
    budgetUsd?: number;
    model?: string;
  },
): Promise<ReviewOutcome> {
  const budgetUsd = o.budgetUsd ?? DEFAULT_BUDGET_USD;
  const refusal = refusalReason({ ...o, budgetUsd, reviewOnly: true });
  if (refusal) throw new Error(refusal);
  return coachReview(o.client, o.model ?? DEFAULT_MODEL, o, REVIEW_ONLY_TIMEOUT_MS);
}

export interface Metrics {
  upload_ms: number | null;
  session_create_ms: number | null;
  /** The next three are counted from the session create call. */
  first_running_ms: number | null;
  first_agent_event_ms: number | null;
  first_tool_use_ms: number | null;
  total_ms: number;
  tokens: {
    input: number | null;
    output: number | null;
    cache_read: number | null;
    cache_write: number | null;
  };
  /** The session alone, both turns. */
  list_cost: { amount_usd: number; currency: string } | null;
  review: ReviewOutcome["usage"];
  /** Session and review. Null if one of them is not known. */
  total_cost_usd: number | null;
  revision_stop_reason: string | null;
  active_seconds: number | null;
  outcomes: { iteration: number; result: string; explanation: string }[];
  model: string;
  stop_reason: string;
  checker_status: CheckResult["status"] | null;
}

export interface RunOptions {
  client: AgentClient;
  store: StateStore;
  files: AgentFile[];
  context: CheckContext;
  synthetic: boolean;
  spend: boolean;
  allowRealData: boolean;
  budgetUsd?: number;
  model?: string;
  wallClockMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  log?: (line: string) => void;
  /** Called with the first draft before the review, so it can be saved at once. */
  onDraft?: (sessionId: string, outputs: Outputs) => void;
}

export interface RunResult {
  sessionId: string;
  /** The draft to use: the revised one only if it passed the checks below. */
  outputs: Outputs;
  coach: {
    review: CoachReview | null;
    revision: "none" | "used" | "rejected";
    note: string;
  };
  /** Set when a revision is used. */
  firstDraft?: Outputs;
  /** What a revision that was not used had written. */
  rejected?: Outputs;
  missing: OutputName[];
  /** The host's own check of the downloaded plan: this is the verdict. */
  check: CheckResult | null;
  metrics: Metrics;
  problems: string[];
}

export const sessionUrl = (id: string) =>
  `https://platform.claude.com/workspaces/default/agents/sessions/${id}`;

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function isPermanent(e: unknown): boolean {
  const status = (e as { status?: unknown }).status;
  return typeof status === "number" && status < 500 && ![408, 409, 429].includes(status);
}

interface Watch {
  /** Ids of the events already counted, over both turns. */
  seen: Set<string>;
  running: number | null;
  agentEvent: number | null;
  toolUse: number | null;
  outcomes: Metrics["outcomes"];
  usage: BetaManagedAgentsSessionUsage & { active_seconds?: number };
  errors: string[];
}

/**
 * Sends the message that starts a turn, once, and follows the session to the end of that turn,
 * reconnecting without losing events. An idle from an earlier turn never ends this one.
 */
async function follow(
  o: Required<Pick<RunOptions, "client" | "now" | "sleep" | "log" | "wallClockMs">>,
  sessionId: string,
  startedAt: number,
  watch: Watch,
  kickoff: EventSendParams["events"][number],
): Promise<string> {
  const { client, now, sleep } = o;
  const events = client.beta.sessions.events;
  const { seen } = watch;
  const earlier = new Set(seen);
  const firstTurn = kickoff.type === "user.define_outcome";
  let started = false;
  /** The kickoff is in the session, or a send was tried. It is never tried twice. */
  let kickoffSent = false;
  let interruptedAt: number | null = null;
  let quietReconnects = 0;
  const deadline = startedAt + o.wallClockMs;

  const interrupt = async () => {
    interruptedAt = now();
    try {
      await events.send(sessionId, { events: [{ type: "user.interrupt" }] });
    } catch (e) {
      watch.errors.push(`interrupt failed: ${message(e)}`);
    }
  };

  /** Records a new event. Returns true if it was new. */
  const record = (event: BetaManagedAgentsSessionEvent): boolean => {
    if (earlier.has(event.id)) return false;
    if (event.type === kickoff.type) {
      kickoffSent = true;
      started = true;
    }
    if (!event.id || !event.processed_at || seen.has(event.id)) return false;
    seen.add(event.id);
    const at = now() - startedAt;
    // In a later turn only a send or the message itself counts.
    if (event.type === "session.status_running" && (firstTurn || kickoffSent)) started = true;
    if (event.type === "session.status_running") watch.running ??= at;
    if (event.type.startsWith("agent.")) watch.agentEvent ??= at;
    if (event.type === "agent.tool_use") {
      watch.toolUse ??= at;
      o.log(`tool: ${event.name}`);
    }
    if (event.type === "span.outcome_evaluation_end") {
      watch.outcomes.push({
        iteration: event.iteration,
        result: event.result,
        explanation: event.explanation,
      });
      o.log(`grader: ${event.result}`);
    }
    if (event.type === "session.usage") watch.usage = event.usage;
    if (event.type === "session.error") watch.errors.push(event.error.message);
    return true;
  };

  /** The stop reason if this event ends the run. Also applied to events already seen. */
  const terminal = (event: BetaManagedAgentsSessionEvent): string | null => {
    if (earlier.has(event.id)) return null;
    if (event.type === "session.status_terminated") return "terminated";
    if (event.type === "session.status_idle" && started) return event.stop_reason.type;
    return null;
  };

  while (true) {
    let iterator: AsyncIterator<unknown> | undefined;
    let fresh = false;
    try {
      // Open the stream first, then read the history, so nothing falls between them.
      const stream = await events.stream(sessionId);
      iterator = stream[Symbol.asyncIterator]();
      let ended: string | null = null;
      for await (const raw of events.list(sessionId)) {
        const event = raw as BetaManagedAgentsSessionEvent;
        fresh = record(event) || fresh;
        // Nothing before this turn's own message can end it.
        if (event.type === kickoff.type) ended = null;
        if (!event.processed_at) continue;
        // Only the latest state counts: a later "running" cancels an earlier idle.
        if (event.type === "session.status_running") ended = null;
        ended = terminal(event) ?? ended;
      }
      if (ended) return interruptedAt === null ? ended : "wall_clock";

      if (!kickoffSent) {
        kickoffSent = true;
        await events.send(sessionId, { events: [kickoff] }, NO_RETRY);
      }

      // The handler keeps a failure of an abandoned read from going unhandled.
      const read = (from: AsyncIterator<unknown>) => {
        const next = from.next();
        next.catch(() => {});
        return next;
      };
      let pending = read(iterator);
      while (true) {
        const limit = interruptedAt === null ? deadline : interruptedAt + INTERRUPT_GRACE_MS;
        const left = limit - now();
        if (left <= 0) {
          if (interruptedAt !== null) return "wall_clock";
          o.log("Time limit reached: interrupting.");
          await interrupt();
          continue;
        }
        const timer = new AbortController();
        let next: IteratorResult<unknown> | null;
        try {
          next = await Promise.race([pending, sleep(left, timer.signal).then(() => null)]);
        } finally {
          timer.abort();
        }
        if (next === null) continue;
        if (next.done) break;
        const event = next.value as BetaManagedAgentsSessionEvent;
        fresh = record(event) || fresh;
        const reason = terminal(event);
        if (reason) return interruptedAt === null ? reason : "wall_clock";
        pending = read(iterator);
      }
      o.log("Stream ended early: reconnecting.");
    } catch (e) {
      if (isPermanent(e)) {
        watch.errors.push(message(e));
        await interrupt();
        return "api_error";
      }
      o.log(`Connection failed: ${message(e)}`);
    } finally {
      // Not awaited: a hung stream would never finish returning.
      void iterator?.return?.().catch(() => {});
    }
    quietReconnects = fresh ? 0 : quietReconnects + 1;
    if (quietReconnects > MAX_IDLE_RECONNECTS || now() > deadline + INTERRUPT_GRACE_MS) {
      await interrupt();
      return "connection_lost";
    }
    await sleep(Math.min(1000 * 2 ** quietReconnects, 30_000));
  }
}

type Listed = Partial<Record<OutputName, string>>;

/** The newest version of each output. Lists until `ready` says the new files are indexed. */
async function downloadOutputs(
  client: AgentClient,
  sessionId: string,
  sleep: NonNullable<RunOptions["sleep"]>,
  problems: string[],
  ready: (ids: Listed) => boolean,
): Promise<{ outputs: Outputs; ids: Listed }> {
  const found = new Map<OutputName, { id: string; created_at: string }>();
  const ids = (): Listed => Object.fromEntries([...found].map(([name, f]) => [name, f.id]));
  // Output files are indexed a few seconds after the session goes idle.
  for (let i = 0; i < OUTPUT_LIST_TRIES; i++) {
    await sleep(2000);
    try {
      for await (const file of client.beta.files.list({ scope_id: sessionId, betas: BETAS })) {
        const name = OUTPUT_NAMES.find((n) => n === file.filename.split("/").at(-1));
        if (!name || file.downloadable === false) continue;
        if ((file.size_bytes ?? 0) > MAX_OUTPUT_BYTES) {
          problems.push(`${name} is too large, not downloaded`);
          continue;
        }
        const previous = found.get(name);
        if (!previous || previous.created_at <= file.created_at) found.set(name, file);
      }
    } catch (e) {
      problems.push(`listing outputs failed: ${message(e)}`);
    }
    if (ready(ids())) break;
  }
  const outputs: Outputs = {};
  for (const [name, file] of found) {
    try {
      const response = await client.beta.files.download(file.id, { betas: BETAS });
      outputs[name] = await response.text();
    } catch (e) {
      problems.push(`downloading ${name} failed: ${message(e)}`);
    }
  }
  return { outputs, ids: ids() };
}

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** Why a revised draft must not replace the first one, or null. */
function rejection(
  stopReason: string,
  first: Outputs,
  firstCheck: CheckResult,
  revised: Outputs,
  check: CheckResult | null,
): string | null {
  if (stopReason !== "end_turn") return `The revision did not finish (${stopReason})`;
  if (!revised["plan.json"] || !check) return "The revision left no plan.json";
  if (!isJson(revised["plan.json"])) return "The revised plan.json is not valid JSON";
  if (revised["plan.json"] === first["plan.json"]) {
    return "No changed plan.json after the revision (not rewritten, or the file list is stale)";
  }
  const worse =
    check.status === "fail" &&
    (firstCheck.status !== "fail" || check.errors.length > firstCheck.errors.length);
  return worse ? "The revised plan has checker errors the first one did not have" : null;
}

export async function runPlanAgent(options: RunOptions): Promise<RunResult> {
  const budgetUsd = options.budgetUsd ?? DEFAULT_BUDGET_USD;
  const refusal = refusalReason({ ...options, budgetUsd });
  if (refusal) throw new Error(refusal);
  const {
    client,
    store,
    files,
    context,
    model = DEFAULT_MODEL,
    wallClockMs = DEFAULT_WALL_CLOCK_MS,
    now = Date.now,
    sleep = defaultSleep,
    log = () => {},
  } = options;

  const begin = now();
  const resources: NonNullable<SessionCreateParams["resources"]> = [];
  for (const f of files) {
    const file = await toFile(Buffer.from(f.content), f.name, { type: "text/plain" });
    const { id } = await client.beta.files.upload({ file });
    resources.push({ type: "file", file_id: id, mount_path: `${MOUNT_DIR}/${f.name}` });
  }
  const uploadMs = now() - begin;

  const environment = await ensureEnvironment(client, store);
  const agent = await ensureAgent(client, store, model);

  const startedAt = now();
  const session = await client.beta.sessions.create(
    {
      agent: { type: "agent", id: agent.id, version: agent.version },
      environment_id: environment.id,
      title: "Training plan draft",
      resources,
      budget: {
        type: "limit",
        max_list_cost: { amount: String(sessionCents(budgetUsd)), currency: "USD" },
      },
    },
    NO_RETRY,
  );
  const createMs = now() - startedAt;
  log(`Session: ${sessionUrl(session.id)}`);

  const watch: Watch = {
    seen: new Set(),
    running: null,
    agentEvent: null,
    toolUse: null,
    outcomes: [],
    usage: {},
    errors: [],
  };
  const turn = (kickoff: EventSendParams["events"][number]) =>
    follow({ client, now, sleep, log, wallClockMs }, session.id, startedAt, watch, kickoff);
  const timeLeft = () => startedAt + wallClockMs - now();

  const stopReason = await turn({
    type: "user.define_outcome",
    description: TASK,
    rubric: { type: "text", content: RUBRIC },
    max_iterations: 2,
  });

  const problems = watch.errors.splice(0);
  if (stopReason !== "end_turn") {
    problems.push(
      stopReason === "requires_action"
        ? "The session waits for an approval or a tool result, which this agent should never need."
        : `The run stopped early: ${stopReason}`,
    );
  }
  const verdict = watch.outcomes.at(-1);
  if (verdict && verdict.result !== "satisfied") {
    problems.push(`The grader did not accept the draft: ${verdict.result}`);
  }
  const first = await downloadOutputs(
    client,
    session.id,
    sleep,
    problems,
    (ids) => !!ids["plan.json"] && !!ids["rationale.md"],
  );
  let outputs = first.outputs;
  const missing = (["plan.json", "rationale.md"] as const).filter((n) => outputs[n] === undefined);
  for (const name of missing) problems.push(`${name} is missing`);
  const checked = (o: Outputs) =>
    o["plan.json"] === undefined
      ? null
      : checkDraft(o["plan.json"], context, o["new-exercises.json"]);
  let check = checked(outputs);
  try {
    options.onDraft?.(session.id, outputs);
  } catch (e) {
    problems.push(`saving the first draft failed: ${message(e)}`);
  }

  const coach: RunResult["coach"] = { review: null, revision: "none", note: "" };
  let reviewUsage: ReviewOutcome["usage"] = null;
  let revisionStop: string | null = null;
  let firstDraft: Outputs | undefined;
  let rejected: Outputs | undefined;

  const plan = outputs["plan.json"];
  if (plan !== undefined && check && stopReason === "end_turn" && isJson(plan)) {
    log("Coach review…");
    const reviewed = await coachReview(
      client,
      model,
      { files, plan, newExercises: outputs["new-exercises.json"], check },
      timeLeft(),
    );
    reviewUsage = reviewed.usage;
    coach.review = reviewed.review;
    if (reviewed.problem) problems.push(reviewed.problem);
    const findings = reviewed.review?.findings.filter((f) => f.severity !== "optional") ?? [];
    if (reviewed.review && findings.length === 0) {
      coach.note = "No must or should finding, so there was no revision.";
    } else if (reviewed.review && timeLeft() <= 0) {
      problems.push("No revision: the time limit was reached.");
      coach.note = "The findings are not fixed.";
    } else if (reviewed.review) {
      log(`Coach: ${reviewed.review.verdict}. One revision of ${findings.length} findings.`);
      try {
        revisionStop = await turn({
          type: "user.message",
          content: [{ type: "text", text: revisionMessage(findings, reviewed.review.keep) }],
        });
        problems.push(...watch.errors.splice(0));
        const next = await downloadOutputs(
          client,
          session.id,
          sleep,
          problems,
          // The listing still has the first files until the new ones are indexed.
          (ids) =>
            revisionStop !== "end_turn" ||
            (ids["plan.json"] !== first.ids["plan.json"] &&
              ids["rationale.md"] !== first.ids["rationale.md"] &&
              !!ids["coach-response.md"]),
        );
        const nextCheck = checked(next.outputs);
        const why = rejection(revisionStop, outputs, check, next.outputs, nextCheck);
        if (why) {
          problems.push(`${why}: the first draft is returned.`);
          coach.revision = "rejected";
          coach.note = "The revision was not used, so the findings are not fixed.";
          const answers = next.outputs["coach-response.md"];
          if (answers || next.outputs["plan.json"] !== plan) rejected = next.outputs;
          // With the plan unchanged, the answers say why.
          if (answers && next.outputs["plan.json"] === plan) {
            outputs = { ...outputs, "coach-response.md": answers };
          }
        } else {
          coach.revision = "used";
          coach.note = "The plan was revised once. The fixes were not reviewed again.";
          firstDraft = outputs;
          outputs = next.outputs;
          check = nextCheck;
          // A left-over new-exercises.json is fine: the check ran on this plan with it.
          if (outputs["rationale.md"] === firstDraft["rationale.md"]) {
            const { "rationale.md": _old, ...rest } = outputs;
            outputs = rest;
            problems.push("rationale.md was not rewritten for the revised plan, so it is left out");
          }
          if (!outputs["coach-response.md"]) problems.push("coach-response.md is missing");
        }
      } catch (e) {
        problems.push(`The revision failed: ${message(e)}. The first draft is returned.`);
        coach.note = "The findings are not fixed.";
      }
    }
  } else if (plan !== undefined) {
    problems.push("No coach review: the run did not end normally, or plan.json is not JSON.");
  }

  let usage = watch.usage;
  try {
    const latest = await client.beta.sessions.retrieve(session.id);
    usage = { ...usage, ...latest.usage };
    if (latest.status === "running") {
      problems.push(`The session still runs and costs money. Stop it: ${sessionUrl(session.id)}`);
    }
  } catch (e) {
    problems.push(
      `Could not read the final cost and status: ${message(e)}. Look at ${sessionUrl(session.id)}`,
    );
  }
  const writes = usage.cache_creation;
  const cost = usage.list_cost;
  // The API gives minor units (cents) as a string.
  const sessionUsd = cost ? Number(cost.amount) / 100 : null;
  const reviewUsd = reviewUsage ? reviewUsage.cost_usd : 0;

  return {
    sessionId: session.id,
    outputs,
    coach,
    ...(firstDraft ? { firstDraft } : {}),
    ...(rejected ? { rejected } : {}),
    missing,
    check,
    problems,
    metrics: {
      upload_ms: uploadMs,
      session_create_ms: createMs,
      first_running_ms: watch.running,
      first_agent_event_ms: watch.agentEvent,
      first_tool_use_ms: watch.toolUse,
      total_ms: now() - begin,
      tokens: {
        input: usage.input_tokens ?? null,
        output: usage.output_tokens ?? null,
        cache_read: usage.cache_read_input_tokens ?? null,
        cache_write: writes
          ? (writes.ephemeral_5m_input_tokens ?? 0) + (writes.ephemeral_1h_input_tokens ?? 0)
          : null,
      },
      list_cost:
        cost && sessionUsd !== null ? { amount_usd: sessionUsd, currency: cost.currency } : null,
      review: reviewUsage,
      total_cost_usd: sessionUsd === null || reviewUsd === null ? null : sessionUsd + reviewUsd,
      revision_stop_reason: revisionStop,
      active_seconds: usage.active_seconds ?? null,
      outcomes: watch.outcomes,
      model,
      stop_reason: stopReason,
      checker_status: check?.status ?? null,
    },
  };
}
