/** Pure: which saved limitations matter for one exercise. Code matches words, never the model. */
import { normalizeAlias } from "../logging/memory.js";
import type { ExerciseGuide, Joint } from "./guides.js";

export const MAX_LIMITS = 2;

/** Upper back first: its words are removed before "back" alone is read as the lower back. */
const JOINT_WORDS: readonly [Joint, readonly string[]][] = [
  [
    "upper_back",
    ["upper back", "thoracic", "schiena alta", "alta schiena", "parte alta della schiena"],
  ],
  ["shoulder", ["shoulder", "shoulders", "spalla", "spalle", "rotator cuff", "cuffia"]],
  ["elbow", ["elbow", "elbows", "gomito", "gomiti"]],
  ["wrist", ["wrist", "wrists", "polso", "polsi"]],
  ["neck", ["neck", "collo", "cervicale", "cervicali"]],
  ["lower_back", ["lower back", "low back", "lumbar", "lombare", "lombari", "schiena"]],
  ["hip", ["hip", "hips", "anca", "anche"]],
  ["knee", ["knee", "knees", "ginocchio", "ginocchia"]],
  ["ankle", ["ankle", "ankles", "caviglia", "caviglie"]],
];

/** "back" alone is the lower back, unless it is part of a lift or of an ordinary phrase. */
const BACK_BEFORE = new Set(
  "pull pulls pulling push pushed pushing lean leaning mid middle rear step come came comes coming go going get got".split(
    " ",
  ),
);
const BACK_AFTER = new Set(
  "squat squats extension extensions of foot leg day days from again up down to".split(" "),
);

const has = (haystack: string, phrase: string) => ` ${haystack} `.includes(` ${phrase} `);

function jointsIn(text: string): Set<Joint> {
  const found = new Set<Joint>();
  let rest = ` ${normalizeAlias(text)} `;
  for (const [joint, words] of JOINT_WORDS) {
    for (const word of words) {
      if (!rest.includes(` ${word} `)) continue;
      found.add(joint);
      rest = rest.replaceAll(` ${word} `, " | ");
    }
  }
  const tokens = rest.trim().split(" ");
  const plainBack = tokens.some(
    (t, i) =>
      t === "back" && !BACK_BEFORE.has(tokens[i - 1] ?? "") && !BACK_AFTER.has(tokens[i + 1] ?? ""),
  );
  if (plainBack) found.add("lower_back");
  return found;
}

function singular(word: string): string {
  if (word.length <= 3 || word.endsWith("ss")) return word;
  if (/(ss|ch|sh)es$/.test(word)) return word.slice(0, -2);
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

const singularPhrase = (text: string) => normalizeAlias(text).split(" ").map(singular).join(" ");

export function relevantLimits(
  limitations: string[],
  guide: Pick<ExerciseGuide, "joints">,
  exerciseNames: string[],
): string[] {
  const names = exerciseNames.map(singularPhrase).filter((n) => n.length >= 3);
  return limitations
    .filter((text) => {
      const joints = jointsIn(text);
      if (guide.joints.some((j) => joints.has(j))) return true;
      const said = singularPhrase(text);
      return names.some((n) => has(said, n));
    })
    .slice(0, MAX_LIMITS);
}
