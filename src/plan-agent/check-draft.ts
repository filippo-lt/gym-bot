/**
 * Checks a drafted plan with the real plan importer. Pure and never throws. It never resolves a
 * flag: that is a human decision (seed/plan-overrides.json).
 */
import { z } from "zod";
import { VOLUME_TYPES } from "../charts/series.js";
import { applyOverrides } from "../plan-import/apply-overrides.js";
import { buildPlan } from "../plan-import/build-plan.js";
import { CATALOG_BY_SLUG, PLAN_NAME_MAP } from "../plan-import/exercise-catalog.js";
import { FRONT_LEVER_STEPS, SKILL_GATE_SESSIONS } from "../plan-import/exercise-library.js";
import { parsePrescription } from "../plan-import/parse-prescription.js";
import { computeRir } from "../plan-import/rir.js";
import type {
  CatalogExercise,
  Equipment,
  HspuStep,
  ParsedItem,
  ParsedPlan,
  ParseFlag,
} from "../plan-import/types.js";
import { type Constraints, TAGS } from "./export-schema.js";

export interface CheckContext {
  constraints: Constraints;
  equipment: Equipment[];
  hspuLadder: HspuStep[];
}

export interface Finding {
  code: string;
  ref: string;
  detail: string;
}

export interface CheckResult {
  status: "pass" | "needs_review" | "fail";
  errors: Finding[];
  review: Finding[];
  stats: {
    weeks: number;
    rows: number;
    hard_sets_per_week: number[];
    /** Muscle group of the first option → hard sets per week. Timed holds are apart. */
    sets_per_muscle_group: Record<string, number[]>;
    timed_sets_per_muscle_group: Record<string, number[]>;
    max_day_minutes: number;
  };
}

export const DAY_KEYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"] as const;
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"] as const;
export const DELOAD_PHASE = "Deload";
export const TEST_PHASE = "Test";
/** The easy week before a Test: fewer sets on purpose, but not a Deload. */
export const TAPER_PHASE = "Taper";
/** In the catalog's `muscle_group` names. */
const MAJOR_GROUPS = [
  "chest",
  "back",
  "shoulders",
  "biceps",
  "triceps",
  "quads",
  "hamstrings",
  "glutes",
  "calves",
  "core",
];
/** Share of a maximum that is still repeatable work. */
const WORKING_SHARE = 0.75;
/** Clean pull-ups from which the app uses the plan's own sets (src/progression/pullup.ts). */
const PULL_UP_GATE = 6;

const ProposalSchema = z
  .strictObject({
    plan_name: z.string().min(1),
    reason: z.string().min(1),
    // Short, so the report shows it whole.
    next_step: z
      .strictObject({ position: z.string().min(1).max(40), when: z.string().min(1).max(80) })
      .optional(),
    tags: z.array(z.enum(TAGS)).min(1),
    exercise: z.strictObject({
      slug: z.string().regex(/^[a-z][a-z0-9_]*$/),
      name: z.string().min(1),
      aliases: z.array(z.string()),
      muscle_group: z.string().min(1),
      type: z.enum([
        "weighted",
        "bodyweight_plus",
        "bodyweight_reps",
        "skill_ladder",
        "timed",
        "distance",
        "skill_practice",
        "hiit",
        "mobility",
        "warmup",
        "class",
        "recovery",
      ]),
      load_basis: z.enum(["barbell_total", "per_hand", "stack", "bodyweight_plus"]).nullable(),
      equipment_slug: z.string().nullable(),
      is_main_lift: z.boolean(),
    }),
  })
  .refine(
    ({ exercise: e }) =>
      !["weighted", "bodyweight_plus"].includes(e.type) ||
      (e.load_basis !== null && e.equipment_slug !== null),
    "a loaded exercise needs load_basis and equipment_slug",
  );

type Proposal = z.infer<typeof ProposalSchema>;

/** A position of a new skill. The bot cannot move the lifter to the next one by itself. */
const isSkillPosition = (p: Proposal) =>
  p.tags.some((t) => t === "skill_strength" || t === "skill_practice") &&
  ["timed", "bodyweight_reps"].includes(p.exercise.type);

