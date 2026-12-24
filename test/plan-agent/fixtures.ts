/**
 * Drafts for tests. All are HAND-MADE from the repo's current plan file; none is agent output.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CheckContext } from "../../src/plan-agent/check-draft.js";
import { loadEquipment, loadHspuLadder } from "../../src/plan-import/load-seed.js";

export const root = resolve(import.meta.dirname, "../..");
export const seedRaw = readFileSync(resolve(root, "seed/hybrid-strength-plan.json"), "utf8");
export const equipment = loadEquipment(resolve(root, "seed/equipment.json"));
export const hspuLadder = loadHspuLadder(resolve(root, "seed/hspu-ladder.json"));

/** Constraints that match the current plan file. */
export const seedContext: CheckContext = {
  constraints: {
    start_date: "2026-09-28",
    weeks: 12,
    max_session_min: 60,
    thursday_class: true,
    max_weeks_between_deloads: 3,
    avoid_exercises: [],
  },
  equipment,
  hspuLadder,
};

export interface Row {
  block: string;
  exercise: string;
  prescription: string;
  rest: string;
  priority: string;
  note?: string;
  time: string;
}
export interface Draft {
  duration_weeks?: number;
  start_date: string;
  weeks: { week: number; phase: string; days: Record<string, Row[]> }[];
}

export function handMadeDraft(change: (d: Draft) => void = () => {}): string {
  const draft = JSON.parse(seedRaw) as Draft;
  change(draft);
  return JSON.stringify(draft);
}

export function rowsOf(d: Draft, week: number, day: string): Row[] {
  return d.weeks[week - 1]?.days[day] ?? [];
}

export function row(d: Draft, week: number, day: string, exercise: string): Row {
  const found = rowsOf(d, week, day).find((r) => r.exercise === exercise);
  if (!found) throw new Error(`no ${exercise} in week ${week} ${day}`);
  return found;
}
