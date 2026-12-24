import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findExtraGuide } from "../../src/exercise-guide/find.js";
import { EXTRA_GUIDES, GUIDES } from "../../src/exercise-guide/guides.js";
import { CATALOG } from "../../src/plan-import/exercise-catalog.js";

const NO_GUIDE = [
  "bike_warmup",
  "bike_cooldown",
  "pull_warmup",
  "push_handstand_warmup",
  "full_body_warmup",
  "wrists_shoulders",
  "full_body_recovery",
  "calisthenics_class",
  "class_exposure",
  "yoga",
];
const all = [...Object.values(GUIDES), ...Object.values(EXTRA_GUIDES).map((e) => e.guide)];

describe("guide data", () => {
  it("every catalog exercise has a guide, except the listed ones", () => {
    const missing = CATALOG.map((e) => e.slug).filter((s) => !GUIDES[s]);
    expect(missing.sort()).toEqual([...NO_GUIDE].sort());
  });

  it("each guide has 3 to 5 cues and one label per frame", () => {
    for (const g of all) {
      expect(g.cues.length).toBeGreaterThanOrEqual(3);
      expect(g.cues.length).toBeLessThanOrEqual(5);
      expect([1, 2]).toContain(g.frames.length);
      expect(g.labels).toHaveLength(g.frames.length);
    }
  });

  it("the art folder holds exactly the frames in use", () => {
    const used = [...new Set(all.flatMap((g) => g.frames))].map((f) => `${f}.svg`).sort();
    const files = readdirSync("assets/exercises")
      .filter((f) => f.endsWith(".svg"))
      .sort();
    expect(files).toEqual(used);
  });

  it("finds extra guides by name, alias or slug only", () => {
    expect(findExtraGuide("Pike push-up")?.name).toBe("Pike push-up");
    expect(findExtraGuide("elevated pike")?.name).toBe("Feet-elevated pike push-up");
    expect(findExtraGuide("feet_elevated_pike")?.name).toBe("Feet-elevated pike push-up");
    expect(findExtraGuide("push up")).toBeNull();
    expect(findExtraGuide("")).toBeNull();
  });

  it("vercel.json ships the drawings and the font with the webhook", () => {
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
    expect(vercel.functions["api/telegram.ts"].includeFiles).toBe("assets/**");
  });
});