const BY_DATE =
  "not used in week 1: use only the position the lifter can do today, " +
  "and put the next one in the note of its rows (for a proposal, also in next_step)";

/** The catalog has every front lever position, so another name would only avoid their check. */
const isFrontLever = (p: Proposal) =>
  [p.plan_name, p.exercise.slug, p.exercise.name].some((s) => /front[\s_-]*lever/i.test(s));

/** The catalog's skill positions. The lifter decides the move, so a plan cannot date it. */
function checkPositions(
  items: ParsedItem[],
  current: string[] | undefined,
  error: (code: string, ref: string, detail: string) => void,
): void {
  const allowed = FRONT_LEVER_STEPS.filter((s) => current?.includes(s.slug)).at(-1);
  const next = FRONT_LEVER_STEPS.find((s) => s.order === (allowed?.order ?? 0) + 1);
  const name = (slug: string) => CATALOG_BY_SLUG.get(slug)?.name ?? slug;
  for (const step of FRONT_LEVER_STEPS) {
    const rows = items.filter((i) => i.exercise_options.includes(step.slug));
    if (rows.length === 0) continue;
    if (!allowed) {
      if (!rows.some((i) => i.week === 1)) error("position_by_date", name(step.slug), BY_DATE);
    } else if (next && step.order > allowed.order) {
      error(
        "position_too_hard",
        name(step.slug),
        `allowed: ${name(allowed.slug)} or easier. Move to ${name(next.slug)} only after all ` +
          `sets at ${allowed.gate_s}s in good form in ${SKILL_GATE_SESSIONS} sessions in a row`,
      );
    }
  }
}

/**
 * Planned tops against what the lifter can do today. Up to the first Deload they must leave reps
 * in reserve; later, going over the maximum is only a question for the reader.
 */
function checkMaxes(
  items: ParsedItem[],
  weeks: ParsedPlan["weeks"],
  maxes: Constraints["current_maxes"],
  ladder: Map<string, number>,
  error: (code: string, ref: string, detail: string) => void,
  review: Finding[],
): void {
  const firstDeload = weeks.find((w) => w.is_deload)?.week ?? Number.POSITIVE_INFINITY;
  const tests = new Set(weeks.filter((w) => w.is_test).map((w) => w.week));
  const order = (step: string | undefined) => ladder.get(step ?? "") ?? 0;
  const topStep = Math.max(0, ...(maxes ?? []).map((m) => order(m.step)));
  for (const m of maxes ?? []) {
    const max = m.reps ?? m.seconds ?? 0;
    const unit = m.reps ? "reps" : "s";
    const allowed = Math.max(1, Math.floor(WORKING_SHARE * max));
    const near = new Map<number, number>();
    const above = new Map<number, number>();
    for (const item of items) {
      if (item.sub_item !== 0 || tests.has(item.week) || (item.sets_max ?? 0) < 2) continue;
      if (item.exercise_options[0] !== m.exercise) continue;
      // A row with no named step ("Current progression") is on the hardest step the lifter can do.
      if (m.step && item.hspu_step !== m.step) {
        if (item.hspu_step !== null || order(m.step) !== topStep) continue;
      }
      const top = (m.reps ? item.reps_max : item.duration_s_max) ?? 0;
      const early = item.week <= firstDeload;
      if (top <= (early ? allowed : max)) continue;
      const found = early ? near : above;
      found.set(item.week, Math.max(top, found.get(item.week) ?? 0));
    }
    const ref = m.step ? `${m.exercise} ${m.step}` : m.exercise;
    const planned = (found: Map<number, number>) =>
      [...found].map(([week, top]) => `w${week}: ${top}`).join(", ");
    if (near.size > 0) {
      error(
        "near_max",
        ref,
        `max ${max} ${unit}, allowed top ${allowed}; planned ${planned(near)}`,
      );
    }
    if (above.size > 0) {
      review.push({
        code: "above_max",
        ref,
        detail:
          `max ${max} ${unit}; planned ${planned(above)}. Only works if the maximum has grown: ` +
          "the row note needs a rule for when it has not",
      });
    }
  }
}

