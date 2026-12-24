import { normalizeAlias } from "../logging/memory.js";
import type { CatalogExercise, Equipment } from "../plan-import/types.js";
import * as schema from "./schema/index.js";
import { type Db, SeedConflictError } from "./seed-plan.js";

export interface ExerciseSeedSummary {
  inserted: string[];
  existing: number;
  /** Not inserted: another exercise already answers to its name or an alias. */
  skipped: { slug: string; clashesWith: string }[];
}

class DryRunRollback extends Error {
  constructor(readonly summary: ExerciseSeedSummary) {
    super("dry run rollback");
  }
}

const labels = (x: { name: string; aliases: string[] }) =>
  [x.name, ...x.aliases].map(normalizeAlias);

/** Adds the catalog's missing exercises and equipment; never changes an existing row. */
export async function seedExercises(
  db: Db,
  opts: { equipment: Equipment[]; exercises: CatalogExercise[]; dryRun?: boolean },
): Promise<ExerciseSeedSummary> {
  try {
    return await db.transaction(async (tx) => {
      for (const e of opts.equipment) {
        await tx
          .insert(schema.equipment)
          .values({
            slug: e.slug,
            name: e.name,
            baseKg: e.base_kg,
            stepKg: e.step_kg,
            discreteValues: e.discrete_values,
            bands: e.bands,
          })
          .onConflictDoNothing({ target: schema.equipment.slug });
      }
      const equipmentIds = new Map(
        (
          await tx
            .select({ id: schema.equipment.id, slug: schema.equipment.slug })
            .from(schema.equipment)
        ).map((r) => [r.slug, r.id]),
      );

      const rows = await tx
        .select({
          slug: schema.exercises.slug,
          name: schema.exercises.name,
          aliases: schema.exercises.aliases,
        })
        .from(schema.exercises);
      const slugs = new Set(rows.map((r) => r.slug));
      const owners = new Map(rows.flatMap((r) => labels(r).map((l) => [l, r.slug])));

      const summary: ExerciseSeedSummary = { inserted: [], existing: 0, skipped: [] };
      for (const x of opts.exercises) {
        if (slugs.has(x.slug)) {
          summary.existing += 1;
          continue;
        }
        const clash = labels(x)
          .map((l) => owners.get(l))
          .find((slug) => slug !== undefined);
        if (clash !== undefined) {
          summary.skipped.push({ slug: x.slug, clashesWith: clash });
          continue;
        }
        const equipmentId = x.equipment_slug ? equipmentIds.get(x.equipment_slug) : null;
        if (equipmentId === undefined) {
          throw new SeedConflictError(
            `Unknown equipment slug "${x.equipment_slug}" (exercise ${x.slug})`,
          );
        }
        await tx.insert(schema.exercises).values({
          slug: x.slug,
          name: x.name,
          aliases: x.aliases,
          muscleGroup: x.muscle_group,
          type: x.type,
          loadBasis: x.load_basis,
          equipmentId,
          isMainLift: x.is_main_lift,
        });
        summary.inserted.push(x.slug);
        slugs.add(x.slug);
        for (const l of labels(x)) owners.set(l, x.slug);
      }

      if (opts.dryRun) throw new DryRunRollback(summary);
      return summary;
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return error.summary;
    throw error;
  }
}
