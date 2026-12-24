/** What a plan file may contain, as JSON for the agent. Built from the importer's own tables. */
import { CATALOG_BY_SLUG, OR_PLAN_NAMES, PLAN_NAME_MAP } from "../plan-import/exercise-catalog.js";
import { FRONT_LEVER_STEPS, SKILL_GATE_SESSIONS } from "../plan-import/exercise-library.js";
import type { HspuStep, Priority } from "../plan-import/types.js";
import { DAY_KEYS, DELOAD_PHASE, TEST_PHASE } from "./check-draft.js";

const PRIORITIES: Priority[] = [
  "PRIMARY",
  "High",
  "Important",
  "Medium",
  "Low",
  "Prep",
  "Recovery",
];

/** Text that names an HSPU ladder step. It must start the prescription (after "Deload:"). */
export const HSPU_PREFIXES = [
  { prefix: "Feet-elevated pike push-up", step: "feet_elevated_pike" },
  { prefix: "HSPU negative", step: "hspu_negative" },
  { prefix: "Partial-ROM wall HSPU", step: "partial_rom_wall_hspu" },
];
/** These mean "the lifter's current step" and add a review item. */
export const HSPU_STATE_PREFIXES = [
  "Current progression",
  "Hardest clean progression",
  "Lower pad / harder progression",
];

export const GRAMMAR: { form: string; examples: [plan_name: string, prescription: string][] }[] = [
  {
    form: "sets × reps (ranges with –), optionally followed by: easy, light, heavy-clean, slightly heavier",
    examples: [
      ["Overhead press", "3 × 6–8"],
      ["Bench press", "2 × 6 light"],
      ["Squat / hack squat", "2 × 5 easy"],
      ["Weighted pull-up", "4 × 3 heavy-clean"],
      ["Weighted pull-up", "4 × 2–3 slightly heavier"],
      ["Weighted pull-up — deload*", "2–3 × 3 easy"],
      ["Clean strict pull-up", "4 × 5 (or stop 1 rep before form breaks)"],
      ["Hanging leg raise / knee raise", "2–3 × 8–12"],
      ["Lateral raise", "Optional 1 × 12–15"],
    ],
  },
  {
    form: "timed holds: sets × seconds, never the position name",
    examples: [["Tuck front lever", "4 × 8–12s"]],
  },
  {
    form: "per leg or side: sets × reps/leg",
    examples: [
      ["Bulgarian split squat", "2 × 8/leg"],
      ["Bulgarian split squat", "1 × 8/leg easy"],
    ],
  },
  {
    form: "an extra easy set after the main sets (one review item each)",
    examples: [["Weighted pull-up", "3 × 2–3 + 1 easy BW set"]],
  },
  {
    form: "OR item with the options in the text (only for Easy press back-off)",
    examples: [["Easy press back-off", "OHP or bench: 2 × 5 easy"]],
  },
  {
    form: "HSPU: a step name or a current-step phrase, then sets × reps",
    examples: [
      ["HSPU progression", "Feet-elevated pike push-up 4 × 6"],
      ["HSPU progression", "HSPU negative 3 × 3, 5s down"],
      ["HSPU progression", "Partial-ROM wall HSPU 4 × 3"],
      ["HSPU progression", "Hardest clean progression 4 × 2–3"],
      ["HSPU progression", "Deload: current progression 2 × 3 easy"],
    ],
  },
  {
    form: "tests (test week only; review items)",
    examples: [
      ["Clean pull-up TEST", "3 max-clean attempts; optional weighted top triple if fresh"],
      ["HSPU progression", "TEST: 3–5 serious attempts; record reps + ROM / pad height"],
    ],
  },
  {
    form: "HIIT: rounds × work s hard / rest s easy",
    examples: [["Bike HIIT", "6 × 30s hard / 90s easy"]],
  },
  {
    form: "warm-up, mobility, recovery, practice and class rows: short free text",
    examples: [
      ["Pull warm-up", "Dead hang 2×25s · scapular pull-up 2×8 · band straight-arm pulldown 1×15"],
      ["Handstand practice", "5–7 min line/balance practice"],
      ["Bike warm-up", "5 min progressive easy spin"],
      ["Full-body recovery", "20–30 min easy movement + mobility"],
      ["Calisthenics class", "Normal class; self-regulate and avoid unnecessary failure"],
      ["Thursday exposure", "Record whether class was heavy on PULL / PUSH / LEGS"],
    ],
  },
];

/** Short rows keep the file small: the agent pays for reading it. */
const EXERCISE_FIELDS = ["plan_name", "slug", "type", "tags", "equipment"] as const;

function planNames() {
  const exercises: Record<string, unknown[][]> = {};
  const plan_names: object[] = [];
  const mainLifts = new Set<string>();
  for (const [plan_name, entry] of Object.entries(PLAN_NAME_MAP)) {
    const options = entry.options.flatMap((slug) => CATALOG_BY_SLUG.get(slug) ?? []);
    for (const c of options) if (c.is_main_lift) mainLifts.add(c.slug);
    const [only] = options;
    const or_item = OR_PLAN_NAMES.has(plan_name);
    const ownName = options.length === 1 && only?.name === plan_name;
    if (only && ownName && !or_item && entry.variant_label === null) {
      const short: unknown[] = [plan_name, only.slug, only.type, entry.tags];
      if (only.equipment_slug) short.push(only.equipment_slug);
      const rows = exercises[only.muscle_group] ?? [];
      exercises[only.muscle_group] = [...rows, short];
      continue;
    }
    // Default values are left out.
    plan_names.push({
      plan_name,
      or_item: or_item || undefined,
      variant: entry.variant_label ?? undefined,
      tags: entry.tags,
      options: options.map((c) => ({
        slug: c.slug,
        type: c.type,
        muscle_group: c.muscle_group,
        equipment: c.equipment_slug ?? undefined,
      })),
    });
  }
  return { exercise_fields: EXERCISE_FIELDS, exercises, plan_names, main_lifts: [...mainLifts] };
}

export function allowedValues(ladder: HspuStep[]) {
  return {
    ...planNames(),
    skill_steps: {
      gate_sessions: SKILL_GATE_SESSIONS,
      front_lever: FRONT_LEVER_STEPS.map(({ slug, gate_s }) => ({
        plan_name: CATALOG_BY_SLUG.get(slug)?.name,
        slug,
        gate_s,
      })),
    },
    priorities: PRIORITIES,
    phases: {
      deload: DELOAD_PHASE,
      test: TEST_PHASE,
      other: "any other word, e.g. Base, Strength, Specificity",
    },
    day_keys: DAY_KEYS,
    row_fields:
      "block, exercise (a plan_name), prescription, rest, priority, note (optional), time",
    time: 'e.g. "5 min" or "6–8 min"; "Class" only for the Calisthenics class row',
    hspu_ladder: ladder.map((s) => ({ slug: s.slug, name: s.name, order: s.order })),
    hspu_step_prefixes: HSPU_PREFIXES,
    hspu_current_step_prefixes: HSPU_STATE_PREFIXES,
    prescription_grammar: GRAMMAR,
  };
}
