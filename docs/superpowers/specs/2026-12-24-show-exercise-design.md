# Show an exercise: picture and form tips

Asked by the owner on 24 Dec 2026: "I should be able to ask and get back a visual representation of the exercise with tips and hints."

## What the user sees

One photo message. The picture is a dark card: exercise name, muscles, one or two line drawings side by side (Start → Finish, Top → Bottom, or one Hold), a small credit line. The caption has the tips:

```
<b>Dip</b> · Chest, triceps, front shoulders

✅ Start with straight arms, shoulders down
✅ …
❌ Going too deep with the shoulders rolling forward.
ℹ️ The picture shows bars. …            (only with a `note`)
⚠️ You told me: "left shoulder sensitive on dips"   (only when a saved limitation matters)
```

Ways to ask:
- `/show dips`; an unclear name gives buttons (`sh:<exerciseId>`), like `/chart`.
- `/show` alone: buttons for today's exercises that have a guide; on a rest day the usage line.
- Chat or voice: "show me how to do a face pull" → read tool `show_exercise`.

## Decisions

- **Tips are hand-written data** (`src/exercise-guide/guides.ts`), never model text. The tool gives them to the model as facts, so it can answer a specific question ("elbows in or out on dips?").
- **Pictures:** Workout Guide by Bryl Lim, based on Everkinetic, CC BY-SA 4.0, so they may live in this public repo with credit (`assets/exercises/ATTRIBUTION.md`; the card shows the credit). Rejected: free-exercise-db (its README says not to assume the photos are public domain) and RepDB (no redistribution). The front lever family and a few others don't exist there, so we drew them (`own-*`).
- **Card is rendered at request time** with resvg and the bundled Inter font, like charts. Imported lazily. No migration, no new env var, no network.
- **Limitations** are matched in code by body part (each guide lists the joints it loads) or by the exercise's name in the text. Only `limitation` memories, never preferences. The text is quoted, never interpreted.
- Warm-ups, class, recovery and yoga have no guide: the bot says so in one line.
- Pike push-up steps of the HSPU ladder are not exercises in the database; `EXTRA_GUIDES` covers them by name.

## Modules

- `src/exercise-guide/guides.ts` data. `card.ts` (`renderCard`), `caption.ts` (pure), `limits.ts` (pure), `index.ts` (`buildExerciseCard`).
- `src/queries/show-tool.ts` the read tool; it shares the one-picture-per-message slot with `render_chart`.
- `scripts/exercise-art.ts` + `exercise-art-figures.ts` rebuild `assets/exercises/`.