/**
 * Flags that make a draft fail. The others need a person to accept them. An extra set ("+ 1 easy
 * BW set") and "N easy sets, then stop" have no rep target on purpose, as in the current plan.
 */
export function isBlockingFlag(
  flag: ParseFlag,
  item: { sub_item: number; prescription_raw: string },
): boolean {
  switch (flag.code) {
    case "unknown_exercise":
    case "unparsed_text":
    case "missing_sets":
    case "or_option_unclear":
      return true;
    case "missing_reps":
      return item.sub_item === 0 && !/\bsets?, then stop\b/i.test(item.prescription_raw);
    default:
      return false;
  }
}

function readProposals(
  raw: string | undefined,
  ctx: CheckContext,
  errors: Finding[],
): Map<string, Proposal> {
  const out = new Map<string, Proposal>();
  if (raw === undefined) return out;
  const fail = (code: string, ref: string, detail: string) => errors.push({ code, ref, detail });
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    fail("proposal_invalid", "new-exercises.json", String(e));
    return out;
  }
  if (!Array.isArray(json)) {
    fail("proposal_invalid", "new-exercises.json", "must be a JSON array");
    return out;
  }
  const slugs = new Set<string>();
  json.forEach((entry, i) => {
    const parsed = ProposalSchema.safeParse(entry);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        fail("proposal_invalid", `[${i}] ${issue.path.join(".")}`, issue.message);
      }
      return;
    }
    const p = parsed.data;
    const { slug, equipment_slug } = p.exercise;
    if (CATALOG_BY_SLUG.has(slug) || Object.hasOwn(PLAN_NAME_MAP, p.plan_name)) {
      fail("proposal_in_catalog", p.plan_name, `"${slug}" or its plan name is already known`);
    } else if (isFrontLever(p)) {
      fail("proposal_in_catalog", p.plan_name, "use the front lever exercises in allowed.json");
    } else if (p.exercise.type === "skill_ladder") {
      // parsePrescription reads every skill_ladder row as HSPU.
      fail(
        "proposal_ladder",
        p.plan_name,
        "the only ladder is HSPU: propose each position as its own `timed` exercise " +
          "(or `bodyweight_reps` for reps)",
      );
    } else if (equipment_slug && !ctx.equipment.some((e) => e.slug === equipment_slug)) {
      fail("proposal_unknown_equipment", p.plan_name, `unknown equipment "${equipment_slug}"`);
    } else if (slugs.has(slug) || out.has(p.plan_name)) {
      fail("proposal_duplicate", p.plan_name, `"${slug}" or its plan name is proposed twice`);
    } else {
      slugs.add(slug);
      out.set(p.plan_name, p);
      // Kept in the map, so its rows are still parsed.
      if (isSkillPosition(p) && !p.next_step) {
        fail(
          "proposal_next_step",
          p.plan_name,
          'add "next_step": {"position": "the next harder position", "when": "a measurable gate"}',
        );
      }
    }
  });
  return out;
}

/** Re-reads the rows of proposed exercises with their type, as if the catalog had them. */
function withProposals(plan: ParsedPlan, proposals: Map<string, Proposal>): ParsedPlan {
  const added = new Map<string, CatalogExercise>();
  const items = plan.items.map((item): ParsedItem => {
    const p = proposals.get(item.plan_name);
    if (!p) return item;
    const exercise: CatalogExercise = { ...p.exercise, review_note: null };
    added.set(exercise.slug, exercise);
    const week = plan.weeks.find((w) => w.week === item.week);
    let next: ParsedItem = { ...item, exercise_options: [exercise.slug], tags: p.tags };
    if (item.sub_item === 0) {
      const {
        flags,
        modifiers,
        extras: _e,
        leftover: _l,
        options_from_text,
        ...fields
      } = parsePrescription(item.prescription_raw, { types: [exercise.type] });
      next = { ...next, ...fields, modifiers, flags };
      if (options_from_text.length > 0) {
        next.flags.push({ code: "or_option_unclear", detail: "Options are not allowed here." });
      }
    }
    return {
      ...next,
      ...computeRir({
        options: [exercise],
        modifiers: next.modifiers,
        weekIsDeload: week?.is_deload ?? false,
      }),
    };
  });
  return { ...plan, items, exercises: [...plan.exercises, ...added.values()] };
}

