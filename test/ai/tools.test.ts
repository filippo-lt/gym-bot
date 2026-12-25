import { describe, expect, it } from "vitest";
import { buildSystem } from "../../src/ai/prompt.js";
import { executeTool, READ_TOOLS, TOOLS } from "../../src/ai/tools.js";
import { fakeBackend, promptContext, promptStatic } from "./helpers.js";

describe("tool schemas", () => {
  it("has these tools, each a top-level object schema without $schema", () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      "get_session",
      "get_exercise_history",
      "get_alternatives",
      "render_chart",
      "show_exercise",
      "offer_review",
      "get_coach_facts",
      "log_sets",
      "edit_last_entry",
      "undo_last_entry",
      "skip_items",
      "save_memory",
      "log_readiness",
      "log_bodyweight",
      "log_class",
      "set_band_kg",
      "swap_exercise",
    ]);
    for (const t of TOOLS) {
      expect(t.input_schema.type).toBe("object");
      expect(t.input_schema).not.toHaveProperty("$schema");
      expect(t.description?.length).toBeGreaterThan(20);
    }
  });

  it("log_class tool schema has moves", () => {
    const t = TOOLS.find((x) => x.name === "log_class");
    expect(t?.input_schema.properties).toHaveProperty("moves");
    expect(t?.description).toContain("moves");
  });

  it("does not make defaulted fields required", () => {
    const log = TOOLS.find((t) => t.name === "log_sets");
    expect(log?.input_schema.required).toEqual(["exercise", "sets"]);
  });
});

describe("get_coach_facts", () => {
  it("needs pain; the exercise is optional", async () => {
    const t = TOOLS.find((x) => x.name === "get_coach_facts");
    expect(t?.input_schema.required).toEqual(["pain"]);
    expect(t?.input_schema.properties).toHaveProperty("exercise");
    expect(READ_TOOLS).toContain("get_coach_facts");
    const b = fakeBackend();
    expect((await executeTool("get_coach_facts", { pain: false }, b)).isError).toBe(false);
    const one = { exercise: { said: "rdl" }, pain: true };
    expect((await executeTool("get_coach_facts", one, b)).isError).toBe(false);
    expect((await executeTool("get_coach_facts", {}, b)).isError).toBe(true);
    expect(b.calls).toEqual(["coach:-:false", "coach:rdl:true"]);
  });

  it("is told apart from show_exercise in the prompt", () => {
    const rules = buildSystem(promptStatic, promptContext)[0]?.text ?? "";
    expect(rules).toContain("call get_coach_facts, not show_exercise");
    expect(rules).toContain("Never say a load");
    expect(rules).not.toContain("form or technique questions");
  });
});

describe("executeTool", () => {
  it("names the bad field in an error", async () => {
    const r = await executeTool("log_sets", { exercise: { said: "x" } }, fakeBackend());
    expect(r.isError).toBe(true);
    expect(r.toolResultContent).toContain("sets");
  });

  it("rejects unknown tools", async () => {
    const r = await executeTool("nope", {}, fakeBackend());
    expect(r.isError).toBe(true);
  });

  it("returns the staged action and preview", async () => {
    const r = await executeTool(
      "log_sets",
      { exercise: { said: "fp" }, sets: [{ reps: 15 }] },
      fakeBackend(),
    );
    expect(r.isError).toBe(false);
    expect(r.staged?.kind).toBe("clarify_exercise");
    expect(r.toolResultContent).toBe("staged fp");
  });

  it("surfaces backend errors as is_error", async () => {
    const r = await executeTool("undo_last_entry", {}, fakeBackend());
    expect(r).toMatchObject({ isError: true, toolResultContent: "nothing to undo" });
  });
});

