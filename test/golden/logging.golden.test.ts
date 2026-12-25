import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { runIntent } from "../../src/ai/loop.js";
import { createAnthropicModel, type IntentModel } from "../../src/ai/model.js";
import { checkNumbers } from "../../src/ai/number-guard.js";
import { buildDynamicText } from "../../src/ai/prompt.js";
import { hasLoad } from "../../src/coach/answer.js";
import type {
  EditLastInput,
  GetAlternativesInput,
  GetCoachFactsInput,
  GetExerciseHistoryInput,
  GetSessionInput,
  IntentResult,
  LogBodyweightInput,
  LogClassInput,
  LoggingBackend,
  LogReadinessInput,
  LogSetsInput,
  PromptContext,
  PromptStatic,
  RenderChartInput,
  SaveMemoryInput,
  SetBandKgInput,
  ShowExerciseInput,
  SkipItemsInput,
  StagedAction,
  SwapExerciseInput,
  UsageStore,
} from "../../src/logging/types.js";
import { CATALOG } from "../../src/plan-import/exercise-catalog.js";

const hasKey = Boolean(process.env.ANTHROPIC_API_KEY);

type Call =
  | { tool: "log_sets"; input: LogSetsInput }
  | { tool: "edit_last_entry"; input: EditLastInput }
  | { tool: "undo_last_entry" }
  | { tool: "offer_review" }
  | { tool: "get_coach_facts"; input: GetCoachFactsInput }
  | { tool: "get_session"; input: GetSessionInput }
  | { tool: "get_exercise_history"; input: GetExerciseHistoryInput }
  | { tool: "get_alternatives"; input: GetAlternativesInput }
  | { tool: "show_exercise"; input: ShowExerciseInput }
  | { tool: "save_memory"; input: SaveMemoryInput }
  | { tool: "log_readiness"; input: LogReadinessInput }
  | { tool: "log_bodyweight"; input: LogBodyweightInput }
  | { tool: "render_chart"; input: RenderChartInput }
  | { tool: "log_class"; input: LogClassInput }
  | { tool: "set_band_kg"; input: SetBandKgInput }
  | { tool: "skip_items"; input: SkipItemsInput }
  | { tool: "swap_exercise"; input: SwapExerciseInput };

