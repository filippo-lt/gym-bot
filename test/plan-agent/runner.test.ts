/** The runner against a fake API client. No network; the "plan" it downloads is hand-made. */
import { describe, expect, it } from "vitest";
import {
  type AgentClient,
  type AgentState,
  type RunOptions,
  refusalReason,
  runPlanAgent,
  type StateStore,
} from "../../src/plan-agent/runner.js";
import { seedContext, seedRaw } from "./fixtures.js";

type Event = Record<string, unknown>;
const at = "2026-12-24T10:00:00Z";
const ev = (id: string, type: string, more: Event = {}): Event => ({
  id,
  type,
  processed_at: at,
  ...more,
});
const kickoff = ev("e1", "user.define_outcome");
const running = ev("e2", "session.status_running");
const tool = ev("e3", "agent.tool_use", { name: "bash" });
const graded = ev("e4", "span.outcome_evaluation_end", {
  iteration: 0,
  result: "satisfied",
  explanation: "ok",
});
const idle = (type = "end_turn") => ev("e9", "session.status_idle", { stop_reason: { type } });
const happy = [kickoff, running, tool, graded, idle()];

interface Script {
  /** One entry per stream connection: its events, then "end", "drop" or "hang". */
  streams: { events: Event[]; finish?: "end" | "drop" | "hang" }[];
  /** What events.list returns on each connection. */
  history?: Event[][];
  files?: Record<string, string>;
  status?: string;
}

function fake(script: Script) {
  const calls: { name: string; args: unknown[] }[] = [];
  const log = (name: string, ...args: unknown[]) => calls.push({ name, args });
  let connection = -1;
  let ids = 0;
  const files = script.files ?? { "plan.json": seedRaw, "rationale.md": "Hand-made." };
  const client: AgentClient = {
    beta: {
      agents: {
        create: async (p) => {
          log("agents.create", p);
          return { id: "agent_1", version: 1 };
        },
        update: async (id, p) => {
          log("agents.update", id, p);
          return { id, version: 2 };
        },
      },
      environments: {
        create: async (p) => {
          log("environments.create", p);
          return { id: "env_1" };
        },
        update: async (id) => ({ id }),
      },
      sessions: {
        create: async (p, o) => {
          log("sessions.create", p, o);
          return { id: "sesn_1" };
        },
        retrieve: async () => ({
          status: script.status ?? "idle",
          usage: {
            input_tokens: 10,
            output_tokens: 20,
            cache_read_input_tokens: 30,
            cache_creation: { ephemeral_5m_input_tokens: 40 },
            list_cost: { amount: "125", currency: "USD" },
          },
        }),
        events: {
          stream: async () => {
            const s = script.streams[++connection] ?? { events: [], finish: "drop" as const };
            return (async function* () {
              yield* s.events;
              if (s.finish === "drop") throw new Error("socket closed");
              if (s.finish === "hang") await new Promise(() => {});
            })();
          },
          list: async function* () {
            yield* script.history?.[connection] ?? [];
          },
          send: async (_id, p) => {
            log("send", p.events[0]?.type);
          },
        },
      },
      files: {
        upload: async () => ({ id: `file_${++ids}` }),
        list: async function* () {
          for (const name of Object.keys(files)) {
            yield { id: name, filename: name, created_at: at, downloadable: true };
          }
          yield { id: "evil", filename: "../../evil.sh", created_at: at, downloadable: true };
        },
        download: async (id) => {
          log("download", id);
          return new Response(files[id]);
        },
      },
    },
  };
  return { client, calls, named: (n: string) => calls.filter((c) => c.name === n) };
}

function memory(initial: AgentState = {}): StateStore {
  let state = initial;
  return {
    read: () => state,
    write: (s) => {
      state = s;
    },
  };
}

function options(client: AgentClient, more: Partial<RunOptions> = {}): RunOptions {
  let clock = 0;
  return {
    client,
    store: memory(),
    files: [{ name: "export.json", content: "{}" }],
    context: seedContext,
    synthetic: true,
    spend: true,
    allowRealData: false,
    now: () => clock++,
    // Resolves after pending stream events, then moves the clock.
    sleep: (ms, signal) =>
      new Promise((resolve) =>
        setImmediate(() => {
          if (!signal?.aborted) clock += ms;
          resolve();
        }),
      ),
    ...more,
  };
}

