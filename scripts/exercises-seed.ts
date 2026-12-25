import "./load-env.js";
import { parseArgs } from "node:util";
import { closeDb, getDb } from "../src/db/client.js";
import { seedExercises } from "../src/db/seed-exercises.js";
import { CATALOG, loadEquipment } from "../src/plan-import/index.js";

try {
  // Strict parsing: a mistyped flag must not turn a dry run into a write.
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== "--"),
    options: { "dry-run": { type: "boolean", default: false } },
  });
  const dryRun = values["dry-run"];
  const summary = await seedExercises(getDb(), {
    equipment: loadEquipment("seed/equipment.json"),
    exercises: CATALOG,
    dryRun,
  });
  console.log(dryRun ? "Dry run (rolled back):" : "Seed result:");
  console.log(JSON.stringify(summary, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeDb();
}