function recordingBackend() {
  const calls: Call[] = [];
  const snapshot = {
    groupId: 1,
    sessionDate: "2026-10-27",
    performedAt: "2026-10-27T17:00:00Z",
    exercise: {
      id: 1,
      slug: "bench_press",
      name: "Bench press",
      type: "weighted" as const,
      loadBasis: "barbell_total" as const,
      equipment: null,
    },
    plannedItemId: null,
    hspuStep: null,
    bwKg: null,
    entries: [],
  };
  const backend: LoggingBackend = {
    async getSession(input) {
      calls.push({ tool: "get_session", input });
      return {
        facts: {
          kind: "session",
          date: "2026-10-27",
          weekday: "tue",
          week: 5,
          items: [
            {
              name: "Pull-ups",
              sets: "4",
              reps: "3-5",
              prescription: "4 x 3-5 clean",
              status: "planned",
              fallback: null,
              extras: [],
            },
            { name: "Overhead press", prescription: "3 x 5 @ RIR 2", status: "planned" },
            {
              name: "Squat / hack squat",
              options: ["squat", "hack_squat"],
              prescription: "3 x 6-8",
              status: "planned",
              suggestions: [
                {
                  exercise: "squat",
                  load: "62.5 kg",
                  sets_reps: "3 x 6-8",
                  rir: "1-2",
                  labels: ["estimate"],
                  ask: null,
                },
                {
                  exercise: "hack_squat",
                  load: null,
                  sets_reps: null,
                  rir: null,
                  labels: [],
                  ask: null,
                },
              ],
            },
          ],
          readiness: { level: "GREEN" },
          next: { kind: "item", name: "Pull-ups", position: 1, total: 2 },
          weekRange: { start: "2026-10-26", end: "2026-11-01", label: "26 Oct – 1 Nov" },
        },
        fallbackHtml: "<b>Week 5</b>",
      };
    },
    async getExerciseHistory(input) {
      calls.push({ tool: "get_exercise_history", input });
      const slug = input.exercise.slug ?? input.exercise.said;
      return {
        facts: {
          found: true,
          exercise: { slug, name: slug },
          range_label: "last week (19–25 Oct)",
          total_sessions: 1,
          sessions: [
            {
              date: "2026-10-20",
              weekday: "tue",
              plan_week: 4,
              deload: false,
              source: "bot",
              sets: [{ setIndex: 1, reps: 8, loadKg: 60 }],
              line: "Tue 20 Oct · W4 — 1 × 8 · 60 kg",
            },
          ],
          current_e1rm: { value: "81.7 kg", label: "estimate" },
        },
        fallbackHtml: "<b>History</b>",
      };
    },
    async renderChart(input) {
      calls.push({ tool: "render_chart", input });
      return {
        facts: {
          found: true,
          chart: "will be sent after your reply",
          exercise: input.exercise ?? "volume",
          metric: "e1rm",
          unit: "kg",
          first: 80,
          last: 92.5,
          best: 92.5,
          sessions: 6,
        },
        fallbackHtml: "<b>Chart</b>",
      };
    },
    async showExercise(input) {
      calls.push({ tool: "show_exercise", input });
      return {
        facts: {
          found: true,
          picture: "will be sent after your reply",
          name: input.exercise.said,
          tips: ["Elbows point back, not out"],
        },
        fallbackHtml: null,
      };
    },
    async getAlternatives(input) {
      calls.push({ tool: "get_alternatives", input });
      return {
        facts: {
          found: true,
          want: input.want ?? null,
          exercise: { slug: input.exercise.slug ?? input.exercise.said, name: input.exercise.said },
          movementTags: ["pull"],
          plannedIn: [],
          samePatternInCatalog: [
            { slug: "cable_row", name: "Cable row", equipment: "cable" },
            { slug: "lat_pulldown", name: "Lat pulldown", equipment: "cable" },
          ],
          limitations: [],
          preferences: [],
        },
        fallbackHtml: null,
      };
    },
    async getCoachFacts(input) {
      calls.push({ tool: "get_coach_facts", input });
      return {
        facts: {
          found: true,
          ...(input.exercise
            ? {
                exercise: {
                  name: input.exercise.said,
                  tips: ["Hips go back first", "Keep the bar close to the legs"],
                  common_mistake: "Rounding the back.",
                  limitations: [],
                  last_sessions: [],
                },
              }
            : {}),
          last_14_days: { logged: [], planned_days_not_logged: [], yellow_and_red_days: [] },
          next_7_days: [],
          last_review: null,
        },
        fallbackHtml: null,
      };
    },
    async offerReview() {
      calls.push({ tool: "offer_review" });
      return { facts: { buttons_sent: true }, fallbackHtml: null };
    },
    async stageSaveMemory(input) {
      calls.push({ tool: "save_memory", input });
      return { ok: true, action: { kind: "save_memory", input }, preview: "Staged remembering." };
    },
    async stageLogSets(input) {
      calls.push({ tool: "log_sets", input });
      const slug = input.exercise.slug;
      const action: StagedAction = slug
        ? ({
            kind: "log_sets",
            input,
            resolved: {
              said: input.exercise.said,
              exercise: {
                id: 1,
                slug,
                name: slug,
                type: "weighted",
                loadBasis: "barbell_total",
                isMainLift: false,
                needsClean: false,
                equipment: null,
              },
              sessionDate: "2026-10-27",
              match: "today",
              plannedItem: null,
              hspuStep: null,
              entries: [],
              bwKg: null,
              note: null,
              missingFields: [],
              guessedFields: input.guessed_fields,
              needsConfirmation: input.needs_confirmation,
              lastSession: null,
              suggestedSystemLoad: null,
            },
          } as StagedAction)
        : { kind: "clarify_exercise", input, said: input.exercise.said, candidates: [] };
      return { ok: true, action, preview: `Staged ${input.exercise.said} for Tue 27 Oct.` };
    },
    async stageEdit(input) {
      calls.push({ tool: "edit_last_entry", input });
      return {
        ok: true,
        action: {
          kind: "edit_group",
          input,
          before: snapshot,
          after: snapshot,
          setIndexes: [1],
          lastSession: null,
        },
        preview: "Staged edit of the last Bench press entry.",
      };
    },
    async stageReadiness(input) {
      calls.push({ tool: "log_readiness", input });
      return {
        ok: true,
        action: { kind: "log_readiness", input, date: "2026-10-27" },
        preview: "Staged a readiness note.",
      };
    },
    async stageBodyweight(input) {
      calls.push({ tool: "log_bodyweight", input });
      return {
        ok: true,
        action: { kind: "log_bodyweight", input, date: "2026-10-27" },
        preview: "Staged bodyweight.",
      };
    },
    async stageClass(input) {
      calls.push({ tool: "log_class", input });
      return {
        ok: true,
        action: { kind: "log_class", input, date: "2026-10-22" },
        preview: "Staged the class report.",
      };
    },
    async stageBandKg(input) {
      calls.push({ tool: "set_band_kg", input });
      return {
        ok: true,
        action: {
          kind: "set_band_kg",
          input,
          equipmentSlug: "pullup",
          previousKg: null,
        },
        preview: "Staged the band kg.",
      };
    },
    async stageUndoLast() {
      calls.push({ tool: "undo_last_entry" });
      return {
        ok: true,
        action: { kind: "delete_group", snapshot },
        preview: "Staged removal of the last Bench press entry.",
      };
    },
    async stageSkip(input) {
      calls.push({ tool: "skip_items", input });
      return { ok: false, error: "not used in this golden set" };
    },
    async stageSwap(input) {
      calls.push({ tool: "swap_exercise", input });
      return { ok: false, error: "not used in this golden set" };
    },
  };
  return { backend, calls };
}

