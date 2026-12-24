# Two plans in the database (design)

Filippo approved this on 24 Dec 2026. The next plan starts Monday 11 Jan 2027. The first one (28 Sep, 12 weeks) ended on 20 Dec 2026.

## Problem

Every reader takes the newest `plans` row by id. As soon as a second plan is seeded:

- all dates of the first plan become `before_start`, so old sessions lose their week, deload and test flags, and deload sets start to count in e1RM and drift;
- `weekly_metrics` is keyed by `(plan_week, metric)`, so a check-in of week 3 of plan 2 clashes with week 3 of plan 1, and `fridayOf` gives it the wrong date;
- "week N" in history questions and in the volume chart mixes the two plans;
- the day titles are a constant (`DAY_FOCUS`), but the new plan has yoga on Monday;
- `pnpm plan:seed` only knows one file.

## Rule: which plan owns a date

Plans are ordered by `start_date` (then id). For a date `d`:

1. The **started plan** is the plan with the highest `start_date <= d`.
2. Its version is the highest version with `effective_from <= d`, else its lowest version (as today).
3. If `d` is inside that version's weeks, that is the answer. A later plan takes over from its own start date, even if the earlier plan still has weeks left.
4. If `d` is after its last week and a later plan exists, `d` is in the **gap**: `versionFor(d)` is the lowest version of the next plan and the day is `before_start` with the next plan's start date.
5. After the last plan: `finished`, as today. Before the first plan: `before_start` of the first plan.

`src/plan/effective.ts` stays the only place that decides this. No other file may order `plans` or pick a plan.

`VersionIndex` changes:

- `versions`: all plans, ordered by plan start date, then version. `VersionInfo` as today (it already has `planId`).
- `WeekInfo` gets `planId`.
- `fridayOf(planId, week, asOf)`: Friday of that plan's week, with that plan's version effective as of `asOf` (else its lowest).
- new `startedVersionFor(d)`: version of the started plan at `d` (rule 1 and 2, ignoring rule 4); null before the first plan. For questions about the past ("plan week 5", volume chart).
- new `nextPlanAfter(planId)`: `{ planId, startDate } | null`, the next plan by start date.

## Database (one migration, generated with `pnpm db:generate`, then edited by hand for the backfill)

- `weekly_metrics.plan_id integer NOT NULL REFERENCES plans(id)`. Add nullable, backfill with the plan with the lowest `start_date` (then id), then set NOT NULL. Unique becomes `(plan_id, plan_week, metric)`.
- `plans.day_focus jsonb NULL` (`Partial<Record<Weekday, string>>`). NULL means the constant `DAY_FOCUS` (the first plan). Do not backfill.
- RLS stays on. The migration must be safe with the old code still running: old code only reads these tables, except the manual import script.

## Changes per file

| File | Change |
|---|---|
| `src/plan/effective.ts` | The rule above. `PlanDay` `rest`/`day` get `planId`. `day` gets `focus` (the plan's `day_focus[weekday]`, else `DAY_FOCUS[weekday]`; move the constant where there is no import cycle) |
| `src/bot/session.ts` | `focus` from the plan day, in `getSession` and per day in `getWeek`. A calendar week can hold days of two plans or days outside any plan: `getWeek` keeps working (such days have total 0) |
| `src/queries/plan-overview.ts` | `loadChanges` for the shown plan only. `nextTrainingDay` walks dates through the index, so the last weekend of a plan finds the first day of a plan that starts right after. Focus from the plan. New `nextPlan: { name, startDate } \| null` when a later plan than the shown one exists; `/plan` prints "Next plan: <name>, starts <day>" |
| `src/plan/swap-stage.ts`, `swap-execute.ts` | The changed plan is the one that owns the **reference date**, never the newest. "Rest of plan" touches that plan only. The search for the next session must also reach a next plan after a gap (bound = last day of the last plan). `executeSwap` recomputes the plan from the reference date inside the transaction |
| `src/plan/deload-proposal.ts` | Plan = the plan that owns `today` (stage) or the proposal's Monday (apply). Recovery reset counts only that plan's metrics. A proposal made for another plan never blocks a new one. No proposal when the longer plan would run into the next plan's start date (also re-checked on apply) |
| `src/progression/session-advice.ts` | `deloadHint` reads recovery scores of the plan that owns the date only |
| `src/progression/load-history.ts` | Metrics carry `plan_id`; `fridayOf` with it. `loadOccurrences` stops at the start of the date's own plan. History (e1RM, gate, HSPU step) keeps using all plans |
| `src/queries/read-tools.ts` | `plan_week` = week of the started plan at today. The label names the dates, as today |
| `src/charts/index.ts`, `load.ts` | Volume chart = the started plan only (rows of another plan get `week: null`). `volumeWeek` uses that plan |
| `src/jobs/morning.ts` | First weekday after a plan ends and a next plan exists (`before_start` today, session or rest on the previous weekday): send "The plan is finished. The next one starts on Mon 11 Jan." once. Otherwise as today |
| `src/bot/format.ts`, `query-format.ts` | "The plan hasn't started yet" texts stay correct in a gap: name the date |
| `src/db/import-history.ts` | Writes `plan_id` of `opts.planName`. The guard also refuses rows dated on or after the start of a later plan |
| `src/db/seed-plan.ts` | See below |
| `scripts/plan-seed.ts`, `scripts/plan-parse.ts` | `--plan <file>` and `--overrides <file>`, defaults as today. `plan:parse` with another plan file writes its own output files next to the defaults (`seed/<name>.parsed.json`, `seed/review/<name>-review.{md,csv}`), never over the first plan's |

## Seeding a second plan

`seedPlan` already keys on the plan name. For a **new** name while another plan exists, it refuses (`SeedConflictError`, nothing written) when:

- the start date is not a Monday (this check also for the first plan);
- the start date is not after the start date of every other plan;
- any `log_groups` or `session_items` row is dated on or after the start date.

`seedPlan` takes an optional `dayFocus`. It is stored on insert only and is **not** part of `ParsedPlan`, because that would change `resolved_hash` and make a re-seed of the first plan fail. The script reads `day_focus` from the plan file. Re-seeding the first plan stays a no-op, also with a second plan present.

## Out of scope

The new plan's content, new exercises, a front lever ladder, a yoga type, minutes, coach work, and any write to production.

## Tests (db project unless pure)

Fixture: plan 1 from the seed (28 Sep 2026, 12 weeks) and a small plan 2 (11 Jan 2027), plus a variant where plan 2 starts right after plan 1 and one where it starts before plan 1 ends.

1. Seeding plan 2 changes nothing for plan 1: planDayOn for every plan 1 date, session records (week, deload, test), e1RM, gate events and drift are equal before and after.
2. Gap, first day, last day, after both plans; overlap takes over on plan 2's start.
3. Metrics: same week and metric in both plans; right Friday; recovery and gate use the right dates.
4. Swap in the last days of plan 1, in the gap (goes to plan 2) and in plan 2: versions are created on the right plan only, and Undo works.
5. Deload: right plan; no proposal that would run into plan 2; an old plan's proposal does not block.
6. `/plan`, `/week`, `/today`, volume chart, `plan_week` history in plan 1, gap and plan 2; day titles per plan.
7. Morning job: finished-with-next once, silent in the gap, session on 11 Jan.
8. Seeder: every refusal, dry run, idempotent re-seed of both plans.
9. Migration: from the previous migration with metric rows to the new one, backfilled.
10. Backup and restore with two plans.
