/**
 * Runs one plan-drafting session of a Claude Managed Agent. The API client, clock and timers are
 * injected, so tests use fakes.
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
import type { AgentFile } from "./prepare.js";
import { MOUNT_DIR, RUBRIC, SYSTEM_PROMPT, TASK } from "./prompt.js";

export const DEFAULT_MODEL = "claude-opus-5-6";
export const DEFAULT_BUDGET_USD = 3;
export const DEFAULT_WALL_CLOCK_MS = 45 * 60_000;
export const OUTPUT_NAMES = ["plan.json", "rationale.md", "new-exercises.json"] as const;
export type OutputName = (typeof OUTPUT_NAMES)[number];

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
export interface AgentClient {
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

/** Why a run must not start, or null. */
export function refusalReason(o: {
  spend: boolean;
  allowRealData: boolean;
  synthetic: boolean;
  budgetUsd: number;
}): string | null {
  if (!(o.budgetUsd >= 0.01)) return "--budget must be a positive number of dollars.";
  if (!o.spend) {
    return [
      "Not started: add --spend to allow the cost.",
      `A run uploads the input files to Anthropic, creates or reuses an agent and an environment, and starts one session capped at $${o.budgetUsd} (list price).`,
      "The cap is checked before each model request, so the last request can go a little over it.",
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
  list_cost: { amount_usd: number; currency: string } | null;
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
}

export interface RunResult {
  sessionId: string;
  outputs: Partial<Record<OutputName, string>>;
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
  running: number | null;
  agentEvent: number | null;
  toolUse: number | null;
  outcomes: Metrics["outcomes"];
  usage: BetaManagedAgentsSessionUsage & { active_seconds?: number };
  errors: string[];
}

/** Follows the session to the end of its turn, reconnecting without losing events. */
async function follow(
  o: Required<Pick<RunOptions, "client" | "now" | "sleep" | "log" | "wallClockMs">>,
  sessionId: string,
  startedAt: number,
  watch: Watch,
): Promise<string> {
  const { client, now, sleep } = o;
  const events = client.beta.sessions.events;
  const seen = new Set<string>();
  let started = false;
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
    if (!event.id || !event.processed_at || seen.has(event.id)) return false;
    seen.add(event.id);
    const at = now() - startedAt;
    if (event.type === "user.define_outcome" || event.type === "session.status_running") {
      started = true;
    }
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
        if (!event.processed_at) continue;
        if (event.type === "user.define_outcome") kickoffSent = true;
        fresh = record(event) || fresh;
        // Only the latest state counts: a later "running" cancels an earlier idle.
        if (event.type === "session.status_running") ended = null;
        ended = terminal(event) ?? ended;
      }
      if (ended) return interruptedAt === null ? ended : "wall_clock";

      if (!kickoffSent) {
        await events.send(
          sessionId,
          {
            events: [
              {
                type: "user.define_outcome",
                description: TASK,
                rubric: { type: "text", content: RUBRIC },
                max_iterations: 3,
              },
            ],
          },
          NO_RETRY,
        );
        kickoffSent = true;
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

async function downloadOutputs(
  client: AgentClient,
  sessionId: string,
  sleep: NonNullable<RunOptions["sleep"]>,
  problems: string[],
): Promise<RunResult["outputs"]> {
  const found = new Map<OutputName, { id: string; created_at: string }>();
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
    if (found.has("plan.json") && found.has("rationale.md")) break;
  }
  const outputs: RunResult["outputs"] = {};
  for (const [name, file] of found) {
    try {
      const response = await client.beta.files.download(file.id, { betas: BETAS });
      outputs[name] = await response.text();
    } catch (e) {
      problems.push(`downloading ${name} failed: ${message(e)}`);
    }
  }
  return outputs;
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
        max_list_cost: { amount: String(Math.round(budgetUsd * 100)), currency: "USD" },
      },
    },
    NO_RETRY,
  );
  const createMs = now() - startedAt;
  log(`Session: ${sessionUrl(session.id)}`);

  const watch: Watch = {
    running: null,
    agentEvent: null,
    toolUse: null,
    outcomes: [],
    usage: {},
    errors: [],
  };
  const stopReason = await follow(
    { client, now, sleep, log, wallClockMs },
    session.id,
    startedAt,
    watch,
  );

  const problems = [...watch.errors];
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
  const outputs = await downloadOutputs(client, session.id, sleep, problems);
  const missing = (["plan.json", "rationale.md"] as const).filter((n) => outputs[n] === undefined);
  for (const name of missing) problems.push(`${name} is missing`);
  const check =
    outputs["plan.json"] === undefined
      ? null
      : checkDraft(outputs["plan.json"], context, outputs["new-exercises.json"]);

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

  return {
    sessionId: session.id,
    outputs,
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
      // The API gives minor units (cents) as a string.
      list_cost: cost ? { amount_usd: Number(cost.amount) / 100, currency: cost.currency } : null,
      active_seconds: usage.active_seconds ?? null,
      outcomes: watch.outcomes,
      model,
      stop_reason: stopReason,
      checker_status: check?.status ?? null,
    },
  };
}
