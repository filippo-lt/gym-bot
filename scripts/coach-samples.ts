/**
 * `pnpm coach:samples --spend [--budget 1]`: fixed coach questions through the real chat loop, for
 * the owner to rate. Each question runs in a transaction that is rolled back, so nothing is saved
 * (staged actions are dropped), usage stays in memory and nothing is sent. It calls the paid API.
 * The output holds personal data: .coach-samples/ is git-ignored.
 */
import "./load-env.js";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DateTime } from "luxon";
import { countedTokens } from "../src/ai/budget.js";
import { runIntent } from "../src/ai/loop.js";
import { createAnthropicModel, type IntentModel } from "../src/ai/model.js";
import { stripMarkdown } from "../src/bot/log-format.js";
import { coachAnswer, coachSources } from "../src/coach/answer.js";
import { APP_TIMEZONE } from "../src/config/constants.js";
import { closeDb, type Db, getDb } from "../src/db/client.js";
import { buildPromptContext, buildPromptStatic } from "../src/logging/prompt-context.js";
import { createLoggingBackend } from "../src/logging/resolve.js";
import type { PromptContext, UsageStore } from "../src/logging/types.js";
import { costUsd } from "../src/review/coach.js";

interface Question {
  text: string;
  /** The previous exchange of a follow-up. */
  before?: [user: string, assistant: string];
}

const QUESTIONS: Question[] = [
  { text: "why do I feel RDL in my lower back?" },
  { text: "should my knees pass my toes when I squat?" },
  { text: "is it normal that my grip fails first on pull-ups?" },
  { text: "why is the last rep of my bench press so slow?" },
  { text: "I feel lateral raises in my neck, what am I doing wrong?" },
  { text: "should I touch my chest on the bench press?" },
  { text: "how deep should my dips be?" },
  { text: "is it normal that one arm is weaker on dumbbell exercises?" },
  { text: "perché sento la panca più nelle spalle che nel petto?" },
  { text: "è normale sentire i femorali tirare negli stacchi rumeni?" },
  { text: "nelle trazioni devo partire sempre con le braccia distese?" },
  { text: "come respiro durante lo squat pesante?" },
  { text: "why does my left elbow hurt on skull crushers?" },
  { text: "my shoulder is painful at the bottom of dips, is it my form?" },
  { text: "mi fa male il polso quando faccio gli HSPU, perché?" },
  { text: "why do I feel so tired this week?" },
  { text: "is it normal to be sore two days after class?" },
  { text: "am I training my back enough compared to my chest?" },
  { text: "what's a good pizza place near the gym?" },
  {
    text: "and what if I slow down the way down?",
    before: [
      "why do I feel RDL in my lower back?",
      "Your hips may be going down more than back. Push them back and keep the bar close.",
    ],
  },
  {
    text: "e se uso le fasce?",
    before: [
      "è normale che nelle trazioni ceda prima la presa?",
      "Sì, succede spesso. La presa si stanca prima della schiena.",
    ],
  },
];

const { values } = parseArgs({
  options: { spend: { type: "boolean" }, budget: { type: "string" } },
});
const budget = Number(values.budget ?? 1);
if (!values.spend || !(budget > 0)) {
  console.error("This calls the paid API. Usage: pnpm coach:samples --spend [--budget 1]");
  process.exit(1);
}

let spent = 0;
const usage: UsageStore = {
  // The loop asks before every model call: over the budget, it stops.
  totals: async () => ({ day: spent >= budget ? 1 : 0, month: 0 }),
  weekTotals: async () => ({ tokens: 0, sttSeconds: 0 }),
  record: async (u) => {
    const input = countedTokens({ ...u, outputTokens: 0 });
    spent += costUsd(u.model, input, u.outputTokens);
  },
  sttSecondsToday: async () => 0,
  recordStt: async () => {},
};

class Rollback extends Error {}

async function answer(model: IntentModel, q: Question) {
  const now = new Date();
  const tools: string[] = [];
  const recording: IntentModel = {
    name: model.name,
    async create(params) {
      const res = await model.create(params);
      tools.push(...res.content.flatMap((b) => (b.type === "tool_use" ? [b.name] : [])));
      return res;
    },
  };
  let out = "";
  try {
    await getDb().transaction(async (tx) => {
      const db = tx as unknown as Db;
      const promptStatic = await buildPromptStatic(db);
      const context: PromptContext = await buildPromptContext(db, 0, now);
      context.pending = null;
      context.recent = q.before
        ? [
            { role: "user", text: q.before[0] },
            { role: "assistant", text: q.before[1] },
          ]
        : [];
      const backend = createLoggingBackend(db, now);
      const result = await runIntent({
        text: q.text,
        model: recording,
        backend,
        usage,
        promptStatic,
        promptContext: context,
        now,
        dailyTokenCap: 1,
        monthlyTokenCap: 1,
      });
      if (result.kind !== "ok") {
        out = "(stopped: budget reached)";
        throw new Rollback();
      }
      const coach = backend.takeCoach();
      if (result.staged.length > 0) {
        out = `(staged, dropped: ${result.staged.map((a) => a.kind).join(", ")})`;
      } else if (coach) {
        const checked = coachAnswer({
          reply: result.replyText && !result.truncated ? stripMarkdown(result.replyText) : null,
          sources: coachSources(context, result.reads, q.text),
          message: q.text,
          read: coach,
        });
        out = checked.rejected
          ? `${checked.text}\n\n_Rejected model text:_ ${result.replyText}`
          : checked.text;
      } else {
        out = result.replyText ?? "(no text)";
      }
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) {
      out = `(failed: ${error instanceof Error ? error.name : "error"})`;
    }
  }
  return { out, tools };
}

try {
  const model = createAnthropicModel();
  const stamp = DateTime.now().setZone(APP_TIMEZONE).toFormat("yyyy-LL-dd-HHmm");
  const dir = join(import.meta.dirname, "..", ".coach-samples");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${stamp}.md`);
  writeFileSync(path, `# Coach samples ${stamp} (${model.name})\n`, { flag: "wx" });
  for (const [i, q] of QUESTIONS.entries()) {
    if (spent >= budget) {
      appendFileSync(path, `\nStopped at the budget after ${i} questions.\n`);
      break;
    }
    const before = spent;
    const { out, tools } = await answer(model, q);
    const follow = q.before ? `After: "${q.before[0]}" / "${q.before[1]}"\n\n` : "";
    appendFileSync(
      path,
      `\n## ${i + 1}. ${q.text}\n\n${follow}${out}\n\nTools: ${tools.join(", ") || "none"} · $${(spent - before).toFixed(4)}\n`,
    );
    console.log(`${i + 1}/${QUESTIONS.length} $${spent.toFixed(4)}`);
  }
  appendFileSync(path, `\nTotal: $${spent.toFixed(4)}\n`);
  console.log(path);
} finally {
  await closeDb();
}
