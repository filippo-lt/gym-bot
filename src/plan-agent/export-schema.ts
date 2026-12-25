/** The input of the plan agent: a training export plus goals. Zod only; no I/O. */
import { z } from "zod";
import { CATALOG_BY_SLUG } from "../plan-import/exercise-catalog.js";
import { FRONT_LEVER_STEPS } from "../plan-import/exercise-library.js";
import type { HspuStep, Tag } from "../plan-import/types.js";

const isoDate = z.iso.date();
const num = z.number().nullable();
const level = z.enum(["GREEN", "YELLOW", "RED"]);

const exerciseSlug = z.string().refine((s) => CATALOG_BY_SLUG.has(s), "unknown exercise slug");

const position = z
  .string()
  .refine((s) => FRONT_LEVER_STEPS.some((p) => p.slug === s), "not a front lever position");

export const TAGS = [
  "skill_strength",
  "skill_practice",
  "front_lever",
  "vertical_pull",
  "vertical_press",
  "horizontal_press",
  "row",
  "hinge",
  "squat",
  "unilateral_leg",
  "core",
  "accessory",
  "prehab",
  "hiit",
  "mobility",
  "warmup",
  "recovery",
  "class",
] as const satisfies readonly Tag[];

const DaySchema = z.strictObject({
  focus: z.string(),
  must_have: z.array(z.enum(TAGS)),
  only: z.array(z.enum(TAGS)).min(1).optional(),
});

const count = z.number().int().positive();

const MaxSchema = z
  .strictObject({
    exercise: exerciseSlug,
    step: z.string().optional(),
    reps: count.optional(),
    seconds: count.optional(),
  })
  .refine((m) => (m.reps === undefined) !== (m.seconds === undefined), "give reps or seconds")
  .refine((m) => (m.exercise === "hspu") === (m.step !== undefined), {
    path: ["step"],
    message: "required for hspu, not allowed otherwise",
  });

/** Without the ladder, so step slugs are not checked: use `goalsFileSchema` or the export's. */
export const ConstraintsSchema = z
  .strictObject({
    start_date: isoDate.refine((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1, "not a Monday"),
    weeks: z.literal(12),
    max_session_min: z.number().int().positive(),
    /** Guidance for the agent only: the checker does not enforce it. */
    min_session_min: z.number().int().positive().optional(),
    thursday_class: z.boolean(),
    max_weeks_between_deloads: z.number().int().positive(),
    avoid_exercises: z.array(exerciseSlug),
    /** Skill positions the lifter can do today. The hardest one counts. */
    current_positions: z.array(position).min(1).optional(),
    /** What the lifter can do today: most reps, or longest hold, per exercise. */
    current_maxes: z
      .array(MaxSchema)
      .refine(
        (list) => new Set(list.map((m) => `${m.exercise} ${m.step}`)).size === list.length,
        "two maximums for one exercise and step",
      )
      .optional(),
    week_template: z
      .strictObject({
        Monday: DaySchema.optional(),
        Tuesday: DaySchema.optional(),
        Wednesday: DaySchema.optional(),
        Thursday: DaySchema.optional(),
        Friday: DaySchema.optional(),
      })
      .optional(),
  })
  .refine((c) => (c.min_session_min ?? 0) <= c.max_session_min, {
    path: ["min_session_min"],
    message: "over max_session_min",
  });
export type Constraints = z.infer<typeof ConstraintsSchema>;

/** Lessons about earlier plans. */
const FeedbackSchema = z.strictObject({
  date: isoDate,
  source: z.enum(["lifter", "coach", "external"]),
  text: z.string().min(1).max(500),
});

const GoalsSchema = z.strictObject({
  primary: z.string(),
  secondary: z.string(),
  notes: z.string(),
  feedback: z.array(FeedbackSchema).max(50).optional(),
});

/** HSPU steps are checked against the ladder, so these schemas are built from it. */
function constraintsSchema(ladder: HspuStep[]) {
  const steps = new Set(ladder.map((s) => s.slug));
  return ConstraintsSchema.refine(
    (c) => (c.current_maxes ?? []).every((m) => m.step === undefined || steps.has(m.step)),
    { path: ["current_maxes"], message: "unknown HSPU step" },
  );
}

/** `--goals`: goals and constraints that replace those of the export. */
export function goalsFileSchema(ladder: HspuStep[]) {
  return z.strictObject({
    synthetic: z.boolean(),
    goals: GoalsSchema,
    constraints: constraintsSchema(ladder),
  });
}
export type GoalsFile = z.infer<ReturnType<typeof goalsFileSchema>>;

export function trainingExportSchema(ladder: HspuStep[]) {
  const steps = new Set(ladder.map((s) => s.slug));
  return z.strictObject({
    synthetic: z.boolean(),
    as_of: isoDate,
    goals: GoalsSchema,
    constraints: constraintsSchema(ladder),
    bodyweight: z.array(z.strictObject({ date: isoDate, kg: z.number().positive() })),
    sessions: z.array(
      z.strictObject({
        date: isoDate,
        week: z.number().int().positive().nullable(),
        is_deload: z.boolean(),
        is_test: z.boolean(),
        exercise: exerciseSlug,
        hspu_step: z
          .string()
          .refine((s) => steps.has(s), "unknown HSPU step")
          .nullish(),
        // The optional fields are set only when they say something (see summary.ts for defaults).
        source: z.enum(["bot", "import"]).optional(),
        per_set_unknown: z.boolean().optional(),
        pad_height: z.number().optional(),
        /** The session's own bodyweight, where it differs from the `bodyweight` list. */
        bw_kg: z.number().positive().nullable().optional(),
        /** The session's own level, where it differs from the `readiness` row of its date. */
        readiness: level.nullable().optional(),
        sets: z.array(
          z.strictObject({
            reps: num,
            load_kg: num,
            added_kg: num,
            assist_kg: num,
            rir: num,
            duration_s: num,
            clean: z.boolean().nullable(),
            rir_plus: z.boolean().optional(),
            /** Band colour. With `assist_kg` null the colour has no kg yet: still assisted. */
            band: z.string().nullable().optional(),
          }),
        ),
      }),
    ),
    readiness: z.array(z.strictObject({ date: isoDate, level })),
    classes: z.array(
      z.strictObject({ date: isoDate, heavy: z.array(z.enum(["pull", "push", "legs"])) }),
    ),
    /** Work on exercises the agent's schema cannot name (created by a swap in the bot). */
    left_out: z
      .array(
        z.strictObject({
          exercise: z.string(),
          muscle_group: z.string(),
          sessions: z.number().int().positive(),
        }),
      )
      .optional(),
  });
}

export type TrainingExport = z.infer<ReturnType<typeof trainingExportSchema>>;

/** The result is made up only if both inputs are. */
export function withGoals(data: TrainingExport, file: GoalsFile): TrainingExport {
  return { ...data, ...file, synthetic: data.synthetic && file.synthetic };
}
