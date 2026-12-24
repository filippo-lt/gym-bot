import { describe, expect, it } from "vitest";
import { CAPTION_MAX, exerciseCaption, visibleLength } from "../../src/exercise-guide/caption.js";
import { cardSvg, renderCard } from "../../src/exercise-guide/card.js";
import { EXTRA_GUIDES, type ExerciseGuide, GUIDES } from "../../src/exercise-guide/guides.js";

const guide = (slug: string) => GUIDES[slug] as ExerciseGuide;
const LONG = `left shoulder <very> sensitive & "sore" ${"when I press overhead ".repeat(10)}`;

describe("renderCard", () => {
  it.each([
    ["a pair", "pull_up", true],
    ["a hold", "plank", true],
    ["our own drawing", "front_lever_tuck", false],
  ])("%s is a PNG 1200 wide", (_name, slug, credit) => {
    const png = renderCard("A <name> & more", guide(slug));
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(cardSvg("x", guide(slug)).includes("CC BY-SA 4.0")).toBe(credit);
  });
});

describe("exerciseCaption", () => {
  it("shows the tips, the note and the saved limitation, escaped", () => {
    const out = exerciseCaption("A & B", guide("ring_dip"), ["no <deep> dips"]);
    expect(out.startsWith("<b>A &amp; B</b> · Chest, triceps, front shoulders\n\n✅ ")).toBe(true);
    expect(out).toContain("❌ Rings move away");
    expect(out).toContain("ℹ️ The picture shows bars.");
    expect(out).toContain('⚠️ You told me: "no &lt;deep&gt; dips"');
  });

  it("stays short enough for every guide with two long limitations", () => {
    const all = [...Object.values(GUIDES), ...Object.values(EXTRA_GUIDES).map((e) => e.guide)];
    for (const g of all) {
      const out = exerciseCaption("Feet-elevated pike push-up", g, [LONG, LONG]);
      expect(visibleLength(out)).toBeLessThanOrEqual(CAPTION_MAX);
      expect(out.match(/⚠️/g)).toHaveLength(2);
      expect(out.endsWith('…"')).toBe(true);
    }
  });
});