describe("read tools", () => {
  it("get_session accepts no input, a day or a date, never both", async () => {
    const b = fakeBackend();
    expect((await executeTool("get_session", {}, b)).isError).toBe(false);
    expect((await executeTool("get_session", { day: "yesterday" }, b)).isError).toBe(false);
    expect((await executeTool("get_session", { date: "2026-10-26" }, b)).isError).toBe(false);
    const both = await executeTool("get_session", { day: "mon", date: "2026-10-26" }, b);
    expect(both.isError).toBe(true);
    expect(both.toolResultContent).toContain("either day or date");
    expect((await executeTool("get_session", { date: "26/10" }, b)).isError).toBe(true);
    expect((await executeTool("get_session", { day: "sat" }, b)).isError).toBe(false);
    expect((await executeTool("get_session", { day: "sun" }, b)).isError).toBe(false);
    expect((await executeTool("get_session", { day: "xyz" }, b)).isError).toBe(true);
  });

  it("returns the facts as JSON and the fallback separately", async () => {
    const r = await executeTool("get_session", {}, fakeBackend());
    expect(r.toolResultContent).toBe(JSON.stringify({ items: [] }));
    expect(r.read).toEqual({ fallbackHtml: "<b>Plan</b>" });
  });

  it("get_exercise_history validates last_n, period and plan_week", async () => {
    const b = fakeBackend();
    const ok = (input: unknown) => executeTool("get_exercise_history", input, b);
    expect((await ok({ exercise: { said: "squat" } })).isError).toBe(false);
    expect(
      (await ok({ exercise: { said: "squat" }, last_n: 10, period: "last_week" })).isError,
    ).toBe(false);
    expect((await ok({ exercise: { said: "squat" }, plan_week: 13 })).isError).toBe(false);
    expect((await ok({ exercise: { said: "squat" }, last_n: 11 })).isError).toBe(true);
    expect((await ok({ exercise: { said: "squat" }, last_n: 0 })).isError).toBe(true);
    expect((await ok({ exercise: { said: "squat" }, plan_week: 53 })).isError).toBe(true);
    expect((await ok({ exercise: { said: "squat" }, period: "next_week" })).isError).toBe(true);
    expect(
      (await ok({ exercise: { said: "squat" }, period: "this_week", plan_week: 2 })).isError,
    ).toBe(true);
    expect((await ok({})).isError).toBe(true);
    expect(b.calls).toEqual(["history:squat", "history:squat", "history:squat"]);
  });

  it("render_chart is a read tool and validates its input", async () => {
    expect(READ_TOOLS).toContain("render_chart");
    const b = fakeBackend();
    const run = (input: unknown) => executeTool("render_chart", input, b);
    expect((await run({ metric: "load", exercise: "squat" })).isError).toBe(false);
    expect((await run({ metric: "volume", weeks: 8 })).isError).toBe(false);
    expect((await run({ metric: "e1rm" })).isError).toBe(true);
    expect((await run({})).isError).toBe(true);
    expect((await run({ metric: "volume", weeks: 0 })).isError).toBe(true);
    expect((await run({ metric: "volume", weeks: 53 })).isError).toBe(true);
    expect((await run({ metric: "reps", exercise: "" })).isError).toBe(true);
    expect(b.calls).toEqual(["chart:load:squat", "chart:volume:-"]);
    expect((await run({ metric: "load", exercise: "squat" })).read).toEqual({
      fallbackHtml: "<b>Chart</b>",
    });
  });

  it("show_exercise is a read tool and validates its input", async () => {
    expect(READ_TOOLS).toContain("show_exercise");
    const b = fakeBackend();
    const ok = await executeTool("show_exercise", { exercise: { said: "dips" } }, b);
    expect(ok.isError).toBe(false);
    expect(ok.staged).toBeUndefined();
    const bad = await executeTool("show_exercise", { exercise: "dips" }, b);
    expect(bad.isError).toBe(true);
    expect(b.calls).toEqual(["show:dips"]);
  });

  it("get_alternatives caps want at 100 characters", async () => {
    const b = fakeBackend();
    const run = (want: string) =>
      executeTool("get_alternatives", { exercise: { said: "fp" }, want }, b);
    expect((await run("machine version")).isError).toBe(false);
    expect((await run("x".repeat(101))).isError).toBe(true);
  });

  it("get_alternatives takes busy and up to 5 option slugs", async () => {
    const b = fakeBackend();
    const run = (over: object) =>
      executeTool("get_alternatives", { exercise: { said: "fp" }, ...over }, b);
    expect((await run({ busy: true, options: ["a", "b", "c", "d", "e"] })).isError).toBe(false);
    expect((await run({ options: ["a", "b", "c", "d", "e", "f"] })).isError).toBe(true);
    expect((await run({ busy: "yes" })).isError).toBe(true);
  });
});

describe("save_memory", () => {
  it("stages a limitation or preference and rejects other kinds and long text", async () => {
    const b = fakeBackend();
    const r = await executeTool(
      "save_memory",
      { kind: "limitation", content: "left shoulder sensitive on dips" },
      b,
    );
    expect(r.isError).toBe(false);
    expect(r.staged).toEqual({
      kind: "save_memory",
      input: { kind: "limitation", content: "left shoulder sensitive on dips" },
    });
    expect((await executeTool("save_memory", { kind: "alias", content: "x" }, b)).isError).toBe(
      true,
    );
    expect(
      (await executeTool("save_memory", { kind: "preference", content: "x".repeat(201) }, b))
        .isError,
    ).toBe(true);
    expect(
      (await executeTool("save_memory", { kind: "preference", content: "  " }, b)).isError,
    ).toBe(true);
  });
});