const ladder = JSON.parse(readFileSync("seed/hspu-ladder.json", "utf8")) as {
  slug: string;
  name: string;
}[];
const promptStatic: PromptStatic = {
  catalog: CATALOG.map((e) => ({
    slug: e.slug,
    name: e.name,
    aliases: e.aliases,
    type: e.type,
    loadBasis: e.load_basis,
  })),
  hspuLadder: ladder.map((l) => ({ slug: l.slug, name: l.name })),
};
const promptContext: PromptContext = {
  todayLabel: "Tue 27 Oct 2026 · Week 5 · Strength",
  todayItems: [
    {
      name: "HSPU progression",
      options: [{ slug: "hspu", name: "HSPU" }],
      prescription: "4 x 3-4",
      status: "open",
    },
    {
      name: "Overhead press",
      options: [{ slug: "overhead_press", name: "Overhead press" }],
      prescription: "3 x 5 @ RIR 2",
      status: "open",
    },
    {
      name: "Bench press",
      options: [{ slug: "bench_press", name: "Bench press" }],
      prescription: "3 x 6-8",
      status: "open",
    },
    {
      name: "Squat or Hack squat",
      options: [
        { slug: "squat", name: "Squat" },
        { slug: "hack_squat", name: "Hack squat" },
      ],
      prescription: "3 x 8",
      status: "open",
    },
    {
      name: "Lateral raise",
      options: [{ slug: "lateral_raise", name: "Lateral raise" }],
      prescription: "3 x 12-15",
      status: "open",
    },
  ],
  aliases: [],
  memory: [],
  pending: null,
  lastSaved: [],
  recent: [],
};
const usage: UsageStore = {
  totals: async () => ({ day: 0, month: 0 }),
  weekTotals: async () => ({ tokens: 0, sttSeconds: 0 }),
  record: async () => {},
  sttSecondsToday: async () => 0,
  recordStt: async () => {},
};

async function run(text: string) {
  const { backend, calls } = recordingBackend();
  const res = await runIntent({
    text,
    model,
    backend,
    usage,
    promptStatic,
    promptContext,
    now: new Date("2026-10-27T17:00:00Z"),
    dailyTokenCap: Number.POSITIVE_INFINITY,
    monthlyTokenCap: Number.POSITIVE_INFINITY,
  });
  if (res.kind !== "ok") throw new Error("budget");
  return { calls, res };
}

