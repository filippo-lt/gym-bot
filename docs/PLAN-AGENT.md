# Plan agent (prototype)

A Claude Managed Agent writes a draft of the next 12-week training plan. You read the draft and
decide. It is not connected to Telegram, the database or production.

## Flow

```mermaid
flowchart TD
  A[Training export + goals] --> B[Host: summary.json, allowed.json, checker]
  B --> C[Upload files, start one session with a cost cap]
  C --> D[Agent reads the files and writes a generator script]
  D --> E[Agent runs the checker and fixes errors]
  E --> F[Grader scores the draft against the rubric, max 3 rounds]
  F -->|needs work| D
  F --> G[Host downloads plan.json and rationale.md]
  G --> H{Host runs the checker again}
  H -->|fail| I[Not usable]
  H -->|pass or needs_review| J[You read it]
```

The agent's sandbox has no internet and no secrets. Web search and web fetch are off.

## Commands

```bash
pnpm plan:agent sample                  # made-up history → .plan-agent/sample-export.json
pnpm plan:agent prepare [--export f]    # every file the agent would get → .plan-agent/prepared/
pnpm plan:agent check <plan.json> [--new new-exercises.json] [--context context.json]
pnpm plan:agent run --export f --spend [--budget 3] [--model …] [--allow-real-data]
```

`sample`, `prepare` and `check` are offline and free.

`run` needs `ANTHROPIC_API_KEY` and costs money. Results go to `.plan-agent/runs/<session>/`:
`plan.json`, `rationale.md`, `new-exercises.json` (only if proposed), `check.json` and
`metrics.json` (times, tokens, cost, grader results). The Console link is printed at the start.

The agent and environment are created once. Their ids are in `.plan-agent/state.json`. If you
delete them in the Console, delete this file too.

## Cost

Each run has a hard cap, by default **$3** (list price). The cap is checked before each model
request, so the last request can go a little over it. After 45 minutes the command asks the session
to stop, and warns you if it still runs.

If you stop the command with Ctrl-C, the session keeps running until it finishes or reaches the
cap. You can stop it in the Console.

## Your data

Anthropic keeps session transcripts and uploaded files until you delete them. The command does not
delete them. For real history you must add `--allow-real-data`. Never commit real history: the
repo is public.

Every run, also with made-up history, uploads the current plan from `seed/` (it is already public)
without its site address.

There is no tool yet that builds an export from the database. The format is in
`src/plan-agent/export-schema.ts`.

## Checker result

- `fail`: there is at least one error.
- `needs_review`: no errors, but some items need your yes (for example "current HSPU step" rows,
  max-rep tests, a new exercise).
- `pass`: nothing to review.

A new skill works as one exercise per position (for example tuck and advanced tuck front lever),
because the only ladder is HSPU. The bot does not move you to the next position by itself, and the
checker does not count timed holds as hard sets.

The checker reads the plan with the same code as the real plan import. It does not judge if the
training is good, and it does not read `rationale.md`. That is your job.

## Not proven yet

No real run was made. So we do not know:

- if the API accepts this setup, and where the mounted files appear;
- if the agent can write a good plan, and how many rounds it needs;
- what a run costs and how long it takes;
- if the output files are listed and downloaded as the code expects.

The runner is tested only with a fake API client.

## After a good draft

Nothing is seeded. Later work: you review the draft, answer the review items in an overrides file,
add any new exercise to `exercise-catalog.ts`, and load it as a new plan.