describe("prompt rules", () => {
  const rules = buildSystem(promptStatic, promptContext)[0]?.text ?? "";
  it("covers the M4 behaviour", () => {
    expect(rules).toContain("only when the user names a day");
    expect(rules).toContain("get_exercise_history");
    expect(rules).toContain("Never convert units");
    expect(rules).toContain("Suggested loads come ONLY from the get_session result");
    expect(rules).toContain("Never compute, convert, round or adjust a load yourself");
    expect(rules).not.toContain("not available yet");
    expect(rules).toContain("log_readiness");
    expect(rules).toContain("log_bodyweight");
    expect(rules).toContain("log_class");
    expect(rules).toContain("set_band_kg");
    expect(rules).toContain("get_alternatives");
    expect(rules).toContain("show_exercise");
    expect(rules).toContain("NO sets, reps, loads");
    expect(rules).toContain("save_memory only when the user states a lasting");
    expect(rules).toContain("slept badly");
  });

  it("injects limitations and preferences into the dynamic block only", () => {
    const [stat, dyn] = buildSystem(promptStatic, {
      ...promptContext,
      memory: [
        { kind: "limitation", content: "right knee clicks on lunges" },
        { kind: "preference", content: "rings over bar for rows" },
      ],
    });
    expect(dyn?.text).toContain("- limitation: right knee clicks on lunges");
    expect(dyn?.text).toContain("- preference: rings over bar for rows");
    expect(stat?.text).not.toContain("right knee");
  });
});

describe("buildSystem", () => {
  it("caches the static block and keeps it byte-identical across contexts", () => {
    const a = buildSystem(promptStatic, promptContext);
    const b = buildSystem(promptStatic, {
      ...promptContext,
      todayLabel: "Wed",
      pending: { summary: "Squat 3x8", awaitingEdit: true },
      recent: [{ role: "user", text: "hello" }],
    });
    expect(a[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(a[0]).toEqual(b[0]);
    expect(a[1]?.text).not.toBe(b[1]?.text);
    expect(b[1]?.text).toContain("restate the full corrected set");
    expect(a[0]?.text).toContain("squat · Squat");
    expect(a[0]?.text).toContain(
      "When an unsaved request is pending, corrections restate it with log_sets; edit_last_entry and undo_last_entry act only on saved logs.",
    );
  });
});

describe("skip_items input", () => {
  const run = (input: unknown) => executeTool("skip_items", input, fakeBackend());

  it("stages an exercise or the whole session", async () => {
    const one = await run({ exercise: { said: "bulgarian" }, day: "mon" });
    expect(one.isError).toBe(true); // the fake backend has nothing to skip, but the input passed
    expect(one.toolResultContent).toBe("nothing to skip");
    expect((await run({ whole_session: true })).toolResultContent).toBe("nothing to skip");
  });

  it("needs exactly one of exercise or whole_session", async () => {
    for (const bad of [
      {},
      { whole_session: false },
      { exercise: { said: "x" }, whole_session: true },
      { whole_session: true, day: "sat" },
      { exercise: { said: "x" }, extra: 1 },
    ]) {
      const r = await run(bad);
      expect(r.toolResultContent, JSON.stringify(bad)).toContain("Invalid input for skip_items");
    }
  });
});

describe("swap_exercise input", () => {
  const base = { exercise: { said: "face pull" }, replacement: { said: "band pull-apart" } };
  const run = (input: unknown) => executeTool("swap_exercise", input, fakeBackend());

  it("stages through the backend with a minimal input", async () => {
    const backend = fakeBackend();
    await executeTool("swap_exercise", base, backend);
    expect(backend.calls).toEqual(["swap:face pull>band pull-apart"]);
  });

  it("accepts scope, days, day and a new exercise", async () => {
    const backend = fakeBackend();
    const r = await executeTool(
      "swap_exercise",
      {
        ...base,
        scope: "rest",
        days: "every_day",
        day: "mon",
        replacement: {
          said: "band pull-apart",
          new: { name: "Band pull-apart", type: "bodyweight_reps", muscle_group: "back" },
        },
      },
      backend,
    );
    // The fake backend refuses, but the input itself was valid and reached it.
    expect(r.toolResultContent).not.toContain("Invalid input");
    expect(backend.calls).toEqual(["swap:face pull>band pull-apart"]);
  });

  it("rejects unknown type, load_basis, scope and extra keys", async () => {
    const withNew = (n: Record<string, unknown>) => ({
      ...base,
      replacement: {
        said: "x",
        new: { name: "X", type: "bodyweight_reps", muscle_group: "back", ...n },
      },
    });
    for (const bad of [
      withNew({ type: "magic" }),
      withNew({ load_basis: "cloud" }),
      withNew({ muscle_group: "" }),
      { ...base, scope: "forever" },
      { ...base, extra: 1 },
    ]) {
      const r = await run(bad);
      expect(r.isError, JSON.stringify(bad)).toBe(true);
      expect(r.toolResultContent, JSON.stringify(bad)).toContain("Invalid input for swap_exercise");
    }
  });

  it("the prompt tells the model when to call it", () => {
    const rules = buildSystem(promptStatic, promptContext)[0]?.text ?? "";
    expect(rules).toContain("swap_exercise");
    expect(rules).toContain("never right after you listed alternatives");
  });
});
