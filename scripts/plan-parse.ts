import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  applyOverrides,
  buildPlan,
  loadEquipment,
  loadHspuLadder,
  loadOverrides,
  readPlanFile,
  renderReview,
} from "../src/plan-import/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const p = (...parts: string[]) => resolve(root, ...parts);

const DEFAULT_PLAN = p("seed/hybrid-strength-plan.json");
const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: { plan: { type: "string" }, overrides: { type: "string" } },
});
const planPath = values.plan ? resolve(values.plan) : DEFAULT_PLAN;
// The first plan keeps its output names; any other plan file gets its own, named after it.
const name = planPath === DEFAULT_PLAN ? "plan" : basename(planPath, ".json");
if (planPath !== DEFAULT_PLAN && name === "plan") {
  throw new Error("Rename the plan file: plan.json would overwrite the first plan's output.");
}

const raw = readPlanFile(planPath);
const plan = buildPlan(raw, {
  equipment: loadEquipment(p("seed/equipment.json")),
  hspuLadder: loadHspuLadder(p("seed/hspu-ladder.json")),
});

const overridesPath = values.overrides ? resolve(values.overrides) : p("seed/plan-overrides.json");
if (!existsSync(overridesPath)) {
  writeFileSync(
    overridesPath,
    `${JSON.stringify({ source_hash: plan.source_hash, items: {} }, null, 2)}\n`,
  );
  console.log(`Created ${overridesPath}`);
}

const resolved = applyOverrides(plan, loadOverrides(overridesPath));
const review = renderReview(resolved);

mkdirSync(p("seed/review"), { recursive: true });
writeFileSync(p(`seed/${name}.parsed.json`), `${JSON.stringify(resolved.plan, null, 2)}\n`);
writeFileSync(p(`seed/review/${name}-review.md`), review.markdown);
writeFileSync(p(`seed/review/${name}-review.csv`), review.csv);

const byScope = new Map<string, number>();
for (const i of resolved.open_issues) byScope.set(i.scope, (byScope.get(i.scope) ?? 0) + 1);
console.log(
  `Weeks: ${plan.weeks_count}, items: ${plan.items.length}, exercises: ${resolved.plan.exercises.length}`,
);
console.log(`Resolved hash: ${resolved.resolved_hash}`);
console.log(
  `Open issues: ${resolved.open_issues.length} (${[...byScope].map(([k, v]) => `${k}: ${v}`).join(", ") || "none"})`,
);
