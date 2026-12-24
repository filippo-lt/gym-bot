import "./load-env.js";
import { parseArgs } from "node:util";
import { closeDb, getDb } from "../src/db/client.js";
import { OpenIssuesError, seedPlan } from "../src/db/seed-plan.js";
import {
  applyOverrides,
  buildPlan,
  loadEquipment,
  loadHspuLadder,
  loadOverrides,
  parseDayFocus,
  readPlanFile,
} from "../src/plan-import/index.js";

try {
  // Strict parsing: a mistyped flag must not turn a dry run into a write.
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== "--"),
    options: {
      "dry-run": { type: "boolean", default: false },
      plan: { type: "string", default: "seed/hybrid-strength-plan.json" },
      overrides: { type: "string", default: "seed/plan-overrides.json" },
    },
  });
  const dryRun = values["dry-run"];
  const raw = readPlanFile(values.plan);
  const plan = buildPlan(raw, {
    equipment: loadEquipment("seed/equipment.json"),
    hspuLadder: loadHspuLadder("seed/hspu-ladder.json"),
  });
  const resolved = applyOverrides(plan, loadOverrides(values.overrides));

  if (resolved.open_issues.length > 0) {
    console.error(`${resolved.open_issues.length} open issue(s); nothing seeded:`);
    for (const i of resolved.open_issues) console.error(`  - [${i.scope}] ${i.ref}: ${i.detail}`);
    process.exitCode = 1;
  } else {
    const summary = await seedPlan(getDb(), resolved, {
      dryRun,
      dayFocus: parseDayFocus(raw),
    });
    console.log(dryRun ? "Dry run (rolled back):" : "Seed result:");
    console.log(JSON.stringify(summary, null, 2));
    if (summary.action === "unchanged") console.log("Already seeded; plan rows untouched.");
  }
} catch (error) {
  if (error instanceof OpenIssuesError) console.error(error.message);
  else console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeDb();
}
