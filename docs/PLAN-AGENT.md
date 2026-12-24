# Plan agent (prototype)

A Claude Managed Agent writes a draft of the next 12-week training plan. A second model reviews it
as a coach, and the agent revises it once. Then you read the draft and decide. It is not connected to Telegram or production. Only `export` touches the database, and it
only reads.

## Flow

```mermaid
flowchart TD
  A[Training export + goals] --> B[Host: summary.json, allowed.json, checker]
  B --> C[Upload files, start one session with a cost cap]
  C --> D[Agent reads the files and writes a generator script]
  D --> E[Agent runs the checker and fixes errors]
  E --> F[Grader scores the draft against the rubric, max 2 rounds]
  F -->|needs work| D
  F --> G[Host downloads the files and runs the checker again]
  G --> H[Coach review: one separate API call]
  H -->|no must or should finding| J[You read the draft and the review]
  H -->|findings| K[Same session: one revision]
  K --> L{Revision finished, changed, and no new checker errors?}
  L -->|yes| M[Revised draft, first draft kept]
  L -->|no| N[First draft]
  M --> J
  N --> J
```

The agent's sandbox has no internet and no secrets. Web search and web fetch are off.

## Coach review

Every new draft is reviewed before you see it. The host makes one Messages API call (same model as
the writer, structured output), so the reviewer has its own context.

- It gets the goals and constraints, `summary.json`, week 1 of the last block, the draft, and the
  checker's volume numbers and longest day. It never gets `rationale.md`, the reason of a proposed
  exercise or any field that is not a plan field, so it judges the draft freshly.
- It returns a verdict (`use`, `use_with_changes` or `redo`), a summary, findings (`must`,
  `should`, `optional`), what to keep and at most 3 questions for you.
- With a `must` or `should` finding, the writer gets those findings in the same session and revises
  once. It writes `coach-response.md`: how each finding was fixed, or why not.
- The fixes are **not reviewed again**. The host only runs the checker.
- The first draft is returned instead of the revision if the revision does not finish (budget,
  time, error), leaves `plan.json` unchanged, not listed or not valid JSON, or has checker errors that the first
  draft did not have.
- A review that fails (refusal, cut off, wrong shape, API error) is a `Problem:` line. You still
  get the draft. A run that stops early gets no review; use `review` for it.

## Commands

```bash
pnpm plan:agent sample                  # made-up history → .plan-agent/sample-export.json
pnpm plan:agent export --goals f [--from d] [--to d] [--out f]   # real history → .plan-agent/export.json
pnpm plan:agent prepare [--export f] [--goals f]   # every file the agent would get → .plan-agent/prepared/
pnpm plan:agent check <plan.json> [--new new-exercises.json] [--context context.json]
pnpm plan:agent run --export f [--goals f] --spend [--budget 3] [--model …] [--allow-real-data]
pnpm plan:agent review <plan.json> --export f [--goals f] [--new f] --spend [--allow-real-data] [--budget 3]
```

`sample`, `prepare` and `check` are offline and free. `export` only reads the database in
`DATABASE_URL` and is free too.

`run` and `review` need `ANTHROPIC_API_KEY` and cost money. Results of a run go to
`.plan-agent/runs/<session>/`:

- `plan.json`, `rationale.md`, `new-exercises.json` (only if proposed): the draft to use.
- `coach-review.json` and `coach-review.md`; `coach-response.md` if the writer answered.
- `first-draft/` when a revision is used, `rejected-revision/` when one was written but not used.
- `check.json` and `metrics.json` (times, tokens, cost, grader results).

The Console link is printed at the start, the verdict and the `must` and `should` findings at the
end. `review` runs only the coach review, on a plan that exists, and saves it to
`.plan-agent/reviews/<time>/`. Pass `--new` if the plan came with `new-exercises.json`.

The agent and environment are created once. Their ids are in `.plan-agent/state.json`. If you
delete them in the Console, delete this file too.

## Inputs

The export holds the goals, the constraints and the logged history. The format is in
`src/plan-agent/export-schema.ts`. Three constraints are optional:

- `min_session_min`: the shortest session you want, at most `max_session_min`. It is only guidance
  for the agent. The checker does not enforce it.
