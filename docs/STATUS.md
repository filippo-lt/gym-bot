# Project status

Where GymBot stands, what is still open, and what comes next. Update this file at the end of every milestone or fix round. SPEC.md stays the source of truth for behaviour; this file is the progress log.

_Last updated: 25 Dec 2026 (training reviews live; coach questions built)._

## Coach questions (25 Dec 2026): PR to `dev`, not deployed

"Why do I feel X in Y?", "should my knees pass my toes?" and similar get a short text answer in chat (design: `docs/superpowers/specs/2026-12-25-coach-questions-design.md`). No migration, no new env var. `pnpm test:golden` has not been run for it (5 cases added); `pnpm coach:samples --spend` ran once on 25 Dec ($0.29, 21 answers); four weak points were fixed after it (length, hours and days as numbers, back/chest balance, Italian pain line), and the owner is rating the answers before the release; not tested in Telegram. Also: `pnpm backup` now puts the Rome time in the file names and never overwrites.

## Training reviews (25 Dec 2026): live (PRs #39, #40)

`/review` (or "how is my training going?") offers periods; a tap queues one Claude call in the background, and a phase that ends is reviewed by itself on Sunday. Training goals are a new memory kind (design: `docs/superpowers/specs/2026-12-25-reviews-design.md`). Migration `0009` was applied on 25 Dec. Two optional env vars: `COACH_MODEL` (default `claude-opus-5-6`) and `COACH_MONTHLY_USD_CAP` (default 10). `/review` is in the command menu. `pnpm test:golden` has not been run for it (3 cases added); the first real review has not been seen yet.

## Substitute buttons (25 Dec 2026): live (PRs #37, #38)

"Hack squat is busy", "instead of X" and "a machine version of X" answer with up to 3 buttons when the exercise is still open today; a tap swaps for today only, with Undo, and after logged sets the substitute takes the rest (design: `docs/superpowers/specs/2026-12-25-substitutes-design.md`). No migration, no new env var. `pnpm test:golden` has not been run for it (4 cases added). The owner tested it in Telegram on 25 Dec: it works.

## Dates with month names (25 Dec 2026): live (PRs #35, #36)

`/session 12 January`, `12 jan`, `Jan 12, 2027`, `12 jan 27` and `12/01/27` now work (found by the owner in live use). Without a year it is still the date closest to today.

## Go-live of the next plan (25 Dec 2026): live