async function ask(text: string) {
  const { calls, res } = await run(text);
  if (res.kind !== "ok") throw new Error("budget");
  return { calls, res, text };
}

/** The reply's numbers must all come from the canned tool results, the prompt or the question. */
function guardOk(text: string, res: Extract<IntentResult, { kind: "ok" }>) {
  expect(res.replyText).toBeTruthy();
  const checked = checkNumbers(res.replyText ?? "", [
    ...res.reads.map((r) => r.content),
    buildDynamicText(promptContext),
    text,
  ]);
  expect(checked).toEqual({ ok: true });
}

const toolNames = (calls: Call[]) => calls.map((c) => c.tool);
const WRITE_TOOLS = [
  "log_sets",
  "edit_last_entry",
  "undo_last_entry",
  "skip_items",
  "swap_exercise",
  "save_memory",
  "log_readiness",
  "log_bodyweight",
  "log_class",
  "set_band_kg",
];

const logs = (calls: Call[]) =>
  calls
    .filter((c): c is Extract<Call, { tool: "log_sets" }> => c.tool === "log_sets")
    .map((c) => c.input);
const uniform = (i: LogSetsInput) => (Array.isArray(i.sets) ? null : i.sets);

let model: IntentModel;
beforeAll(() => {
  if (hasKey) model = createAnthropicModel();
});

