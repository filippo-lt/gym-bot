/** The checker as the sandbox runs it: bundled to one file, plain Node, no node_modules. */
import { readFileSync } from "node:fs";
import { type CheckContext, checkDraft, formatReport } from "./check-draft.js";

const [planPath, contextPath, newPath] = process.argv.slice(2);
if (!planPath || !contextPath) {
  console.error("Usage: node check.mjs <plan.json> <context.json> [new-exercises.json]");
  process.exit(2);
}
const read = (path: string) => readFileSync(path, "utf8");
const result = checkDraft(
  read(planPath),
  JSON.parse(read(contextPath)) as CheckContext,
  newPath ? read(newPath) : undefined,
);
console.log(formatReport(result));
process.exitCode = result.status === "fail" ? 1 : 0;
