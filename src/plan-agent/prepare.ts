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

/**
 * Valid JSON with one line per value `depth` levels down: readable, and much smaller than
 * indented JSON.
 */
function lines(value: unknown, depth: number): string {
  if (depth === 0 || typeof value !== "object" || value === null) return JSON.stringify(value);
  const list = Array.isArray(value);
  const body = list
    ? value.map((v) => lines(v, depth - 1))
    : Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${JSON.stringify(k)}:${lines(v, depth - 1)}`);
  return `${list ? "[" : "{"}\n${body.join(",\n")}\n${list ? "]" : "}"}`;
}

type Row = Record<string, unknown>;
type Week = { days: Record<string, Row[]> } & Record<string, unknown>;

/**
 * Week 1 stays as it is, as the format example. In later weeks a row is one array in the order of
 * `row_fields`, so the keys are not repeated hundreds of times.
 */
export function compactPlan(plan: Row): string {
  const { weeks, ...head } = plan as { weeks: Week[] } & Row;
  const rows = weeks.flatMap((w) => Object.values(w.days).flat());
  const fields = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const [first, ...later] = weeks;
  const compact = later.map((w) => {
    const days = Object.entries(w.days).map(([day, list]) => [
      day,
      list.map((r) => fields.map((f) => r[f] ?? null)),
    ]);
    return lines({ ...w, days: Object.fromEntries(days) }, 3);
  });
  const top = Object.entries({ ...head, row_fields: fields }).map(
    ([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`,
  );
  const all = [JSON.stringify(first, null, 1), ...compact].join(",\n");
  return `{\n${top.join(",\n")},\n"weeks":[\n${all}\n]\n}\n`;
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
  const json = (v: unknown) => `${lines(v, 2)}\n`;
  // The agent reads a missing field as null. The host keeps the full export.
  const noNulls: unknown = JSON.parse(JSON.stringify(data, (_k, v) => v ?? undefined));
  const files: AgentFile[] = [
    { name: "export.json", content: json(noNulls) },
    { name: "summary.json", content: json(summarize(data, hspuLadder)) },
    { name: "previous-plan.json", content: compactPlan(previous) },
    // One level deeper, so each exercise is on its own line.
    { name: "allowed.json", content: `${lines(allowedValues(hspuLadder), 3)}\n` },
    { name: "context.json", content: json(context) },
    { name: "check.mjs", content: await bundleChecker() },
  ];
  return { files, context };
}