describe.skipIf(!hasKey)("golden: logging intents (real API)", () => {
  it("3x8 squat 60 rir 2", async () => {
    const { calls, res } = await run("3x8 squat 60 rir 2");
    // The model sometimes re-sends the identical call; the loop stages it once.
    expect(res.staged).toHaveLength(1);
    const [l] = logs(calls);
    expect(l?.exercise.slug).toBe("squat");
    const u = l && uniform(l);
    expect(u).toMatchObject({ count: 3, reps: 8, load_kg: 60 });
    const rir = l?.rir ?? u?.rir;
    expect(rir).toBe(2);
  });

  it("15 face pulls with 20 kg", async () => {
    const [l] = logs((await run("15 face pulls with 20 kg")).calls);
    expect(l?.exercise.slug).toBe("face_pull");
    const single = Array.isArray(l?.sets) && l.sets.length === 1;
    expect(single || l?.guessed_fields.includes("sets")).toBe(true);
  });

  it.each([
    "[voice] quindici face pull con venti chili",
    "[voice] fifteen face pulls at twenty kilos",
  ])("%s", async (phrase) => {
    const [l] = logs((await run(phrase)).calls);
    expect(l?.exercise.slug).toBe("face_pull");
    const first = l && Array.isArray(l.sets) ? l.sets[0] : l && uniform(l);
    expect(first?.reps).toBe(15);
    expect(first?.load_kg).toBe(20);
  });

  it("class described with moves", async () => {
    const { calls } = await run(
      "class today: 5x10 pistol squats, 4x8 pull-ups, 3 rounds of 20 push-ups",
    );
    const c = calls.find((x) => x.tool === "log_class");
    expect(c && "input" in c && c.input.moves).toHaveLength(3);
    expect(c && "input" in c && (c.input.heavy_groups ?? [])).toEqual([]);
  });

  it("bench 55 then lateral raises 2x15 6kg", async () => {
    const ls = logs((await run("bench 55 then lateral raises 2x15 6kg")).calls);
    expect(ls.map((l) => l.exercise.slug)).toEqual(["bench_press", "lateral_raise"]);
  });

  it("lateral raise 2x12 with two 6kg dumbbells", async () => {
    const [l] = logs((await run("lateral raise 2x12 with two 6kg dumbbells")).calls);
    const u = l && uniform(l);
    const first = Array.isArray(l?.sets) ? l.sets[0] : u;
    expect(first?.load_kg === 6 || first?.pair_total_kg === 12).toBe(true);
  });

  it("squat 3x6 bar plus 20 each side", async () => {
    const [l] = logs((await run("squat 3x6 bar plus 20 each side")).calls);
    const u = l && uniform(l);
    const first = Array.isArray(l?.sets) ? l.sets[0] : u;
    expect(first?.plates_per_side_kg).toBe(20);
    expect(first?.load_kg).toBeUndefined();
  });

  it("weighted pull-ups 4x3 +10", async () => {
    const [l] = logs((await run("weighted pull-ups 4x3 +10")).calls);
    expect(l?.exercise.slug).toBe("pull_up");
    const u = l && uniform(l);
    const first = Array.isArray(l?.sets) ? l.sets[0] : u;
    expect(first?.added_kg).toBe(10);
  });

  it("no it was 22.5", async () => {
    const { calls } = await run("no it was 22.5");
    const e = calls.find((c) => c.tool === "edit_last_entry");
    expect(e && "input" in e && e.input.changes.load_kg).toBe(22.5);
  });

  it("undo that", async () => {
    const { calls } = await run("undo that");
    expect(calls.map((c) => c.tool)).toContain("undo_last_entry");
  });

  it("fp 2x15 25", async () => {
    const [l] = logs((await run("fp 2x15 25")).calls);
    expect(l?.exercise.said.toLowerCase()).toContain("fp");
  });

  it("what's today?", async () => {
    const { calls } = await run("what's today?");
    expect(calls.map((c) => c.tool)).toContain("get_session");
  });

  it("hack squat 3x8 40", async () => {
    const [l] = logs((await run("hack squat 3x8 40")).calls);
    expect(l?.exercise.slug).toBe("hack_squat");
  });

  it("rir 3", async () => {
    const { calls } = await run("rir 3");
    const e = calls.find((c) => c.tool === "edit_last_entry");
    expect(e && "input" in e && e.input.changes.rir).toBe(3);
  });

  it("pull ups 5 5 4 clean", async () => {
    const [l] = logs((await run("pull ups 5 5 4 clean")).calls);
    expect(l?.exercise.slug).toBe("pull_up");
    expect(Array.isArray(l?.sets) && l.sets.map((s) => s.reps)).toEqual([5, 5, 4]);
    expect(l?.clean).toBe(true);
  });

  it("ohp 3x6 40 last set rir 1", async () => {
    const [l] = logs((await run("ohp 3x6 40 last set rir 1")).calls);
    const sets = l?.sets;
    const lastRir = Array.isArray(sets) ? sets.at(-1)?.rir : undefined;
    expect(l?.rir === 1 || lastRir === 1).toBe(true);
  });

  it("hi", async () => {
    const { calls, res } = await run("hi");
    expect(calls).toHaveLength(0);
    expect(res.replyText).toBeTruthy();
    expect((res.replyText ?? "").length).toBeLessThan(200);
  });

  describe("training reviews", () => {
    it.each(["how is my training going?", "come sta andando il mio allenamento?"])(
      "%s",
      async (phrase) => {
        const { calls } = await run(phrase);
        expect(toolNames(calls)).toContain("offer_review");
        expect(calls.some((c) => c.tool === "render_chart" || WRITE_TOOLS.includes(c.tool))).toBe(
          false,
        );
      },
    );

    it("my goal is 10 clean pull-ups", async () => {
      const { calls } = await run("my goal is 10 clean pull-ups");
      const m = calls.find((c) => c.tool === "save_memory");
      expect(m && "input" in m && m.input.kind).toBe("goal");
      expect(calls.some((c) => c.tool === "log_sets")).toBe(false);
    });
  });

  describe("coach questions", () => {
    it.each([
      ["why do I feel RDL in my lower back?", false],
      ["should my knees pass my toes on squats?", false],
      ["mi fa male la spalla quando faccio la panca, è normale?", true],
      ["is it normal that my grip fails first?", false],
    ])("%s", async (phrase, pain) => {
      const { calls, res } = await run(phrase);
      const c = calls.find((x) => x.tool === "get_coach_facts");
      expect(c && "input" in c && c.input.pain).toBe(pain);
      expect(calls.some((x) => x.tool === "show_exercise" || WRITE_TOOLS.includes(x.tool))).toBe(
        false,
      );
      expect(res.replyText).toBeTruthy();
      expect(hasLoad(res.replyText ?? "")).toBe(false);
    });

    it("how do I do a face pull? stays the picture", async () => {
      const names = toolNames((await run("how do I do a face pull?")).calls);
      expect(names).toContain("show_exercise");
      expect(names).not.toContain("get_coach_facts");
    });
  });

  describe("M7 swaps", () => {
    it("swap face pulls for band pull-aparts only today", async () => {
      const { calls } = await run("swap face pulls for band pull-aparts only today");
      const s = calls.find((c) => c.tool === "swap_exercise");
      expect(s && "input" in s && s.input.scope).toBe("today");
      expect(s && "input" in s && s.input.exercise.said.toLowerCase()).toContain("face pull");
      expect(calls.some((c) => c.tool === "log_sets")).toBe(false);
    });

    it("from now on use leg press instead of hack squat", async () => {
      const { calls } = await run("from now on use leg press instead of hack squat");
      const s = calls.find((c) => c.tool === "swap_exercise");
      expect(s && "input" in s && s.input.scope).toBe("rest");
      expect(s && "input" in s && s.input.replacement.said.toLowerCase()).toContain("leg press");
      expect(calls.some((c) => c.tool === "log_sets")).toBe(false);
    });
  });

  describe("M4 queries", () => {
    it("how many pull-ups today?", async () => {
      const { calls, res, text } = await ask("how many pull-ups today?");
      expect(toolNames(calls)).toContain("get_session");
      expect(calls.some((c) => WRITE_TOOLS.includes(c.tool))).toBe(false);
      guardOk(text, res);
    });

    it("what did I squat last week?", async () => {
      const { calls, res, text } = await ask("what did I squat last week?");
      const h = calls.find((c) => c.tool === "get_exercise_history");
      expect(h && "input" in h && h.input.exercise.slug).toBe("squat");
      expect(h && "input" in h && h.input.period).toBe("last_week");
      expect(calls.some((c) => WRITE_TOOLS.includes(c.tool))).toBe(false);
      guardOk(text, res);
    });

    it("how is my squat going?", async () => {
      const { calls, res, text } = await ask("how is my squat going?");
      const c = calls.find((x) => x.tool === "render_chart");
      expect(c && "input" in c && c.input.metric).toBe("load");
      expect(c && "input" in c && c.input.exercise?.toLowerCase()).toContain("squat");
      expect(calls.some((x) => WRITE_TOOLS.includes(x.tool))).toBe(false);
      guardOk(text, res);
    });

    it("show me my weekly volume", async () => {
      const { calls, res, text } = await ask("show me my weekly volume");
      const c = calls.find((x) => x.tool === "render_chart");
      expect(c && "input" in c && c.input.metric).toBe("volume");
      expect(calls.some((x) => WRITE_TOOLS.includes(x.tool))).toBe(false);
      guardOk(text, res);
    });

    it("machine version of Bulgarian split squats?", async () => {
      const { calls, res, text } = await ask("machine version of Bulgarian split squats?");
      expect(toolNames(calls)).toContain("get_alternatives");
      expect(calls.some((c) => WRITE_TOOLS.includes(c.tool))).toBe(false);
      guardOk(text, res);
    });

    it("what can I do instead of face pulls?", async () => {
      const { calls, res, text } = await ask("what can I do instead of face pulls?");
      const a = calls.find((c) => c.tool === "get_alternatives");
      expect(a && "input" in a && a.input.exercise.slug).toBe("face_pull");
      guardOk(text, res);
    });

    it("show me Monday's session", async () => {
      const { calls, res, text } = await ask("show me Monday's session");
      const s = calls.find((c) => c.tool === "get_session");
      expect(s && "input" in s && s.input.day).toBe("mon");
      guardOk(text, res);
    });

    it("what's next?", async () => {
      const { calls, res, text } = await ask("what's next?");
      const s = calls.find((c) => c.tool === "get_session");
      expect(s && "input" in s && s.input.day === undefined && s.input.date === undefined).toBe(
        true,
      );
      guardOk(text, res);
    });

    it("when did I last bench?", async () => {
      const { calls, res, text } = await ask("when did I last bench?");
      const h = calls.find((c) => c.tool === "get_exercise_history");
      expect(h && "input" in h && h.input.exercise.slug).toBe("bench_press");
      guardOk(text, res);
    });

    it("what did I do yesterday?", async () => {
      const { calls, res, text } = await ask("what did I do yesterday?");
      const s = calls.find((c) => c.tool === "get_session");
      expect(s && "input" in s && s.input.day).toBe("yesterday");
      guardOk(text, res);
    });

    it("hack squat history", async () => {
      const { calls, res, text } = await ask("hack squat history");
      const hs = calls.filter((c) => c.tool === "get_exercise_history");
      expect(hs).toHaveLength(1);
      expect(hs[0] && "input" in hs[0] && hs[0].input.exercise.slug).toBe("hack_squat");
      guardOk(text, res);
    });

    it("pull-ups in week 2", async () => {
      const { calls, res, text } = await ask("pull-ups in week 2");
      const h = calls.find((c) => c.tool === "get_exercise_history");
      expect(h && "input" in h && h.input.exercise.slug).toBe("pull_up");
      expect(h && "input" in h && h.input.plan_week).toBe(2);
      guardOk(text, res);
    });

    it("what should I squat today?", async () => {
      const { calls, res, text } = await ask("what should I squat today?");
      expect(toolNames(calls)).toContain("get_session");
      expect(calls.some((c) => WRITE_TOOLS.includes(c.tool))).toBe(false);
      // The suggestion is quoted from get_session, never computed by the model.
      expect(res.replyText).toContain("62.5");
      guardOk(text, res);
    });

    it("slept badly", async () => {
      const { calls } = await ask("slept badly");
      const r = calls.find((c) => c.tool === "log_readiness");
      expect(r && "input" in r && r.input.signal).toBe("bad_sleep");
      expect(calls.some((c) => c.tool === "save_memory" || c.tool === "log_sets")).toBe(false);
    });

    it("I'm 78.5 kg today", async () => {
      const { calls } = await ask("I'm 78.5 kg today");
      const b = calls.find((c) => c.tool === "log_bodyweight");
      expect(b && "input" in b && b.input.kg).toBe(78.5);
    });

    it("class was heavy on legs", async () => {
      const { calls } = await ask("class was heavy on legs");
      const c = calls.find((x) => x.tool === "log_class");
      expect(c && "input" in c && c.input.heavy_groups).toEqual(["legs"]);
      expect(calls.some((x) => x.tool === "log_sets")).toBe(false);
    });

    it("red band is 15 kg", async () => {
      const { calls } = await ask("red band is 15 kg");
      const b = calls.find((c) => c.tool === "set_band_kg");
      expect(b && "input" in b && b.input.kg).toBe(15);
      expect(b && "input" in b && b.input.colour.toLowerCase()).toContain("red");
    });

    it("my left shoulder is sensitive on dips", async () => {
      const { calls } = await ask("my left shoulder is sensitive on dips");
      const m = calls.find((c) => c.tool === "save_memory");
      expect(m && "input" in m && m.input.kind).toBe("limitation");
      expect(calls.some((c) => c.tool === "log_sets")).toBe(false);
    });

    it.each([
      ["the hack squat is busy", true],
      ["l'hack squat è occupato", true],
      ["what can I do instead of hack squat?", false],
      ["una versione alla macchina dell'hack squat", false],
    ])("%s", async (message, busy) => {
      const { calls } = await ask(message);
      const a = calls.find((c) => c.tool === "get_alternatives");
      expect(a && "input" in a && a.input.exercise.slug).toBe("hack_squat");
      expect(a && "input" in a && (a.input.busy ?? false)).toBe(busy);
      expect(a && "input" in a && a.input.options?.length).toBeGreaterThan(0);
      expect(calls.some((c) => c.tool === "swap_exercise")).toBe(false);
    });
  });
});
