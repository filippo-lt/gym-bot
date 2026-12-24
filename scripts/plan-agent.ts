/** `pnpm plan:agent sample | export | prepare | check | run`. See docs/PLAN-AGENT.md. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { type CheckContext, checkDraft, formatReport } from "../src/plan-agent/check-draft.js";
import { ExportError, exportHistory } from "../src/plan-agent/export-history.js";
import {
  GoalsFileSchema,
  trainingExportSchema,
  withGoals,
} from "../src/plan-agent/export-schema.js";
import { prepareFiles } from "../src/plan-agent/prepare.js";
import { RUBRIC, SYSTEM_PROMPT, TASK } from "../src/plan-agent/prompt.js";
import {
  DEFAULT_BUDGET_USD,
  OUTPUT_NAMES,
  refusalReason,
  runPlanAgent,
  type StateStore,
} from "../src/plan-agent/runner.js";
import { sampleExport } from "../src/plan-agent/sample-history.js";
import { loadEquipment, loadHspuLadder, readPlanFile } from "../src/plan-import/load-seed.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const work = resolve(root, ".plan-agent");
const samplePath = resolve(work, "sample-export.json");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    export: { type: "string" },
    goals: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    out: { type: "string" },
    new: { type: "string" },
    context: { type: "string" },
    budget: { type: "string" },
    model: { type: "string" },
    spend: { type: "boolean", default: false },
    "allow-real-data": { type: "boolean", default: false },
  },
});

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** A JSON input file, or an `ExportError` of one line. */
function readInput<T>(flag: string, path: string, schema: z.ZodType<T>): T {
  const fail = (why: string) => new ExportError(`${flag} ${path}: ${why}`);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw fail(`cannot read the file (${(e as NodeJS.ErrnoException).code})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw fail("not valid JSON");
  }
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  throw fail(`${issue?.path.join(".") || "file"}: ${issue?.message}`);
}

const isInside = (dir: string, path: string) => {
  const rel = relative(dir, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
};

/** The path with symlinks resolved; the last parts may not exist yet. */
function realPath(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), basename(path));
}

async function exportCommand(): Promise<number> {
  if (!values.goals) throw new ExportError("export needs --goals <file>.");
  const goals = readInput("--goals", values.goals, GoalsFileSchema);
  for (const flag of ["from", "to"] as const) {
    if (values[flag] !== undefined && !z.iso.date().safeParse(values[flag]).success) {
      throw new ExportError(`--${flag} must be a date like 2026-10-31.`);
    }
  }
  const out = resolve(values.out ?? resolve(work, "export.json"));
  const real = realPath(out);
  if (isInside(realPath(root), real) && !isInside(realPath(work), real)) {
    throw new ExportError(
      "--out is in the repo, which is public. Use a path in .plan-agent/ or outside the repo.",
    );
  }
  await import("./load-env.js");
  const { closeDb, getDb } = await import("../src/db/client.js");
  const { trainingDate } = await import("../src/domain/calendar.js");
  try {
    const { data, leftOut } = await exportHistory(getDb(), {
      goals,
      ladder: loadHspuLadder(resolve(root, "seed/hspu-ladder.json")),
      ...(values.from ? { from: values.from } : {}),
      to: values.to ?? trainingDate(new Date()),
    });
    write(out, json(data));
    const dates = data.sessions.map((s) => s.date);
    console.log(`Wrote ${out}`);
    console.log(
      `Sessions (one per exercise and day): ${dates.length}` +
        (dates.length > 0 ? `, ${dates[0]} to ${dates.at(-1)}` : ""),
    );
    console.log(`Bodyweight entries: ${data.bodyweight.length}`);
    console.log(`Classes: ${data.classes.length}`);
    console.log(`Left out (not in the exercise catalog): ${leftOut.length}`);
    for (const l of leftOut) {
      console.log(`  ${l.exercise} (${l.muscle_group}), sessions: ${l.sessions}`);
    }
    console.log("This is real history: `run` needs --allow-real-data.");
    return 0;
  } catch (e) {
    if (e instanceof ExportError || (e as Error).name === "EnvError") throw e;
    // A database error message can hold the SQL, its values or the host: print name and code only.
    const { name, cause, code } = e as Error & { code?: string; cause?: { code?: string } };
    throw new ExportError(
      `Export failed (${[name, cause?.code ?? code].filter(Boolean).join(" ")}).`,
    );
  } finally {
    await closeDb();
  }
}

async function load(exportPath: string) {
  const equipment = loadEquipment(resolve(root, "seed/equipment.json"));
  const hspuLadder = loadHspuLadder(resolve(root, "seed/hspu-ladder.json"));
  const exported = readInput("--export", exportPath, trainingExportSchema(hspuLadder));
  const data = values.goals
    ? withGoals(exported, readInput("--goals", values.goals, GoalsFileSchema))
    : exported;
  const previousPlan = readPlanFile(resolve(root, "seed/hybrid-strength-plan.json"));
  return {
    data,
    ...(await prepareFiles({ data, equipment, hspuLadder, previousPlan })),
  };
}

const store: StateStore = {
  read() {
    const path = resolve(work, "state.json");
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  },
  write(state) {
    write(resolve(work, "state.json"), json(state));
  },
};

async function main(): Promise<number> {
  const [command, planPath] = positionals;

  if (command === "sample") {
    write(samplePath, json(sampleExport()));
    console.log(`Wrote made-up history to ${samplePath}`);
    return 0;
  }

  if (command === "export") return exportCommand();

  if (command === "prepare") {
    // Rewritten each time, so an old copy cannot hide a change to the sample.
    if (!values.export) write(samplePath, json(sampleExport()));
    const { files } = await load(values.export ?? samplePath);
    const dir = resolve(work, "prepared");
    for (const f of files) write(resolve(dir, f.name), f.content);
    write(resolve(dir, "prompt/system.md"), SYSTEM_PROMPT);
    write(resolve(dir, "prompt/task.md"), TASK);
    write(resolve(dir, "prompt/rubric.md"), RUBRIC);
    console.log(`Wrote ${files.map((f) => f.name).join(", ")} and prompt/ to ${dir}`);
    return 0;
  }

  if (command === "check" && planPath) {
    const contextPath = values.context ?? resolve(work, "prepared/context.json");
    const result = checkDraft(
      readFileSync(planPath, "utf8"),
      JSON.parse(readFileSync(contextPath, "utf8")) as CheckContext,
      values.new ? readFileSync(values.new, "utf8") : undefined,
    );
    console.log(formatReport(result));
    return result.status === "fail" ? 1 : 0;
  }

  if (command === "run" && values.export) {
    const { data, files, context } = await load(values.export);
    const budgetUsd = values.budget ? Number(values.budget) : DEFAULT_BUDGET_USD;
    const guards = {
      spend: values.spend,
      allowRealData: values["allow-real-data"],
      synthetic: data.synthetic,
    };
    const refusal = refusalReason({ ...guards, budgetUsd });
    if (refusal) {
      console.error(refusal);
      return 1;
    }
    await import("./load-env.js");
    const { anthropicKeyEnv } = await import("../src/config/env.js");
    const result = await runPlanAgent({
      client: new Anthropic({ apiKey: anthropicKeyEnv().ANTHROPIC_API_KEY }),
      store,
      files,
      context,
      ...guards,
      budgetUsd,
      ...(values.model ? { model: values.model } : {}),
      log: (line) => console.log(line),
    });
    const dir = resolve(work, "runs", result.sessionId.replace(/[^\w-]/g, "_"));
    for (const name of OUTPUT_NAMES) {
      const content = result.outputs[name];
      if (content !== undefined) write(resolve(dir, name), content);
    }
    write(resolve(dir, "metrics.json"), json(result.metrics));
    write(resolve(dir, "check.json"), json({ check: result.check, problems: result.problems }));
    if (result.check) console.log(formatReport(result.check));
    for (const p of result.problems) console.log(`Problem: ${p}`);
    console.log(`Saved to ${dir}`);
    const ok = result.problems.length === 0 && result.check && result.check.status !== "fail";
    return ok ? 0 : 1;
  }

  console.error(
    "Usage: pnpm plan:agent sample | prepare [--export f] [--goals f]\n" +
      "       pnpm plan:agent export --goals f [--from d] [--to d] [--out f]\n" +
      "       pnpm plan:agent check <plan.json> [--new f] [--context f]\n" +
      "       pnpm plan:agent run --export f [--goals f] --spend [--budget 3] [--model m] [--allow-real-data]",
  );
  return 2;
}

try {
  process.exitCode = await main();
} catch (e) {
  if (!(e instanceof ExportError) && (e as Error).name !== "EnvError") throw e;
  console.error((e as Error).message);
  process.exitCode = 1;
}
