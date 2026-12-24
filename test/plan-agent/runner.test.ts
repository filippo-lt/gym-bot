/** The runner against a fake API client. No network; the "plan" it downloads is hand-made. */
import { describe, expect, it } from "vitest";
import { REVIEW_RESERVE_USD } from "../../src/plan-agent/coach-review.js";
import {
  type AgentClient,
  type AgentState,
  type RunOptions,
  refusalReason,
  reviewPlan,
  runPlanAgent,
  type StateStore,
} from "../../src/plan-agent/runner.js";
import { handMadeDraft, row, rowsOf, seedContext, seedRaw } from "./fixtures.js";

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

type Severity = "must" | "should" | "optional";
/** A made-up review with one finding per severity given. */
const review = (severities: Severity[], verdict = "use_with_changes") =>
  JSON.stringify({
    verdict,
    summary: "Made up.",
    findings: severities.map((severity) => ({
      severity,
      where: "Friday",
      problem: `a ${severity} problem`,
      change: "change it",
    })),
    keep: ["the warm-up"],
    questions: ["a", "b", "c", "d"],
  });

interface Script {
  /** One entry per stream connection: its events, then "end", "drop" or "hang". */
  streams: { events: Event[]; finish?: "end" | "drop" | "hang" }[];
  /** What events.list returns on each connection. */
  history?: Event[][];
  files?: Record<string, string>;
  /** Files listed once the revision message is sent. They get new ids. */
  revised?: Record<string, string>;
  /** The review call's answers: text, stop reason, or an Error to throw. */
  review?: { text?: string; stop?: string } | Error;
  /** The session send of this type throws this. */
  sendError?: { type: string; error: Error };
  status?: string;
}

