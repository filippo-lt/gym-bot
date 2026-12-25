# Training reviews

Coach, part 2. The owner approved the coach design on 24 Dec 2026: a review comes on request and at the end of each training phase, it is one normal Claude call in the background, it covers what improved, what is stuck, how tired the lifter was, and one or two things to change, and the coach has its own budget of $10 a month.

## What the user sees

1. `/review` shows period buttons: this phase, the last 4 weeks, the whole plan (between two plans: the last plan and its last phase). In chat, "how is my training going?" or "review my training" gives the same buttons. Asking never starts a paid call; the tap does.
2. The message becomes "Working on your review of <period>. You can keep logging."
3. The review arrives as one message, usually within two minutes.
4. After the last week of a phase, the review comes by itself on Sunday.

One review runs at a time. If it fails or the budget is used up, the bot says so and shows nothing half done.

## Who decides

- **Code:** the period, every fact and number the model gets, the trend labels, the message layout, the money.
- **Model:** which facts matter, why, and one or two changes. It has no tools, no database access, and nothing it writes is used for loads or changes the plan.
- **Numbers:** a line with a number that is not in the facts gets "(coach's estimate)" at its end (`checkNumbers`).

## Periods

- A phase block is a run of consecutive weeks with one phase name (`groupPhases`), and a one-week phase (deload, taper, test) belongs to the block before it. The first plan gives weeks 1-4, 5-8, 9-12.
- Weeks and dates come from `effective.ts` for the version that owns the date, never from `plans.weeks`.
- A period never starts before its plan and never reaches into the future: its end is the smaller of its last day and today.
- No logged sets in the period: "Nothing logged in that period", no paid call.

## Facts (`src/review/facts.ts`)

Read only, sequential reads, through the progression loaders and the chart series; the plan only through `effective.ts`. No free-text notes, no raw class text, no photo ids.

- Period, plan week numbers, phase names, deload and test weeks.
- Per week: whether it is still in progress, planned training days (not today while nothing is logged, not days with only mobility), days trained, planned items skipped, sets per muscle group.
- Per exercise with a log in the period (most sessions first, at most 20): one short line per session (at most 8, evenly the newest), first, best and latest e1RM or best reps / hold / HSPU step, and a trend label computed in code:
  - needs at least 3 comparable sessions (not deload, test, unclean or split-unknown), else `not enough data`;
  - `improving` when the best of the last two beats the best before them by more than 1% (or by at least 1 rep / 1 second);
  - `down` when it is more than 3% lower (or by at least 2 reps / 2 seconds, and more than 3%);
  - else `stuck`, with the date of the best session.
- Pull-up gate and HSPU step now.
- Readiness: count of GREEN, YELLOW and RED days, and the dates of YELLOW and RED ones.
- Thursday class: how often reported, and the heavy groups.
- Bodyweight: first and latest in the period.
- Goals, limitations and preferences saved in memory.
- What comes next: the next block of the plan (or the next plan): dates, phase names, exercise names of its first week.
- The previous review's improved / stuck / changes, with its date, so the coach can say what happened since.

## Goals

`memory_items` gets the kind `goal` ("my goal is 10 clean pull-ups"), saved with the same confirm card, listed and deleted in `/memory`, and sent with every message like limitations. With no goal saved, a review says once: tell me your goal and the next review will use it.

## The call (`src/review/coach.ts`)

- Model `COACH_MODEL`, default `claude-opus-5-6`, adaptive thinking, effort `medium`, structured output (`output_config.format`), `max_tokens` 8000, no SDK retry (a retry is paid again), timeout 65 s or the time left.
- Output: `summary` (1-2 sentences), `improved` (0-4), `stuck` (0-3), `fatigue` (1-2 sentences), `changes` (0-2: what, why). Short, simple English.
- Rules in the prompt: only the facts; say when data is thin; never diagnose; pain means "stop and see a professional"; never give a working load for a next session; suggest changes, never claim one was made; a missed session is a fact, not a fault.
- Anything but a complete, valid answer is a failure.

## Money

- Tokens and cost of each call are stored on the review row, not in `usage_logs`: a review never uses the daily chat limit.
- `COACH_MONTHLY_USD_CAP`, default 10. Before a call, code adds a reserve for the largest possible call to the month's cost; over the cap: refused, with the date it resets.
- Prices per model are a table in code; an unknown model is counted at the highest price in it.
- A call that was started and whose usage is unknown (timeout, crash) counts as the reserve.
- `/usage` shows a coach line.

## The job (`reviews` table, migration)

`id, trigger (asked | phase_end), plan_id, from_date, to_date, label, status (queued | running | ready | sent | failed), chat message id, claimed_at, attempts, result jsonb, error, model, input_tokens, output_tokens, cost_usd, created_at, finished_at`. RLS on, like every table. A partial unique index allows one open (`queued` / `running` / `ready`) `asked` row, and one `phase_end` row per plan and period.

- `runReviews(db, send, deadline)`: claim one row atomically (`queued`), mark it `running` before the paid call, save the result as `ready`, send, mark `sent`.
- The paid call happens at most once per row. A `running` row older than 5 minutes is `failed` (it is not paid again); a `ready` row that was not sent is sent on the next run, with no new call.
- It runs after `processChat` in the webhook's `waitUntil`, so the chat lease is free and logs go through, and again in the 15-minute tick as the fallback (after the inbox sweep). It needs 75 s left in the invocation, else the row waits for the next one.
- `phase_review` job, Sunday 10:00-18:00 Rome: when that Sunday is the last day of a phase block and something was logged in it, it inserts the row.
- A failure is told once, in plain words, with "/review to try again".

## Limits

- No card that applies a suggested change; the user writes it ("swap X for Y") as today. 
- No coach notes in the daily chat yet.
- Asked and phase-end reviews of the same period are both possible; both are paid.
