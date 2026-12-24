/** All files the agent gets. Offline. */
import type { Equipment, HspuStep } from "../plan-import/types.js";
import { allowedValues } from "./allowed.js";
import { bundleChecker } from "./bundle.js";
import type { CheckContext } from "./check-draft.js";
import type { TrainingExport } from "./export-schema.js";
import { summarize } from "./summary.js";

export interface AgentFile {
  name: string;
  content: string;
}

export async function prepareFiles(input: {
  data: TrainingExport;
  equipment: Equipment[];
  hspuLadder: HspuStep[];
  previousPlan: string;
}): Promise<{ files: AgentFile[]; context: CheckContext }> {
  const { data, equipment, hspuLadder, previousPlan } = input;
  const context: CheckContext = { constraints: data.constraints, equipment, hspuLadder };
  // The site address and extraction notes are personal and of no use to the agent.
  const {
    source_url: _url,
    extraction_notes: _notes,
    ...previous
  } = JSON.parse(previousPlan) as Record<string, unknown>;
  const json = (v: unknown) => `${JSON.stringify(v, null, 1)}\n`;
  const files: AgentFile[] = [
    { name: "export.json", content: json(data) },
    { name: "summary.json", content: json(summarize(data, hspuLadder)) },
    { name: "previous-plan.json", content: json(previous) },
    { name: "allowed.json", content: json(allowedValues(hspuLadder)) },
    { name: "context.json", content: json(context) },
    { name: "check.mjs", content: await bundleChecker() },
  ];
  return { files, context };
}
