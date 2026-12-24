# Exercise pictures

The files in this folder are under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

- Files that do not start with `own-` are unchanged copies from
  [Workout Guide](https://github.com/bryllim/workout-guide) by [Bryl Lim](https://bryllim.com)
  (commit `aac599224bb9780305239607ef98540b7e0ce389`), which builds on pose artwork from
  [Everkinetic](https://github.com/everkinetic/data) by Greg Priday. Both are CC BY-SA 4.0.
  `<name>-<n>.svg` is `packages/workout-guide/assets/<name>/frame-<n>.svg`.
- Files that start with `own-` were drawn for GymBot (`scripts/exercise-art-figures.ts`).

The bot crops the frames, puts one or two of them on a dark card and adds the exercise name, labels
and this credit. Rebuild the folder with `pnpm exercises:art <workout-guide checkout>`.
