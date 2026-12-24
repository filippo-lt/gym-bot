/** The input of the plan agent: a training export plus goals. Zod only; no I/O. */
import { z } from "zod";
import { CATALOG_BY_SLUG } from "../plan-import/exercise-catalog.js";
import type { HspuStep } from "../plan-import/types.js";

const isoDate = z.iso.date();
const num = z.number().nullable();

const exerciseSlug = z.string().refine((s) => CATALOG_BY_SLUG.has(s), "unknown exercise slug");

export const ConstraintsSchema = z.strictObject({
  start_date: isoDate.refine((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1, "not a Monday"),
  weeks: z.literal(12),
  max_session_min: z.number().int().positive(),
  thursday_class: z.boolean(),
  max_weeks_between_deloads: z.number().int().positive(),
  avoid_exercises: z.array(exerciseSlug),
});
export type Constraints = z.infer<typeof ConstraintsSchema>;

/** HSPU steps are checked against the ladder, so the schema is built from it. */
export function trainingExportSchema(ladder: HspuStep[]) {
  const steps = new Set(ladder.map((s) => s.slug));
  return z.strictObject({
    synthetic: z.boolean(),
    as_of: isoDate,
    goals: z.strictObject({ primary: z.string(), secondary: z.string(), notes: z.string() }),
    constraints: ConstraintsSchema,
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
        sets: z.array(
          z.strictObject({
            reps: num,
            load_kg: num,
            added_kg: num,
            assist_kg: num,
            rir: num,
            duration_s: num,
            clean: z.boolean().nullable(),
          }),
        ),
      }),
    ),
    readiness: z.array(
      z.strictObject({ date: isoDate, level: z.enum(["GREEN", "YELLOW", "RED"]) }),
    ),
    classes: z.array(
      z.strictObject({ date: isoDate, heavy: z.array(z.enum(["pull", "push", "legs"])) }),
    ),
  });
}

export type TrainingExport = z.infer<ReturnType<typeof trainingExportSchema>>;