export const ROW_KEYS = ["block", "exercise", "prescription", "rest", "priority", "note", "time"];
const CLASS_NAME = "Calisthenics class";
/** The parser's regexes are quadratic on long digit runs, so long text is refused before parsing. */
const MAX_TEXT = 300;
const MAX_TEST_WEEKS = 2;

/** Problems the importer cannot report: it drops unknown fields and would hang or crash on these. */
function rowProblems(json: unknown): { fatal: Finding[]; other: Finding[] } {
  const fatal: Finding[] = [];
  const other: Finding[] = [];
  const weeks = (json as { weeks?: unknown } | null)?.weeks;
  for (const [i, week] of (Array.isArray(weeks) ? weeks : []).entries()) {
    const days = Object.entries((week as { days?: object } | null)?.days ?? {});
    for (const [day, rows] of days) {
      for (const [j, row] of (Array.isArray(rows) ? rows : []).entries()) {
        if (typeof row !== "object" || row === null) continue;
        const ref = `weeks.${i}.${day}.${j}`;
        for (const [key, value] of Object.entries(row)) {
          if (!ROW_KEYS.includes(key)) {
            other.push({ code: "unknown_field", ref, detail: `"${key}" is not a plan field` });
          }
          if (typeof value === "string" && value.length > MAX_TEXT) {
            fatal.push({
              code: "text_too_long",
              ref,
              detail: `${key}: over ${MAX_TEXT} characters`,
            });
          }
        }
        const name = (row as { exercise?: unknown }).exercise;
        if (typeof name === "string" && name in {}) {
          fatal.push({ code: "unknown_exercise", ref, detail: `"${name}" is not a usable name` });
        }
      }
    }
  }
  return { fatal, other };
}

interface RawShape {
  duration_weeks?: unknown;
  start_date: string;
  weeks: { week: number; phase: string; days: Record<string, unknown> }[];
}

function emptyStats(): CheckResult["stats"] {
  return {
    weeks: 0,
    rows: 0,
    hard_sets_per_week: [],
    sets_per_muscle_group: {},
    timed_sets_per_muscle_group: {},
    max_day_minutes: 0,
  };
}

