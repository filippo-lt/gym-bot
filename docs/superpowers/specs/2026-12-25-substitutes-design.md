# Substitute buttons when a machine is busy

Coach, part 1. Approved by the owner on 24 Dec 2026 (one tap, today only, with Undo); build started 25 Dec.

## What the user sees

1. "Hack squat is busy", "what can I do instead of hack squat", "a machine version of X" (text or voice).
2. The bot answers with up to 3 buttons, one exercise each, and a Cancel button. A saved limitation that touches an option is quoted in the text.
3. One tap saves the swap **for today only**. The same message becomes: what was replaced, the new item exactly as `/today` shows it (load from history, or "tell me your weight"), and an Undo button.
4. After some sets are logged, the substitute takes the **remaining** sets.

When the exercise is not in today's session, or is already finished or skipped, nothing changes from before: the model answers in text from the facts, and a swap goes through the confirm card.

## Who decides

- **Model:** which exercise is meant, whether it is busy, and its preferred options (catalog slugs, best first), in one `get_alternatives` call. No numbers, no saving.
- **Code:** which options are allowed, the order after the model's, the texts, the write.

`get_alternatives` input gets `busy?: boolean` and `options?: string[]` (max 5 slugs). When the exercise is an open strength item of today, the tool queues one offer (one per busy exercise) and tells the model to write no text about it. Other questions in the same message are still answered.

An option is allowed when it is in the database, is a strength type (`STRENGTH_TYPES`), is not the exercise itself, not in today's session (before or after swaps), not logged today, and shares a movement tag or the muscle group. With `busy`, an option on the same single station is dropped (same equipment, except dumbbells, kettlebell, stack_machine and plate_machine, which cover many stations). The model's allowed options come first; code fills up to 3 from the ranked `samePatternInCatalog` list, options touched by a saved limitation last. Nothing left: the old text path.

## The tap

Callback `sb:<fromId>:<toId>:<yyyymmdd>` (and `sb:x` for Cancel). No pending request: an open card or an unsaved log is neither blocked nor replaced. A tap on another day writes nothing ("These buttons were for ...").

The write is a normal `swap` action, scope `today`, through `executeActions` with key `u:<update_id>`, so `write_ledger` makes a retry harmless. A second tap finds the exercise already swapped and is refused. Undo is the existing `up:` button, which now also accepts `u:` keys.

## Remaining sets

- `executeSwap` with scope `today` no longer refuses when the replaced exercise has logged sets, as long as fewer sets are logged than planned (`setsMax`) and the item has a set count. All sets done: refused as before.
- Nothing new is stored. For an item with a one-off swap, `planDaysFromIndex` lowers `setsMin` and `setsMax` by the sets logged that day on the item with exercises that are no longer its options (never below 1). Undoing that log gives the sets back.
- The item was marked done by the first log, so the swap sets its `session_items` row back to `planned`; logging the substitute marks it done again. Undo of the swap restores `done`, and undo of the substitute's log restores `planned` even though the first exercise's log is still there.
- "Rest of plan" swaps keep their rule: today stays as it is when something is logged.

## Limits

- A Friday or RED cut is applied to the remaining sets, not to the whole item.
- A "rest of plan" card that was already open for the same exercise is refused after a tap; asking again works.
- An HSPU item is offered no ladder steps; the step is tracked from logs.
