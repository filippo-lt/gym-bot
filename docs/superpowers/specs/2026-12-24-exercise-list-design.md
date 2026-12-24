# Exercise list and front lever steps

Goal: about 100 real exercises the bot and the plan writer know, and the front lever as one exercise per position. Data is in `src/plan-import/exercise-library.ts` (already written; do not change the choices).

## Decisions

1. **Catalog.** `CATALOG` = the 32 entries of the first plan, unchanged and first, then `LIBRARY`. `PLAN_NAME_MAP` gets one entry per library exercise: plan name = exercise name, one option, its tags, no variant. The first plan's `resolved_hash` must not change (it is seeded in production; a change would make `plan:seed` refuse).
2. **Front lever.** No second ladder. One `timed` exercise per position. `FRONT_LEVER_STEPS` holds the order and the gate (all sets at `gate_s` seconds, clean, in `SKILL_GATE_SESSIONS` sessions in a row). The bot does not move the lifter by itself; `src/plan-agent/` will read the data later (another change). Leave `src/plan-agent/` alone; in its tests, only rename a proposed slug or name that is now in the catalog to a skill that is not (for example planche).
3. **Getting it into a database.** `plan:seed` only writes exercises that a plan uses. New `src/db/seed-exercises.ts` `seedExercises(db, { equipment, exercises, dryRun })` and `pnpm exercises:seed [--dry-run]` (`scripts/exercises-seed.ts`, strict args, same shape as `scripts/plan-seed.ts`). One transaction. **Insert only**: it never changes an existing row, in `exercises` or `equipment` (an equipment row may hold his own numbers). An exercise whose slug is free but whose name or alias equals (after `normalizeAlias`) the name or an alias of an existing exercise is not inserted and is reported, because two rows with one name would split his history (he may have created one by a swap). Result: inserted slugs, existing count, skipped `{slug, clashesWith}`. A second run inserts nothing.
4. **Equipment.** Three new rows in `seed/equipment.json`: `kettlebell` "Kettlebell (per hand)" step 4; `stack_machine` "Weight-stack machine" step 5; `plate_machine` "Plate-loaded machine (plates only)" step 5; the other fields null. These steps are guesses to confirm. Regenerate `seed/plan.parsed.json` and the review files only if `pnpm plan:parse` changes them.
5. **Alternatives** (`src/queries/alternatives.ts`). Today only exercises planned in the current version are found. Add the exercises in the database that the catalog in code says have a shared movement tag (from `PLAN_NAME_MAP`; an OR entry counts only when its options share one muscle group and one tag; the `NON_MOVEMENT_TAGS` stay out). `movementTags` falls back to the catalog's tags when the exercise was never planned. When there is no movement tag at all (curls, flies), use the same muscle group among exercises of types weighted, bodyweight_reps, bodyweight_plus or timed. A front lever position has no movement tag: its alternatives are the other `skill_strength` back exercises only. Order: same muscle group first, then planned in the current version, then name. Cap 15. Must also work when there is no plan version.
6. **/chart menu** (`src/bot/bot.ts` `mainLifts`): only main lifts with at least one log group, so new lifts with no data do not add dead buttons.
7. **Voice.** `sttVocabularyPrompt` cuts at 600 characters, so most new names would be cut. Leave out types warmup, mobility, class, recovery and hiit when building the list (in `logging-flow.ts` or a small pure helper).

8. **Similar names** (`judgeGivenSlug`). With many exercises that share a word, a slug from the model is refused when another exercise fits the user's words better (it was: twice as well). The bot then asks. Ties in the question keep the catalog's order.

Known limits: chin-ups, dips and other `bodyweight_reps` exercises take no added weight; the voice prompt has room for about 35 names; good form of a hold is not logged.

## Tests

- 100 catalog entries that are not warmup, mobility, recovery or class; unique slugs; every normalized name, slug and alias belongs to exactly one exercise; every library row has equipment that exists in `seed/equipment.json` when it is loaded; no library exercise is `bodyweight_plus` or `skill_ladder`.
- The first plan's `resolved_hash` equals the value before this change (hard-code it).
- For every catalog exercise `judgeGivenSlug(name, itself, CATALOG)` and each alias gives `ok` with its slug; the existing phrasing cases still pass; "front lever" does not resolve silently to one position without a slug.
- Front lever steps: slugs exist, are `timed`, orders 1..5, only the last has no gate. "4 × 8–12s" parses without a flag for each.
- db: `seedExercises` inserts all on an empty and on a seeded database, second run nothing, dry run nothing, keeps a changed existing row and equipment step, reports a name clash. A swap to a new exercise and a log of a tuck front lever hold in seconds work after it.
- db: alternatives for bench press, curl, front lever; no plan version.
- /chart menu query.

Docs: CLAUDE.md (commands, plan import), SPEC.md where the exercise list or commands are described, docs/STATUS.md (a short section: in a PR, not deployed; run `pnpm exercises:seed` on production after the deploy with the owner's OK; also correct the "Two plans" heading: it is merged to `dev`, not deployed), docs/SETUP.md if it lists seed commands.