function run(raw: string, ctx: CheckContext, proposalsRaw: string | undefined): CheckResult {
  const errors: Finding[] = [];
  const review: Finding[] = [];
  const error = (code: string, ref: string, detail: string) => errors.push({ code, ref, detail });
  const stats = emptyStats();
  const done = (): CheckResult => ({
    status: errors.length > 0 ? "fail" : review.length > 0 ? "needs_review" : "pass",
    errors,
    review,
    stats,
  });

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    error("invalid_json", "plan", String(e));
    return done();
  }

  const problems = rowProblems(json);
  errors.push(...problems.fatal, ...problems.other);
  if (problems.fatal.length > 0) return done();

  let built: ParsedPlan;
  try {
    built = buildPlan(raw, { equipment: ctx.equipment, hspuLadder: ctx.hspuLadder });
  } catch (e) {
    if (!(e instanceof z.ZodError)) throw e;
    for (const i of e.issues) error("schema", i.path.join(".") || "plan", i.message);
    return done();
  }

  const shape = json as RawShape;
  const c = ctx.constraints;
  stats.weeks = shape.weeks.length;

  if (shape.weeks.length !== c.weeks) {
    error("week_count", "weeks", `${shape.weeks.length} weeks, need ${c.weeks}`);
  }
  shape.weeks.forEach((w, i) => {
    if (w.week !== i + 1) error("week_numbering", `weeks.${i}`, `week ${w.week}, need ${i + 1}`);
  });
  if (shape.duration_weeks !== undefined && shape.duration_weeks !== shape.weeks.length) {
    error("duration_mismatch", "duration_weeks", `${String(shape.duration_weeks)} != weeks`);
  }
  if (new Date(`${shape.start_date}T00:00:00Z`).getUTCDay() !== 1) {
    error("start_not_monday", "start_date", shape.start_date);
  }
  if (shape.start_date !== c.start_date) {
    error("start_mismatch", "start_date", `${shape.start_date}, need ${c.start_date}`);
  }

  let sinceDeload = 0;
  for (const w of shape.weeks) {
    const ref = `week ${w.week}`;
    for (const key of Object.keys(w.days)) {
      if (!(DAY_KEYS as readonly string[]).includes(key)) error("unknown_day", ref, key);
    }
    for (const day of DAY_KEYS) {
      if (!Object.hasOwn(w.days, day)) error("missing_day", ref, day);
      else if ((w.days[day] as unknown[]).length === 0) error("empty_day", ref, day);
    }
    if (w.phase.trim() === "") error("phase_name", ref, "phase is empty");
    if (/de-?load|test/i.test(w.phase) && w.phase !== DELOAD_PHASE && w.phase !== TEST_PHASE) {
      error("phase_name", ref, `"${w.phase}" must be exactly "Deload" or "Test"`);
    }
    // A test week is neither a training week nor a deload.
    if (w.phase === DELOAD_PHASE) sinceDeload = 0;
    else if (w.phase !== TEST_PHASE && ++sinceDeload === c.max_weeks_between_deloads + 1) {
      error("deload_gap", ref, `more than ${c.max_weeks_between_deloads} weeks with no Deload`);
    }
  }

  const tests = shape.weeks.filter((w) => w.phase === TEST_PHASE).length;
  if (tests > MAX_TEST_WEEKS) {
    error("too_many_tests", "weeks", `${tests} Test weeks, at most ${MAX_TEST_WEEKS}`);
  }

  const proposals = readProposals(proposalsRaw, ctx, errors);
  const used = new Set(built.items.map((i) => i.plan_name));
  for (const [name, p] of proposals) {
    if (!used.has(name)) {
      error("proposal_unused", name, "no plan row uses this name");
      continue;
    }
    // Before the reason: the report cuts long details.
    const next = p.next_step ? `next: ${p.next_step.position} when ${p.next_step.when}. ` : "";
    review.push({
      code: "new_exercise",
      ref: p.exercise.slug,
      detail: `"${name}": ${next}${p.reason} (add it to exercise-catalog.ts to accept)`,
    });
    if (isSkillPosition(p) && !built.items.some((i) => i.week === 1 && i.plan_name === name)) {
      error("position_by_date", name, BY_DATE);
    }
  }

  const resolved = applyOverrides(withProposals(built, proposals), {
    source_hash: built.source_hash,
    items: {},
  });
  const { items, weeks, exercises } = resolved.plan;
  stats.rows = items.filter((i) => i.sub_item === 0).length;
  checkPositions(items, c.current_positions, error);
  const ladder = new Map(ctx.hspuLadder.map((s) => [s.slug, s.order]));
  checkMaxes(items, weeks, c.current_maxes, ladder, error, review);
  const pullUpMax = c.current_maxes?.find((m) => m.exercise === "pull_up")?.reps;
  if (pullUpMax !== undefined && pullUpMax < PULL_UP_GATE) {
    const replaced = items.filter((i) => {
      const w = weeks.find((x) => x.week === i.week);
      const kept = w?.is_deload || w?.is_test || i.modifiers.includes("easy");
      return i.sub_item === 0 && i.exercise_options[0] === "pull_up" && !kept;
    });
    if (replaced.length > 0) {
      review.push({
        code: "pull_up_replaced",
        ref: "pull_up",
        detail:
          `max ${pullUpMax}: the app replaces rows without "easy" by its own sets ` +
          `(week ${[...new Set(replaced.map((i) => i.week))].join(", ")})`,
      });
    }
  }

  for (const item of items) {
    const ref = `${item.key} ${item.plan_name}`;
    for (const flag of item.flags) {
      (isBlockingFlag(flag, item) ? errors : review).push({
        code: flag.code,
        ref,
        detail: `${flag.detail} ("${item.prescription_raw}")`,
      });
    }
    const isClassTime = item.time_raw === "Class" && item.plan_name === CLASS_NAME;
    const [from, to] = [item.time_min_min, item.time_min_max];
    if (item.sub_item === 0 && !isClassTime && !(from && to && from <= to)) {
      error("bad_time", ref, `cannot use time "${item.time_raw}"`);
    }
    if ([item.sets_min, item.reps_min, item.duration_s_min, item.hiit?.rounds].includes(0)) {
      error("zero_volume", ref, `"${item.prescription_raw}"`);
    }
    const options = item.exercise_options;
    if (options.length > 0 && options.every((s) => c.avoid_exercises.includes(s))) {
      error("avoided_exercise", ref, options.join(", "));
    }
  }

  // Item flags were handled above; the rest are equipment, ladder and catalog notes.
  for (const issue of resolved.open_issues) {
    if (issue.scope === "item") continue;
    if (issue.scope === "exercise") {
      review.push({ code: "exercise_note", ref: issue.ref, detail: issue.detail });
    } else error(issue.scope, issue.ref, issue.detail);
  }

  const catalog = new Map(exercises.map((e) => [e.slug, e]));
  let lastTraining: number | null = null;
  let lastBuild: { week: number; hard: number } | null = null;
  let topStep: { slug: string; order: number; ref: string } | null = null;
  weeks.forEach((w, index) => {
    const own = items.filter((i) => i.week === w.week);
    const build = !w.is_deload && !w.is_test;
    let hard = 0;
    for (const item of own) {
      const exercise = catalog.get(item.exercise_options[0] ?? "");
      if (!exercise) continue;
      const counted = VOLUME_TYPES.includes(exercise.type);
      if (!counted && exercise.type !== "timed") continue;
      const sets = item.sets_max ?? 0;
      const byGroup = counted ? stats.sets_per_muscle_group : stats.timed_sets_per_muscle_group;
      byGroup[exercise.muscle_group] ??= weeks.map(() => 0);
      const perWeek = byGroup[exercise.muscle_group] as number[];
      perWeek[index] = (perWeek[index] ?? 0) + sets;
      if (counted) hard += sets;
    }
    stats.hard_sets_per_week.push(hard);

    if (build && w.phase !== TAPER_PHASE) {
      if (lastBuild && hard < lastBuild.hard * 0.8) {
        review.push({
          code: "volume_drop",
          ref: `week ${w.week}`,
          detail:
            `${hard} hard sets, week ${lastBuild.week} has ${lastBuild.hard}: ` +
            "explain it in rationale.md",
        });
      }
      lastBuild = { week: w.week, hard };
    }
    if (build) {
      // The app takes the last logged step as the current one, so a lower one later is a step back.
      const inOrder = WEEKDAYS.flatMap((day) => own.filter((i) => i.weekday === day));
      for (const item of inOrder) {
        const before = topStep;
        const order = ladder.get(item.hspu_step ?? "");
        if (order === undefined) continue;
        const ref = `${item.key} ${item.plan_name}`;
        if (before && order < before.order) {
          error("hspu_step_back", ref, `${item.hspu_step} after ${before.slug} (${before.ref})`);
        }
        if (!topStep || order > topStep.order) {
          topStep = { slug: item.hspu_step as string, order, ref: item.key };
        }
      }
    }

    if (!w.is_deload) lastTraining = hard;
    else if (lastTraining !== null && hard >= lastTraining) {
      error(
        "deload_not_lighter",
        `week ${w.week}`,
        `${hard} hard sets, the last training week has ${lastTraining}`,
      );
    }

    for (const [n, day] of WEEKDAYS.entries()) {
      const rows = own.filter((i) => i.weekday === day && i.sub_item === 0);
      const template = c.week_template?.[DAY_KEYS[n] as (typeof DAY_KEYS)[number]];
      if (template) {
        for (const tag of w.is_test ? [] : template.must_have) {
          if (!rows.some((r) => r.tags.includes(tag))) {
            error("day_focus_missing", `week ${w.week} ${day}`, `no row tagged ${tag}`);
          }
        }
        const { only } = template;
        for (const r of only ? rows : []) {
          if (!r.tags.some((t) => only?.includes(t))) {
            error("day_focus_other", `${r.key} ${r.plan_name}`, `this day is only ${only}`);
          }
        }
      }
      if (day === "thu" && c.thursday_class) {
        for (const name of [CLASS_NAME, "Thursday exposure"]) {
          if (!rows.some((r) => r.plan_name === name)) {
            error("missing_class", `week ${w.week}`, `Thursday has no "${name}" row`);
          }
        }
      }
      // The class itself has no minutes, so only extra rows count on that day.
      const minutes = rows.reduce((sum, r) => sum + (r.time_min_max ?? 0), 0);
      stats.max_day_minutes = Math.max(stats.max_day_minutes, minutes);
      if (minutes > c.max_session_min) {
        error("session_too_long", `week ${w.week} ${day}`, `${minutes} > ${c.max_session_min} min`);
      }
    }
  });
  const training = weeks.flatMap((w, i) =>
    w.is_deload || w.is_test || w.phase === TAPER_PHASE ? [] : [{ week: w.week, i }],
  );
  for (const muscle of MAJOR_GROUPS) {
    const none = training.filter(({ i }) => !stats.sets_per_muscle_group[muscle]?.[i]);
    if (none.length === 0) continue;
    review.push({
      code: "muscle_group_missing",
      ref: muscle,
      detail:
        `no hard sets in week ${none.map((w) => w.week).join(", ")}: ` +
        "explain in rationale.md which other work covers it",
    });
  }
  return done();
}

