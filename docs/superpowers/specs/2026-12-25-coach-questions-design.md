# Coach questions in chat

Coach, part 3. The design was agreed with the owner on 24 Dec 2026; build started 25 Dec. The pain flow (questions, warning signs, changed days) is part 4 and not here.

## What the user sees

"Why do I feel RDL in my lower back?", "should my knees pass my toes?", "is it normal that my grip fails first?" (text or voice, English or Italian) get a short text answer: at most 5 short sentences (under 80 words) that use the exercise's tips, the user's saved goals and limitations, and what they trained lately. No picture: `/show` and "how do I do X" still send that. Follow-ups work, because the recent messages are already in the prompt.

When the question mentions pain, code adds one fixed last line: stop if the pain is sharp or getting worse, and see a professional.

## Who decides

- **Model:** that this is a coach question, which exercise, whether pain is mentioned, and the wording of the answer. It may use general knowledge of exercise technique (this is new: with `show_exercise` it may only use the written tips).
- **Code:** the facts, the pain line, and what may not be in the answer.

No extra Claude call and no new model: the normal chat loop reads one more tool. It counts in the normal daily and monthly token caps.

## The tool: `get_coach_facts` (read only)

Input: `exercise?: { said, slug? }`, `pain: boolean`. Output, all computed by code, read only, sequential reads:

- `exercise`: name, muscles, tips, common mistake, note, saved limitations that matter (`relevantLimits`), up to 3 last sessions of the last 28 days (the `historyLine` text), dates in the next 7 days where it is planned. An `EXTRA_GUIDES` name works too. Unknown exercise: the usual `notFound`.
- `last_14_days`: per day with something logged: date, exercise names, sets per exercise, class heavy groups; planned training days without a log (never a class that was not reported); YELLOW and RED days.
- `hard_sets_last_28_days`: logged hard sets per muscle group.
- `next_7_days`: per plan day, the exercise names.
- `last_review`: `stuck` and `changes` of the last sent review, only for 30 days after it finished.

Goals, limitations and preferences are already in every prompt and are not repeated. Never notes, class text or other free text of the user. Everything goes through `effective.ts` for the plan and the progression loaders for history.

## The answer

Applies when `get_coach_facts` was read, nothing is staged, and the model wrote text:

1. **No loads.** A weight unit (kg, kilos, chili, lb), with or without digits, or a percentage rejects the answer, even if the number is in the facts.
2. **Other numbers** must be in the facts (the existing number guard, but only with this run's tool results, the user's message the prompt's item texts and the saved goals, limitations and preferences; loads in them prove no number), or be a technique number: directly followed by a unit of time, length or angle (seconds, hours, days, cm, degrees, also in Italian).
3. A rejected or empty answer falls back to a code-built one: the written tips and the common mistake of the exercise; without an exercise, "Sorry, I can't answer that well. Try asking about one exercise."
4. **Pain line** last (with a card staged in the same message: as its own message before the card), after the model's text or the fallback, when the tool got `pain: true` or the user's message has a pain word (word list in code, English and Italian). In Italian when an Italian pain word is in the message, else in English.

Prompt rules: never diagnose, never say a load, never say the plan was changed; offer (do not stage) a swap or a lighter day in words; say when the facts are thin.

## Samples before release

`pnpm coach:samples` runs about 20 fixed questions through the real loop against `DATABASE_URL`, read only (staged actions are dropped, usage is kept in memory, nothing is sent), and writes `.coach-samples/<date>.md` (git-ignored: it holds personal data) with question, answer, tools and cost. It calls the paid API: it needs `--spend`, and stops at a dollar cap (`--budget`, default 1). The owner rates the answers before the release.

## Not here

Current problems as memories, warning signs, changing the next days: part 4.