- `week_template`: per day (Monday to Friday, each optional) a `focus` text, `must_have` tags and
  optionally `only` tags. The tags are the ones of the plan names in `allowed.json`.
- `current_positions`: the front lever positions you can do today, as catalog slugs (for example
  `["front_lever_tuck"]`). The hardest one counts.

Two more fields are optional.

- `constraints.current_maxes`: what you can do today. One entry per exercise (catalog slug), with
  `reps` or `seconds`. `hspu` also needs `step` (a slug of `seed/hspu-ladder.json`), one entry per
  step.
- `goals.feedback`: lessons about earlier plans, each with `date`, `source` (`lifter`, `coach` or
  `external`) and `text` (up to 500 characters). The writer and the reviewer read them.

An invented example:

```json
"goals": {
  "primary": "…", "secondary": "…", "notes": "…",
  "feedback": [
    { "date": "2026-03-01", "source": "lifter", "text": "The first weeks had sets at my maximum." }
  ]
},
"constraints": {
  "current_maxes": [
    { "exercise": "dip", "reps": 20 },
    { "exercise": "front_lever_tuck", "seconds": 25 },
    { "exercise": "hspu", "step": "pike_push_up", "reps": 15 }
  ]
}
```

`--goals f` takes a JSON file `{ "synthetic": …, "goals": …, "constraints": … }`, with the same
parts as in the export. It replaces the goals and constraints of the export. The data counts as
made up only if both files say `synthetic: true`. So real goals with made-up history still need
`--allow-real-data`. Without `--export`, `prepare` uses the sample.

### Export from the database

`export` reads the logged history in one read-only snapshot and writes it in the export format.
`--goals` is required. `--from` and `--to` are dates (both included). Without them the export has
all history up to today, and `--to` becomes `as_of`. A plan must be seeded, because it gives the
plan week of each date. `--out` must be in `.plan-agent/` or outside the repo.

In the file:

- One entry per exercise and day: sets, plan week, Deload and Test flags, HSPU step, readiness.
  Where needed also `source: "import"`, `per_set_unknown`, `rir_plus`, `band`, `pad_height`,
  `bw_kg` and `readiness` (see `export-schema.ts`).
- An accepted HSPU advance with no log after it, as an entry with no sets.
- Bodyweight (the logged value, else the one stored with a session of that day), one readiness
  level per day, and the heavy groups of each class.
- `left_out`: exercises created by a swap in the bot are not in the catalog, so the agent cannot
  name them. Only the name, muscle group and number of sessions are listed.
- `synthetic` is always `false`, so `run` needs `--allow-real-data`.

Not in the file: notes, class text, class photos and their moves, distances, the plan itself and
the bot's suggestions. Exercise names in `left_out` come from what you typed. A band colour with no kg in the
equipment table is written as `unmapped`.

With `--from` in the middle of a block, the weekly numbers in the summary still start at week 1,
so the earlier weeks count as not trained. The HSPU step and bodyweight from before `--from` are not
in the export either. So use the first day of a plan as `--from`. When the log covers more than one
plan, always do this: week 1 of both plans would be added together.

`previous-plan.json` is still the seed plan from `seed/`. Changes made in the bot, such as swaps,
show only in the logged history.

The files the agent reads are written compactly, to lower the cost. In its copy of the export a
missing field means null. In `previous-plan.json` only week 1 has full rows; later rows are arrays
in the order of `row_fields`.

## Readiness, not dates

The bot does not move you to a harder skill position. You decide when you pass a gate.

- Front lever positions are catalog exercises. The agent may use a position at or below
  `current_positions` (without it, only ones used from week 1), progresses its seconds, and writes
  the gate and the next position in the row notes.
- For a new skill it may only propose positions you can train from week 1, with the next position
  and a measurable gate in the proposal's `next_step` and in the row notes.
- For HSPU it names only a step you can do today, and uses a "current step" phrase for harder work.

## Cost

`--budget` (default **$3**, list price) is the cap for everything.

- **$0.56 is kept for the review**: its worst case, 16 000 output tokens and 60 000 input tokens
  at $20 and $4 per million. A larger request is not sent (the size is estimated from its length).