export function checkDraft(raw: string, ctx: CheckContext, proposalsRaw?: string): CheckResult {
  try {
    return run(raw, ctx, proposalsRaw);
  } catch (e) {
    return {
      status: "fail",
      errors: [{ code: "internal_error", ref: "plan", detail: String(e) }],
      review: [],
      stats: emptyStats(),
    };
  }
}

const EXAMPLES_PER_CODE = 5;

function group(title: string, list: Finding[]): string[] {
  const byCode = new Map<string, Finding[]>();
  for (const f of list) byCode.set(f.code, [...(byCode.get(f.code) ?? []), f]);
  return [
    `${title}: ${list.length}`,
    ...[...byCode].flatMap(([code, all]) => [
      `  ${code} (${all.length})`,
      ...all.slice(0, EXAMPLES_PER_CODE).map((f) => `    - ${f.ref}: ${f.detail.slice(0, 200)}`),
      ...(all.length > EXAMPLES_PER_CODE ? [`    … ${all.length - EXAMPLES_PER_CODE} more`] : []),
    ]),
  ];
}

function perGroup(title: string, byGroup: Record<string, number[]>): string[] {
  const groups = Object.keys(byGroup).sort();
  if (groups.length === 0) return [];
  return [title, ...groups.map((g) => `  ${g}: ${byGroup[g]?.join(" ")}`)];
}

export function formatReport(r: CheckResult): string {
  return [
    `Status: ${r.status}`,
    ...group("Errors", r.errors),
    ...group("Review items", r.review),
    `Weeks: ${r.stats.weeks}, rows: ${r.stats.rows}, longest day: ${r.stats.max_day_minutes} min`,
    `Hard sets per week: ${r.stats.hard_sets_per_week.join(" ")}`,
    ...perGroup(
      "Hard sets per muscle group, per week (timed holds are not counted):",
      r.stats.sets_per_muscle_group,
    ),
    ...perGroup("Timed sets per muscle group, per week:", r.stats.timed_sets_per_muscle_group),
  ].join("\n");
}
