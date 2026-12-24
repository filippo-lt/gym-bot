/**
 * Fills assets/exercises/ with exactly the frames the guides use:
 *   pnpm exercises:art <workout-guide checkout>
 * Frames named `own-*` are our own drawings; the others are copied from the Workout Guide set
 * (CC BY-SA 4.0, see assets/exercises/ATTRIBUTION.md).
 */
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXTRA_GUIDES, GUIDES } from "../src/exercise-guide/guides.js";
import { FIGURES } from "./exercise-art-figures.js";

const checkout = process.argv[2];
if (!checkout) {
  console.error("usage: pnpm exercises:art <path to a workout-guide checkout>");
  process.exit(1);
}
const out = fileURLToPath(new URL("../assets/exercises/", import.meta.url));
mkdirSync(out, { recursive: true });

const guides = [...Object.values(GUIDES), ...Object.values(EXTRA_GUIDES).map((e) => e.guide)];
const frames = [...new Set(guides.flatMap((g) => g.frames))].sort();
for (const file of readdirSync(out)) {
  if (file.endsWith(".svg") && !frames.includes(file.slice(0, -4))) rmSync(join(out, file));
}
for (const frame of frames) {
  const target = join(out, `${frame}.svg`);
  if (frame.startsWith("own-")) {
    const svg = FIGURES[frame];
    if (!svg) throw new Error(`no drawing for ${frame}`);
    writeFileSync(target, svg);
    continue;
  }
  const at = frame.lastIndexOf("-");
  const source = join("packages/workout-guide/assets", frame.slice(0, at));
  copyFileSync(join(checkout, source, `frame-${frame.slice(at + 1)}.svg`), target);
}
console.log(`${frames.length} frames written to assets/exercises/`);