function fake(script: Script) {
  const calls: { name: string; args: unknown[] }[] = [];
  const log = (name: string, ...args: unknown[]) => calls.push({ name, args });
  let connection = -1;
  let ids = 0;
  const files = script.files ?? { "plan.json": seedRaw, "rationale.md": "Hand-made." };
  let revising = false;
  const listed = () => ({
    ...Object.fromEntries(Object.entries(files).map(([n, c]) => [n, { id: n, content: c }])),
    ...(revising
      ? Object.fromEntries(
          Object.entries(script.revised ?? {}).map(([n, c]) => [n, { id: `v2/${n}`, content: c }]),
        )
      : {}),
  });
  const client: AgentClient = {
    messages: {
      stream: (params, o) => {
        log("messages.stream", params, o);
        const r = script.review ?? { text: review([]) };
        return {
          finalMessage: async () => {
            if (r instanceof Error) throw r;
            return {
              content: [{ type: "thinking" }, { type: "text", text: r.text ?? review([]) }],
              stop_reason: r.stop ?? "end_turn",
              usage: { input_tokens: 10_000, output_tokens: 2_000 },
            };
          },
        };
      },
    },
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
            const type = p.events[0]?.type;
            log("send", type, p.events[0]);
            if (type === "user.message") revising = true;
            if (script.sendError && type === script.sendError.type) throw script.sendError.error;
          },
        },
      },
      files: {
        upload: async () => ({ id: `file_${++ids}` }),
        list: async function* () {
          for (const [name, f] of Object.entries(listed())) {
            yield { id: f.id, filename: name, created_at: at, downloadable: true };
          }
          yield { id: "evil", filename: "../../evil.sh", created_at: at, downloadable: true };
        },
        download: async (id) => {
          log("download", id);
          return new Response(Object.values(listed()).find((f) => f.id === id)?.content);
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
      budget: { type: "limit", max_list_cost: { amount: "244", currency: "USD" } },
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

/** The second turn: the message, then work, then idle. */
const second = [
  ev("m1", "user.message"),
  ev("r2", "session.status_running"),
  ev("i2", "session.status_idle", { stop_reason: { type: "end_turn" } }),
];
const changedPlan = handMadeDraft((d) => {
  row(d, 1, "Monday", rowsOf(d, 1, "Monday")[0]?.exercise ?? "").note = "Changed.";
});
const revised = {
  "plan.json": changedPlan,
  "rationale.md": "Revised.",
  "coach-response.md": "Fixed.",
};
const withFindings = {
  streams: [{ events: happy }, { events: second }],
  review: { text: review(["must", "should", "optional"]) },
  revised,
};
const sent = (f: ReturnType<typeof fake>) => f.named("send").map((c) => c.args[0]);

describe("coach review", () => {
  it("reviews once and does not revise without a must or should finding", async () => {
    const f = fake({ streams: [{ events: happy }], review: { text: review(["optional"]) } });
    const r = await runPlanAgent(options(f.client));
    expect(r.problems).toEqual([]);
    expect(sent(f)).toEqual(["user.define_outcome"]);
    expect(f.named("send")[0]?.args[1]).toMatchObject({ max_iterations: 2 });
    expect(r.coach.revision).toBe("none");
    expect(r.coach.review?.questions).toEqual(["a", "b", "c"]);
    expect(r.firstDraft).toBeUndefined();
    const [params, o] = f.named("messages.stream")[0]?.args ?? [];
    expect(params).toMatchObject({
      model: "claude-opus-5-6",
      max_tokens: 16_000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium", format: { type: "json_schema" } },
    });
    expect(o).toMatchObject({ maxRetries: 0 });
    // 10k input at $4 and 2k output at $20 per million tokens.
    expect(r.metrics.review?.cost_usd).toBeCloseTo(0.08);
    expect(r.metrics.total_cost_usd).toBeCloseTo(1.33);
  });

  it("never sends the rationale or other added fields to the reviewer", async () => {
    const plan = JSON.parse(seedRaw);
    plan.rationale = "SECRET-TOP";
    plan.weeks[1].why = "SECRET-WEEK";
    plan.weeks[1].days.Monday[0].why = "SECRET-ROW";
    const proposals = JSON.stringify([{ plan_name: "Made up", reason: "SECRET-REASON" }]);
    const f = fake({
      streams: [{ events: happy }],
      files: {
        "plan.json": JSON.stringify(plan),
        "rationale.md": "SECRET-RATIONALE",
        "new-exercises.json": proposals,
      },
    });
    const feedback = [{ date: "2026-03-01", source: "coach", text: "Sets began at the maximum." }];
    const goals = { primary: "In the lifter's words", secondary: "", notes: "", feedback };
    await runPlanAgent(
      options(f.client, {
        files: [{ name: "export.json", content: JSON.stringify({ goals }) }],
      }),
    );
    const params = JSON.stringify(f.named("messages.stream")[0]?.args[0]);
    expect(params).toContain("In the lifter's words");
    expect(params).toContain("Sets began at the maximum.");
    expect(params).toContain("Made up");
    expect(params).toContain("longest_day_minutes");
    expect(params).not.toContain("SECRET");
  });

  it("revises once, uses the new files and keeps the first draft", async () => {
    const f = fake(withFindings);
    const r = await runPlanAgent(options(f.client));
    expect(r.problems).toEqual([]);
    expect(sent(f)).toEqual(["user.define_outcome", "user.message"]);
    const message = JSON.stringify(f.named("send")[1]?.args[1]);
    expect(message).toContain("a must problem");
    expect(message).toContain("a should problem");
    expect(message).not.toContain("a optional problem");
    expect(r.coach).toMatchObject({ revision: "used" });
    expect(r.coach.note).toContain("not reviewed again");
    expect(r.outputs).toEqual(revised);
    expect(r.firstDraft).toEqual({ "plan.json": seedRaw, "rationale.md": "Hand-made." });
    expect(f.named("messages.stream")).toHaveLength(1);
  });

  const lateIdle = ev("late", "session.status_idle", { stop_reason: { type: "end_turn" } });

  it.each(["drop", "end"] as const)(
    "in the second turn, after a stream %s, does not resend or end on a first-turn idle",
    async (finish) => {
      const f = fake({
        ...withFindings,
        // The second connection repeats the first idle; the third finds the whole second turn.
        streams: [{ events: happy }, { events: [idle()], finish }, { events: [] }],
        history: [[], happy, [...happy, lateIdle, ...second]],
      });
      const r = await runPlanAgent(options(f.client));
      expect(sent(f)).toEqual(["user.define_outcome", "user.message"]);
      expect(r.coach.revision).toBe("used");
      expect(r.problems).toEqual([]);
    },
  );

  it("waits for the work of a queued message, past a late idle of the first turn", async () => {
    const queued = { id: "m1", type: "user.message", processed_at: null };
    const work = ev("t2", "agent.tool_use", { name: "second-turn" });
    const f = fake({
      ...withFindings,
      streams: [
        { events: happy },
        { events: [], finish: "drop" },
        { events: [...second.slice(1, 2), work, ...second.slice(2)] },
      ],
      history: [[], happy, [...happy, lateIdle, queued]],
    });
    const lines: string[] = [];
    await runPlanAgent(options(f.client, { log: (l) => lines.push(l) }));
    expect(lines).toContain("tool: second-turn");
  });

  it("gives up on a second turn that never shows, and keeps the first draft", async () => {
    const f = fake({
      ...withFindings,
      streams: [{ events: happy }],
      history: [[], [...happy, lateIdle], [...happy, lateIdle]],
    });
    const r = await runPlanAgent(options(f.client));
    expect(sent(f)).toEqual(["user.define_outcome", "user.message", "user.interrupt"]);
    expect(r.metrics.revision_stop_reason).toBe("connection_lost");
    expect(r.coach.revision).toBe("rejected");
    expect(r.outputs["plan.json"]).toBe(seedRaw);
  });

  it("does not resend a message whose send failed", async () => {
    const f = fake({
      ...withFindings,
      streams: [{ events: happy }, { events: [] }],
      sendError: { type: "user.message", error: new Error("socket closed") },
    });
    const r = await runPlanAgent(options(f.client));
    expect(sent(f).filter((t) => t === "user.message")).toHaveLength(1);
    expect(r.outputs["plan.json"]).toBe(seedRaw);
  });

  it("returns the first draft when the message is refused", async () => {
    const error = Object.assign(new Error("budget reached"), { status: 400 });
    const f = fake({ ...withFindings, sendError: { type: "user.message", error } });
    const r = await runPlanAgent(options(f.client));
    expect(r.metrics.revision_stop_reason).toBe("api_error");
    expect(r.problems.join()).toContain("budget reached");
    expect(r.outputs["plan.json"]).toBe(seedRaw);
  });

  it.each([
    [
      "stopped by the budget",
      [...second.slice(0, 2), idle("budget_reached")].map((e, i) => ({ ...e, id: `b${i}` })),
      revised,
      "budget_reached",
    ],
    [
      "with new checker errors",
      second,
      { ...revised, "plan.json": handMadeDraft((d) => void d.weeks.pop()) },
      "checker errors",
    ],
    ["not JSON", second, { ...revised, "plan.json": "{not json" }, "not valid JSON"],
  ])("returns the first draft when the revision is %s", async (_name, events, files, why) => {
    const f = fake({
      ...withFindings,
      streams: [{ events: happy }, { events }],
      revised: files,
    });
    const r = await runPlanAgent(options(f.client));
    expect(r.coach.revision).toBe("rejected");
    expect(r.problems.join()).toContain(why);
    expect(r.outputs).toEqual({ "plan.json": seedRaw, "rationale.md": "Hand-made." });
    expect(r.check?.status).toBe("needs_review");
    expect(r.rejected?.["plan.json"]).toBe(files["plan.json"]);
    expect(r.coach.review?.findings).toHaveLength(3);
  });

  it("does not call a stale file list a revision", async () => {
    const f = fake({ ...withFindings, revised: {} });
    const r = await runPlanAgent(options(f.client));
    expect(r.coach.revision).toBe("rejected");
    expect(r.problems.join()).toContain("stale");
    expect(r.firstDraft).toBeUndefined();
  });

  it("leaves out a rationale that still describes the first draft", async () => {
    const { "rationale.md": _none, ...files } = revised;
    const r = await runPlanAgent(options(fake({ ...withFindings, revised: files }).client));
    expect(r.coach.revision).toBe("used");
    expect(r.outputs["rationale.md"]).toBeUndefined();
    expect(r.firstDraft?.["rationale.md"]).toBe("Hand-made.");
    expect(r.problems.join()).toContain("rationale.md was not rewritten");
  });

  it("keeps the answers when the plan was not changed", async () => {
    const f = fake({ ...withFindings, revised: { "coach-response.md": "Not needed." } });
    const r = await runPlanAgent(options(f.client));
    expect(r.coach.revision).toBe("rejected");
    expect(r.outputs["coach-response.md"]).toBe("Not needed.");
  });

  it.each([
    ["refused", { stop: "refusal" }, "refusal"],
    ["truncated", { stop: "max_tokens" }, "max_tokens"],
    ["not JSON", { text: "{" }, "No coach review"],
    ["of the wrong shape", { text: '{"verdict":"fine"}' }, "expected shape"],
    ["an API error", new Error("overloaded"), "overloaded"],
  ])("still returns the draft when the review is %s", async (_name, answer, why) => {
    const f = fake({ ...withFindings, review: answer });
    const r = await runPlanAgent(options(f.client));
    expect(r.problems.join()).toContain(why);
    expect(r.coach.review).toBeNull();
    expect(r.outputs["plan.json"]).toBe(seedRaw);
    expect(sent(f)).toEqual(["user.define_outcome"]);
    if (answer instanceof Error) expect(r.metrics.total_cost_usd).toBeNull();
  });

  it("skips a review that would cost more than reserved", async () => {
    const huge = { name: "summary.json", content: JSON.stringify("x".repeat(130_000)) };
    const f = fake({ streams: [{ events: happy }] });
    const r = await runPlanAgent(options(f.client, { files: [huge] }));
    expect(f.named("messages.stream")).toEqual([]);
    expect(r.problems.join()).toContain("too large");
    expect(r.metrics.review).toBeNull();
    expect(r.metrics.total_cost_usd).toBe(1.25);
  });

  it("does not review a run that stopped early", async () => {
    const f = fake({ streams: [{ events: [kickoff, running, idle("budget_reached")] }] });
    const r = await runPlanAgent(options(f.client));
    expect(f.named("messages.stream")).toEqual([]);
    expect(r.problems.join()).toContain("No coach review");
  });
});

describe("budget", () => {
  it("reserves the review and gives the session the rest", () => {
    expect(REVIEW_RESERVE_USD).toBe(0.56);
    const ok = { spend: true, synthetic: true, allowRealData: false };
    expect(refusalReason({ ...ok, budgetUsd: 1.06 })).toBeNull();
    expect(refusalReason({ ...ok, budgetUsd: Number.POSITIVE_INFINITY })).toContain("positive");
    expect(refusalReason({ ...ok, budgetUsd: 1.05 })).toContain("at least $1.06");
    expect(refusalReason({ ...ok, budgetUsd: 0.56, reviewOnly: true })).toBeNull();
    expect(refusalReason({ ...ok, budgetUsd: 0.55, reviewOnly: true })).toContain("at least");
    expect(refusalReason({ ...ok, spend: false, budgetUsd: 3 })).toContain("$2.44");
  });
});

describe("reviewPlan", () => {
  const input = { files: [], plan: seedRaw, check: null, synthetic: true, allowRealData: false };

  it("calls only the review", async () => {
    const f = fake({ streams: [] });
    const r = await reviewPlan({ ...input, client: f.client, spend: true });
    expect(r.review?.verdict).toBe("use_with_changes");
    expect(f.calls.map((c) => c.name)).toEqual(["messages.stream"]);
  });

  it("calls nothing without --spend, or with real data and no permission", async () => {
    for (const more of [{ spend: false }, { synthetic: false }]) {
      const f = fake({ streams: [] });
      const run = reviewPlan({ ...input, client: f.client, spend: true, ...more });
      await expect(run).rejects.toThrow("Not started");
      expect(f.calls).toEqual([]);
    }
  });
});