- The session gets the rest: **$2.44** of $3. That includes the revision.
- A budget under $1.06 is refused for `run`, under $0.56 for `review`.

The session cap is checked before each model request, so the last request can go a little over it.
The review is priced for `claude-opus-5-6`. With another `--model` the reserve and the review cost
are wrong.

The review and the revision are **new and their cost is not measured**. Runs without them cost
close to $2 to $3, so the session cap can be reached. Then you get the draft with no review, or the
first draft with the review and no fixes. A higher `--budget` helps.

After 45 minutes (writer, review and revision together) the command asks the session to stop, and
warns you if it still runs.

If you stop the command with Ctrl-C, the session keeps running until it finishes or reaches the
cap. You can stop it in the Console. A draft downloaded before the review is already saved.

## Your data

Anthropic keeps session transcripts and uploaded files until you delete them. The command does not
delete them. For real history you must add `--allow-real-data`. Never commit real history: the
repo is public.

The review sends the goals, the history summary and the draft to the Messages API. `review` has
the same `--spend` and `--allow-real-data` guards as `run`.

Every run, also with made-up history, uploads the current plan from `seed/` (it is already public)
without its site address.

## Checker result

- `fail`: there is at least one error.
- `needs_review`: no errors, but some items need your yes (for example "current HSPU step" rows,
  max-rep tests, a new exercise, a volume drop).
- `pass`: nothing to review.

Checks on top of the plan import:

| Code | Kind | Meaning |
|---|---|---|
| `day_focus_missing` | error | Outside Test weeks, a templated day has no row with a `must_have` tag. |
| `day_focus_other` | error | A day with `only` has a row with none of those tags, also in Test weeks. |
| `hspu_step_back` | error | In a training week, a named HSPU step is below one of an earlier day or week. "Current step" rows are not compared. |
| `proposal_next_step` | error | A new skill position has no `next_step`. |
| `position_by_date` | error | A new skill position is not used in week 1. Without `current_positions`, also a front lever position. |
| `position_too_hard` | error | A front lever position is above the hardest one in `current_positions`. |
| `near_max` | error | Up to and including the first Deload (all weeks without one), a row of 2 or more sets goes over 75% of its current maximum (rounded down, at least 1). |
| `above_max` | review | After the first Deload, such a row goes over the maximum itself. |
| `pull_up_replaced` | review | With a pull-up maximum under 6, a normal row has no "easy", so the bot would replace its sets. |
| `muscle_group_missing` | review | A major muscle group has no hard sets in a training week (timed holds do not count; a `Taper` week is skipped). |
| `volume_drop` | review | A training week has over 20% fewer hard sets than the last one. Not for a week whose phase is `Taper`. |

The checker knows your front lever position only from `current_positions`. For other skills it
cannot know which position you can do today, so check that yourself.

`near_max` and `above_max` read `current_maxes`. They look only at rows whose first exercise is
that one, not at Test weeks, extra sets or single sets. An HSPU row counts for its named step; with no
named step ("Current progression") for the hardest step in `current_maxes`.

A training week is a week that is not Deload or Test. The report also prints sets per muscle group
for each week.

A new skill works as one exercise per position (for example tuck and advanced tuck planche),
because the only ladder is HSPU. The checker does not count timed holds as hard sets; it lists
them apart.

The checker reads the plan with the same code as the real plan import. It does not judge if the
training is good, and it does not read `rationale.md`. The coach review judges the training, and you
decide.

## Learning from feedback

The agents do not learn by themselves between runs. After each plan:

1. Add one entry per lesson to `goals.feedback` in your private goals file.
2. Update `current_maxes` there.
3. A lesson that is true for everyone becomes a prompt rule or a check, by pull request.

## What the first run showed

One real run with made-up history worked from start to end: 0 checker errors, 7.5 minutes, $2.84. See
[PLAN-AGENT-RUN.md](PLAN-AGENT-RUN.md). Not proven yet: real history, and how much cost and time
change between runs.

## After a good draft

Nothing is seeded. Later work: you review the draft, answer the review items in an overrides file,
add any new exercise to `exercise-catalog.ts`, and load it as a new plan.