describe("runPlanAgent", () => {
  it("runs, downloads only the known files and checks them itself", async () => {
    const f = fake({ streams: [{ events: happy }] });
    const r = await runPlanAgent(options(f.client));
    expect(r.problems).toEqual([]);
    expect(r.check?.status).toBe("needs_review");
    expect(Object.keys(r.outputs).sort()).toEqual(["plan.json", "rationale.md"]);
    expect(f.named("download").map((c) => c.args[0])).not.toContain("evil");
    expect(f.named("send").map((c) => c.args[0])).toEqual(["user.define_outcome"]);
    expect(f.named("sessions.create")[0]?.args[0]).toMatchObject({
      agent: { type: "agent", id: "agent_1", version: 1 },
      budget: { type: "limit", max_list_cost: { amount: "300", currency: "USD" } },
      resources: [{ type: "file", file_id: "file_1", mount_path: "/plan-agent/export.json" }],
    });
    expect(f.named("sessions.create")[0]?.args[1]).toEqual({ maxRetries: 0 });
    expect(r.metrics).toMatchObject({
      tokens: { input: 10, output: 20, cache_read: 30, cache_write: 40 },
      list_cost: { amount_usd: 1.25, currency: "USD" },
      stop_reason: "end_turn",
      checker_status: "needs_review",
      model: "claude-opus-5-6",
      outcomes: [{ result: "satisfied" }],
    });
    expect(r.metrics.first_tool_use_ms).toBeGreaterThanOrEqual(r.metrics.first_running_ms ?? 0);
  });

  it.each(["drop", "end"] as const)(
    "reconnects after a stream %s without losing events",
    async (finish) => {
      const f = fake({
        streams: [{ events: [kickoff, running], finish }, { events: [] }],
        history: [[], happy],
      });
      const r = await runPlanAgent(options(f.client));
      expect(r.problems).toEqual([]);
      expect(r.metrics.outcomes).toHaveLength(1);
      // The task is sent once.
      expect(f.named("send")).toHaveLength(1);
    },
  );

  it("does not count an idle event from before the run started", async () => {
    const f = fake({
      streams: [{ events: happy }],
      history: [[ev("e0", "session.status_idle", { stop_reason: { type: "end_turn" } })]],
    });
    const r = await runPlanAgent(options(f.client));
    expect(r.metrics.outcomes).toHaveLength(1);
  });

  it.each(["budget_reached", "refusal", "retries_exhausted", "requires_action"])(
    "stops on %s and still reports",
    async (type) => {
      const f = fake({ streams: [{ events: [kickoff, running, idle(type)] }] });
      const r = await runPlanAgent(options(f.client));
      expect(r.metrics.stop_reason).toBe(type);
      expect(r.problems.length).toBeGreaterThan(0);
      expect(r.check?.status).toBe("needs_review");
    },
  );

  it("reports a terminated session", async () => {
    const f = fake({ streams: [{ events: [kickoff, ev("t", "session.status_terminated")] }] });
    const r = await runPlanAgent(options(f.client));
    expect(r.metrics.stop_reason).toBe("terminated");
  });

  it("interrupts at the time limit, even on a silent stream", async () => {
    const f = fake({ streams: [{ events: [kickoff, running], finish: "hang" }] });
    const r = await runPlanAgent(options(f.client, { wallClockMs: 1000 }));
    expect(r.metrics.stop_reason).toBe("wall_clock");
    expect(f.named("send").map((c) => c.args[0])).toEqual([
      "user.define_outcome",
      "user.interrupt",
    ]);
  });

  it("gives up after repeated connection failures and interrupts", async () => {
    const f = fake({ streams: [] });
    const r = await runPlanAgent(options(f.client));
    expect(r.metrics.stop_reason).toBe("connection_lost");
    expect(f.named("send").at(-1)?.args[0]).toBe("user.interrupt");
  });

  it("warns when the session still runs after the command gave up", async () => {
    const f = fake({ streams: [], status: "running" });
    const r = await runPlanAgent(options(f.client));
    expect(r.problems.join()).toContain("still runs");
  });

  it("reports a draft the grader did not accept", async () => {
    const rejected = { ...graded, result: "max_iterations_reached" };
    const f = fake({ streams: [{ events: [kickoff, running, rejected, idle()] }] });
    const r = await runPlanAgent(options(f.client));
    expect(r.problems.join()).toContain("max_iterations_reached");
  });

  it("reports a missing output", async () => {
    const f = fake({ streams: [{ events: happy }], files: { "rationale.md": "Hand-made." } });
    const r = await runPlanAgent(options(f.client));
    expect(r.missing).toEqual(["plan.json"]);
    expect(r.check).toBeNull();
    expect(r.metrics.checker_status).toBeNull();
    expect(r.problems).toContain("plan.json is missing");
  });

  it("reuses the agent, and updates it when the config changes", async () => {
    const store = memory();
    const f = fake({ streams: [{ events: happy }, { events: happy }, { events: happy }] });
    await runPlanAgent(options(f.client, { store }));
    await runPlanAgent(options(f.client, { store }));
    expect(f.named("agents.create")).toHaveLength(1);
    expect(f.named("agents.update")).toHaveLength(0);
    expect(f.named("environments.create")).toHaveLength(1);
    await runPlanAgent(options(f.client, { store, model: "claude-sonnet-5-6" }));
    expect(f.named("agents.create")).toHaveLength(1);
    expect(f.named("agents.update")[0]?.args).toMatchObject(["agent_1", { version: 1 }]);
    expect(store.read().agent?.version).toBe(2);
  });

  it("calls nothing without --spend, or with real data and no permission", async () => {
    for (const more of [{ spend: false }, { synthetic: false }]) {
      const f = fake({ streams: [] });
      await expect(runPlanAgent(options(f.client, more))).rejects.toThrow("Not started");
      expect(f.calls).toEqual([]);
    }
    const ok = { spend: true, synthetic: false, allowRealData: true, budgetUsd: 3 };
    expect(refusalReason(ok)).toBeNull();
    expect(refusalReason({ ...ok, budgetUsd: Number.NaN })).toContain("--budget");
  });
});
