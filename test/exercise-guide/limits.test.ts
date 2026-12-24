import { describe, expect, it } from "vitest";
import type { Joint } from "../../src/exercise-guide/guides.js";
import { relevantLimits } from "../../src/exercise-guide/limits.js";

const hits = (text: string, joints: Joint[], names: string[] = ["Zzz"]) =>
  relevantLimits([text], { joints }, names).length === 1;

describe("relevantLimits", () => {
  it.each<[string, Joint]>([
    ["Left shoulder sensitive", "shoulder"],
    ["Dolore alla spalla destra", "shoulder"],
    ["rotator cuff strain", "shoulder"],
    ["gomito sinistro", "elbow"],
    ["polsi deboli", "wrist"],
    ["cervicale rigida", "neck"],
    ["stiff thoracic spine", "upper_back"],
    ["sore upper back", "upper_back"],
    ["lower back pain", "lower_back"],
    ["my back hurts on heavy days", "lower_back"],
    ["mal di schiena", "lower_back"],
    ["lombare", "lower_back"],
    ["right hip", "hip"],
    ["ginocchio", "knee"],
    ["caviglie rigide", "ankle"],
  ])("%s -> %s", (text, joint) => {
    expect(hits(text, [joint])).toBe(true);
  });

  it.each([
    "back squat feels heavy",
    "upper back is tight",
    "pull back the shoulders",
    "came back from holiday",
  ])("%s is not the lower back", (text) => {
    expect(hits(text, ["lower_back"])).toBe(false);
  });

  it("matches whole words only", () => {
    expect(hits("I ship code", ["hip"])).toBe(false);
    expect(hits("the kneeling version", ["knee"])).toBe(false);
  });

  it("matches the exercise by name or alias, singular or plural", () => {
    expect(hits("careful with dips", [], ["Dip"])).toBe(true);
    expect(hits("no bench press for now", [], ["Bench presses"])).toBe(true);
    expect(hits("face pulls only", [], ["Face pull", "fp"])).toBe(true);
    expect(hits("fp", [], ["Face pull", "fp"])).toBe(false);
    expect(hits("I like dipping", [], ["Dip"])).toBe(false);
  });

  it("returns at most two, in order", () => {
    const out = relevantLimits(
      ["knee one", "nothing", "knee two", "knee three"],
      { joints: ["knee"] },
      ["Squat"],
    );
    expect(out).toEqual(["knee one", "knee two"]);
  });
});