Run in this order, each step checked: `pnpm backup`, migration `0008`, merge of `dev` to `main` (#33), `pnpm exercises:seed` (81 added, 113 in total), `pnpm plan:seed` with the next plan and its own overrides file, `pnpm telegram:setup`. Every row of the backup is unchanged. The next plan starts Mon 11 Jan 2027; until then the bot shows no session (by design, the days between two plans). The plan files are private and not in this repo.

Not tested in Telegram yet: `/show`, plan notes and the new Friday, RED and HSPU rules. Known limits: the HSPU step-up doesn't check the number of sets; dips and chin-ups can't store added weight.

## Engine rules for the next plan (24 Dec 2026): live (#32, #33)

Friday after a heavy class also reduces `vertical_pull` and `front_lever` (new tag) and offers a skip for `vertical_press`; no reduction raises sets, and timed holds are reduced too. A RED day shows the front lever at easy volume and asks for no pull-up max test (test week keeps its text). HSPU advance needs the step's own minimum reps and ignores `easy` sessions; the test row shows the plan's text. No migration.

## Show an exercise: picture and form tips (24 Dec 2026): live (#31, #33)

`/show dips`, `/show` (today's exercises as buttons) and "show me how to do a face pull" send a picture card with form tips (design: `docs/superpowers/specs/2026-12-24-show-exercise-design.md`). No migration, no new env var. **After the deploy, run `pnpm telegram:setup <url>`** so `/show` appears in the command menu. The new exercises of the list below are only found once `pnpm exercises:seed` has run.

## Coaching notes in the session (24 Dec 2026): live (#30, #33)

`/today`, `/session`, `/next` and the morning message show the plan's note under each open exercise (pain rules, stop rules, missed-day rules), and `get_session` returns it as `plan_note`. Before, a note appeared only on a heavy Thursday without advice. A swapped exercise keeps the note, prefixed with the planned exercise's name. No migration.

## Exercise list and front lever steps (24 Dec 2026): live (#28, #33)

About 100 exercises the bot and the plan writer know, and the front lever as one exercise per position (design: `docs/superpowers/specs/2026-12-24-exercise-list-design.md`). No migration. **After the deploy, run `pnpm exercises:seed` on production** (`--dry-run` first), only with the owner's OK. The three new equipment steps (kettlebell 4 kg, weight-stack machine 5 kg, plate-loaded machine 5 kg) are guesses to confirm.

## Two plans (24 Dec 2026): live (#26, #33)

Several plans can now live in one database (design: `docs/superpowers/specs/2026-12-24-two-plans-design.md`). The next plan starts Mon 11 Jan 2027; its content is not written yet. **Migration `0008` must be applied before deploying** (`pnpm db:migrate`; it backfills `weekly_metrics.plan_id` with the first plan). The old history import script stops working against the migrated database until the new code is used.

## Milestones (SPEC §8)

| # | Milestone | State | PRs |
|---|---|---|---|
| 0 | Setup (repo, TS, Drizzle + Supabase, Vercel, env) | live | #1 |
| 1 | Plan import (12-week plan, exercise catalog) | live | #1 |
| 1b | History import (old tool export → `source = import` rows) | live | #2 |
| 2 | Telegram skeleton (webhook, inbox, lease, `/today`, `/week`) | live | #2 |
| 3 | Text logging (Claude intent, cards, RIR/clean, edit/undo, aliases, write_ledger) | live | #3–#7 |
| 4 | Queries (`/next`, `/session`, `/history`, `/plan`, history/alternatives in chat, memory, number guard) | live | #8 |
| 5 | Progression + fatigue engine (suggested loads, e1RM, pull-up gate, HSPU, Friday tags, readiness, `/readiness`, `/class`, `/bw`, `/short`, `/skip`) | live, 5 weeks ahead of the 23 Nov target | #9, #10, #11 |
| 6 | Voice + photo (Whisper, blackboard parsing, Thursday flow) | live (voice and photo live-tested 18 Oct) | #12 |
| 7 | Plan changes (swaps with scope, plan versions, deload earlier) | live (tested 19 Oct; deload card not tried) | #16, #17 |
| 8 | Morning message + charts | live (tested 19 Oct; Friday class card not tried) | #13, #15 |
| 9 | Hardening (cost guard review, weekly backup, restore from backup, tool-failure messages) | live (tested 19 Oct; Sunday job on 25 Oct) | #14, #15 |

Outside the milestones: an offline prototype of a Claude Managed Agent that drafts the next 12-week plan (`src/plan-agent/`, `docs/PLAN-AGENT.md`). One real run with made-up history: 0 checker errors, 7.5 min, $2.84 (`docs/PLAN-AGENT-RUN.md`).

## What happened, in short

- **M3 rollout (18 Oct).** Free text hung in production. Cause: postgres-js pipelining on the Supabase transaction pooler (6543). `max_pipeline: 0` broke transactions (#4). Fixed for good by moving the runtime to the session pooler (5432); `dbEnv` now rejects 6543 (#5).
- **M3 live test (18 Oct), fixed in #6:**
  - a model retry staged the same log twice
  - make-ups landed on items already marked done by the import, and undo then deleted the import's session_items row (one Tue W3 row was lost and restored with `pnpm history:import`)
  - `day: "today"` couldn't override a make-up
  - button outcomes were missing from the conversation context, so corrections became new logs
  - raw Markdown in replies
  - garbled slash commands went to Claude
- **M3 follow-ups (#7):** stale taps, card retirement, the original echo is refreshed after an edit, one failure notice per failed inbox row.
- **M4 (#8):** commands work without the AI key. A number guard sends the code-formatted answer when a reply contains a number that is not in the tool results, the context or the user's message.
- **M5 (#10, #11):**
  - pure progression modules with heavy unit tests
  - hand-simulation fixtures (26 Oct, 30 Oct heavy legs, 23 Nov) whose expected values were worked out by the user on a synthetic lifter (`seed/review/progression-worksheet.md`, `test/fixtures/progression/`)
  - migration 0005 applied to production
  - decisions: break cut = 10 % of total load taken from added weight; pull-up assistance = resistance bands; heavy-Thursday Friday reduction = 2 × 4 at RIR 3–4 with load −15 %, rounded down; Thursday input = `/class` buttons plus chat
  - #11: deload weeks keep the deload pull-up prescription when the gate is closed
- **M6 (#12, deployed 18 Oct):**
  - voice notes: Telegram download, speech to text (Groq `whisper-large-v3-turbo`, or OpenAI `whisper-1`), then the normal intent pipeline. Every voice write goes through a confirm card showing "🎤 heard: …"; reads get the heard line first
  - class board photo: one forced vision call reads the moves, then a card shows the per-group breakdown with untick-able toggles (heavy groups start unticked unless the caption names them). Photos over 3.5 MB are refused
  - class rows keep moves and photo; undo restores the whole previous row
  - scheduled jobs (`src/jobs/`, run from the cron tick): the Thursday 21:00–23:00 Rome class question, skipped when the class is logged or outside the plan
  - migration 0006 (`job_runs`, `pending_actions.input_source`/`transcript`) applied to production; STT env vars set in Vercel; health and tick OK after deploy
  - decisions: voice notes are mixed Italian/English, so no language is forced; every voice write needs a tap, even a single clear log; a ✏️ correction keeps the voice origin; on the photo card "Not heavy" saves in one tap; a photo without a caption never starts with groups ticked; set counts show only what is written ("6 sets", "6+ sets", or none); a heavy-only report keeps the stored moves and photo, a report with moves replaces them
  - design and plan: `docs/superpowers/specs/2026-10-18-m6-voice-photo-design.md`, `docs/superpowers/plans/2026-10-18-m6-voice-photo.md`
- **M8 (#13, deployed 18 Oct via #15):**
  - morning job: Mon–Fri 06:00–10:00 Rome, the exact `/today` text with 😴 / 🙂 / 💪 buttons; a tap re-freezes today until the first log and edits the message in place; Friday asks about Thursday first and re-sends the session after Save; "plan finished" once on Mon 21 Dec; quiet at weekends, before/after the plan and once something is logged
  - charts: `/chart <exercise>` (e1RM per session; most reps per set; pull-ups both; HSPU per step; holds in seconds), `/chart volume` (hard sets per week per muscle group), `/chart` buttons, and the `render_chart` chat tool (image after the reply, one per message)
  - renderer: Vega-Lite → SVG → PNG with `@resvg/resvg-js` and a bundled Inter font; no native build, no hosted chart service
  - no migration, no new env vars
  - decisions: the user left the design calls to Claude; an independent agent then answered the open questions and its answers were adopted (e1RM only for load, most reps only, timed holds out of volume). `/done`, `/checkin`, the Friday 20:00 check-in and the Sunday summary are NOT in M8 (proposed as their own milestone)
  - design and plan: `docs/superpowers/specs/2026-10-18-m8-morning-charts-design.md`, `docs/superpowers/plans/2026-10-18-m8-morning-charts.md`
- **M9 (#14, deployed 18 Oct via #15):**
  - after deploy: health OK; `pnpm telegram:setup` run (webhook OK, menu now has `/chart`, `/usage`, `/export`); a manual tick inside the Sunday window sent the first weekly backup
  - backup: `/export` and a Sunday 18:00 job send a summary, the JSON backup (restore source; gzipped over 10 MB, refused over 45 MB) and a CSV zip (one file per table). `pnpm backup` writes the same files locally. The table list comes from the Postgres catalog, so M7's new tables are covered with no code change; only `inbox` and `chat_lease` are left out
  - restore: `pnpm backup:restore <file> [--dry-run] [--allow-remote]` into an empty, migrated database named by `RESTORE_DATABASE_URL` (no fallback). Refuses a non-empty target, a migration or table mismatch, a damaged file. Original ids, `write_ledger` and sequences are kept, so old taps and retries still write nothing twice. Runbook in `docs/SETUP.md`
  - failure messages: each step says what failed (Claude timeout / overloaded / rate limit / key rejected, Groq or OpenAI transcription, Telegram download, photo too large, database). Inbox retries tell the user on the first failure ("I'll retry automatically, so don't send it again") and give the reason after the third
  - cost guard: cache tokens count (write × 1.25, read × 0.1); the budget reply names the daily or monthly cap and when it resets; `/usage` shows today and the month
  - time budget: each inbox row runs under the invocation's deadline (start + 85 s); timeouts shrink to the time left, and a voice note or photo that can't finish waits for the next webhook or tick instead of being killed at 90 s
  - inbox rows older than 30 days (done or failed) are purged by the tick
  - no migration, one new optional env var (`RESTORE_DATABASE_URL`, local use only)
  - decisions: the user left the design to Claude; an independent agent answered the open design questions and its answers were adopted (`docs/superpowers/specs/2026-10-18-m9-design-qa.md`). Known minor issue "photo over 3.5 MB" is fixed (a smaller Telegram size is used when one fits); the others stay
  - design and plan: `docs/superpowers/specs/2026-10-18-m9-hardening-design.md`, `docs/superpowers/plans/2026-10-18-m9-hardening.md`
- **M7 (#16, deployed 18 Oct via #17):**
  - swaps: `/swap` or chat ("swap face pulls for band pull-aparts only today"). Scope is Only today (a one-off override) or Rest of plan (a new plan version, from tomorrow). A one-off swap on a later day moves to the new version's items (or is dropped with a message). An exercise on several weekdays asks "this weekday only / every day". Always a card, saved on ✅, with Undo until the change is used
  - plan versions are full copies; `planDayOn` is the one reader of the plan for a date; the week count comes from `plan_weeks` rows. Past logs and suggestions are never changed
  - deload earlier: when two RED sessions (or low recovery) happen in a row, a separate card offers to move the deload one week earlier; ✅ writes a new version. Asked once until the fatigue signal clears
  - migration 0007 (applied to production 18 Oct): the `session_overrides` table (RLS, 2 indexes) and `plan_versions.change`; no change to `proposals`. Health OK and `telegram:setup` run after deploy (`/swap` in the command menu). History import now refuses rows dated after a later version starts
  - decisions: the user left the design to Claude; an independent Opus review answered 17 open questions and all answers were adopted. Rulings: "only today" means the next session that has the exercise, named on the card; RIR is recomputed for the new option list; a failed or refused swap says so in plain words, nothing is staged
  - design and plan: `docs/superpowers/specs/2026-10-18-m7-plan-changes-design.md`, `docs/superpowers/plans/2026-10-18-m7-plan-changes.md`; demo: `docs/m7-demo.md`
- **Live test (Mon 19 Oct, Telegram Web):**
  - working: morning message and readiness tap (in place), all read commands, `/chart volume` and `/chart` buttons, chart questions in chat, text log + RIR + correction + `/undo`, swaps (only today, rest of plan, days question, scope question + Cancel, refusal when already logged, Undo for each), `/export`, `/usage`, `/skip` + Undo. Production checked against a read-only baseline afterwards: unchanged
  - found and fixed (PR to `dev`): the model could stage the same swap 3× in one message (a card with three identical lines); staged swaps, removals and memories are now deduped on the resolved target. Display: no "baseline — tell me your weight" (or Friday / max-test / fallback notes) under done, skipped or modified items; backup summary rounds weighted tokens; `/chart` says "N sessions logged, none can be plotted yet" instead of "0 sessions"; `/skip` buttons and texts use the `/today` names, and the HSPU name on them follows the same live-step rule as `/today` (`liveHspuStep`)
  - cutover: `pnpm history:import --dry-run` against the 18 Oct export replaces the same rows (nothing new), so the import was not re-run; the bot is the source of truth from 19 Oct

## Open items

**For the user (manual):**
- **M6:** voice and photo are live-tested. Still open: Thu 22 Oct 21:00 → the class question arrives (skipped if the class is already logged).
- Revoke the Telegram bot token in BotFather, update `.env.local` and Vercel, redeploy, then run `pnpm telegram:setup https://gym-bot-xi.vercel.app`.
- Remove the unused `SUPABASE_DB_PASSWORD` and the Supabase integration's unused service-role key from Vercel.
- Send band colours with their kg of assistance (or answer the bot the first time it asks).
- Decide what to do with the untracked `.github/workflows/automerge.yml` (it auto-merges every PR; nobody in the sessions created it; it has never been committed). The standing rule is that only the user merges.
- **Cutover:** stop using the old tool (the 18 Oct export is already imported; re-export and dry-run again only if you logged there after 18 Oct 07:00).
- **Fix PR:** review and merge the live-test fix PR into `dev`, then deploy `dev → main` (no migration).

- **M8, still to see:** `/chart <exercise>` once 2+ logged sessions exist (only `/chart volume` had data on 19 Oct); Friday 06:00 with Thursday not reported → the class card first, then the session.
- **M9 (optional):** rehearse a restore locally (`docs/SETUP.md`, "Restore from a backup"), using the backup the bot sent on 18 Oct; never against production without an explicit OK.
- **M9, still to see:** Sun 25 Oct 18:00–18:15 → the weekly backup without asking; a big class board photo from the phone → read at a smaller size, or "That photo is too large (max 3.5 MB)…". Failure texts can't be triggered safely in production; tests cover them.
- **M7, still to see:** the deload-earlier card (needs two RED sessions in a row; see `docs/m7-demo.md` step 7).
- **M7 open points (the user decides):**
  - deload drop threshold: the next deload is dropped when it would be less than 21 days after the moved one; exactly 21 days keeps it. If you want 3 full training weeks between deloads, it is a one-line change in `src/plan/deload.ts`
  - no deload offer when next week is the test week (W12)
- **Next milestone to plan:** weekly check-in (`/done`, `/checkin`, Friday 20:00 check-in, Sunday summary). Recovery score and the check-in max stay missing until then; schedule it before W12 (14 Dec).

**To verify on the first non-deload weekdays (19 Oct is a deload day with baseline items only):**
- Suggested loads in a weekday `/today`.
- The "far from the suggestion" confirm card.
- The Friday view after a heavy Thursday class.
- The read-only engine run on real data showed RDL and lat pulldown as "baseline, tell me your weight". The imported week 1 has no per-set reps or RIR, so the first logged sessions set the baseline.

**Known minor issues (not blocking):**
- `/skip`: Undo of a skip doesn't put the button back on the old list message (the list message id isn't known there); sending `/skip` again lists it.
- M7: undo of an "only today" swap leaves the suggestion rows made for the replacement (harmless; unlogged rows are cleaned on the next `/today`).
- M7: the morning message does not send the deload card yet; M8's job can call `deloadProposal`.
- M7: two concurrent `/today` could send two deload cards (single user, chat lease makes it very unlikely).
- The duplicate-user-message check in `conversation.ts` is keyed on text, not on update id (no migration for it).
- If a re-import restores a bot-logged slot that the export no longer has, the row stays `source = bot`.
- A crash after STT or vision succeeds but before the card is stored re-bills STT/vision on the inbox retry (no duplicate write).
- After a re-import, undo of an earlier bot log restores the status recorded at log time, even if the fresh export changed it.
- If marking a scheduled job done fails after its message was sent, the job can send again 5 minutes later while its window is open.
- M8: if marking the morning job done fails after the send, it can repeat every 5 minutes inside its 06:00–10:00 window (same runner issue as above; M9 left it: SPEC §2 chose at-least-once, and the window bounds the repeats). On a Friday with Thursday unreported, a failure between the class card and the morning message re-sends the class card too.
- M8: a Telegram redelivery of a class-card Save on Friday re-sends the Friday session (no duplicate write; `executeActions` has no replay flag).
- M8: with no plan at all the morning job is recorded as failed instead of skipped.
- M9: if a backup document fails after the summary went out, each retry tick re-sends the summary (at most until 23:00).
- M9: the "last chance" failure notice goes out on the first failing run at or after 22:30, so a 22:45 run can still succeed after it.
- M9: the weekly backup job has no deadline of its own; a backup slower than 90 s would be killed and re-sent 5 minutes later (data is far too small for this today).
- M9: `/export` has no time check; a killed export is retried with the inbox row and may send twice.
- M9: a voice note queued behind a slow text waits for the next webhook or tick (up to 15 min) with no "queued" reply.
- M9: JSON `null` inside a jsonb column is restored as SQL `NULL` (the app never stores JSON `null`).

## How we work

- Plan each milestone first: agree the design with the user, write it to `docs/superpowers/specs/`, then a task plan in `docs/superpowers/plans/`. Build task by task with Sonnet subagents; after each task an independent Haiku reviewer (high effort), fixes until clean, then one whole-branch review (see CLAUDE.md, Workflow).
- DB tests for parallel worktrees: give each worktree its own database, e.g. `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:54329/gymbot_m7_test pnpm test:db`, so sessions don't truncate each other's data.
- Commit to `dev`, open a PR `dev → main`; the user merges, or tells Claude to. Vercel deploys `main`. Apply any new migration before merging.
- Production writes (`pnpm db:migrate`, `pnpm history:import`, manual SQL) need the user's OK every time. Always dry-run the import first.
- After each deploy, check health with the cron secret: `curl -H "Authorization: Bearer $CRON_SECRET" https://gym-bot-xi.vercel.app/api/health`.

## Live testing in Telegram

Use Claude in Chrome on `https://web.telegram.org/k/#@GyyyyyyyyyymBot`.

- **Opening the chat:** if navigating doesn't open it, click "Gymbot" in the sidebar. Check which chat is open before every send.
- **Scrolling:** the chat does not auto-scroll; scroll down before each screenshot.
- **Typing:** clear the input with cmd+a Backspace first. For slash commands, type `/cmd ` with a trailing space and click send; Enter or Escape while autocomplete is open garbles the command or closes the chat.
- **Buttons:** `find` refs on inline buttons are unreliable. Zoom into the card and click by coordinates.
- **Timing:** replies take 5–15 s.
- **Checking the DB:** check each flow read-only (inbox, pending_actions, log_groups, session_items, conversation_messages).
- **Cleanup:** afterwards, undo every test log, then check 0 bot log groups, 0 open pending actions and 77 import session_items.
- **Weekends:** on a weekend every log goes through make-up or unplanned paths. Test weekday paths on a weekday.
- **Voice and photos:** Telegram Web can't record voice notes; test voice from the phone. Photos can be sent from the phone or uploaded in Telegram Web.
