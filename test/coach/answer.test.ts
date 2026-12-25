import { describe, expect, it } from "vitest";
import {
  answerAllowed,
  COACH_SORRY,
  coachAnswer,
  guideFallback,
  hasLoad,
  hasPainWord,
  PAIN_LINE,
  PAIN_LINE_IT,
} from "../../src/coach/answer.js";

describe("loads", () => {
  it.each([
    "use 60 kg",
    "60kg is fine",
    "add 2.5 kilos",
    "usa 20 chili",
    "about 135 lb",
    "work at 80%",
    "l'80 per cento",
    "stay at 60-70 kg",
    "sixty kilos",
    "trenta chili",
    "80 per cent",
  ])("rejects %s, even when it is a fact", (text) => {
    expect(hasLoad(text)).toBe(true);
    expect(answerAllowed(text, [text])).toBe(false);
  });

  it("lets ordinary text through", () => {
    expect(hasLoad("keep your knees over your feet")).toBe(false);
  });
});

describe("numbers", () => {
  it.each([
    "pause for 2 seconds",
    "a 3-second lowering",
    "hold 2-3 s",
    "rest 2 to 3 minutes",
    "about 45 degrees",
    "tra 30 e 45 gradi",
    "between 5 and 10 cm",
    "scendi in 3 secondi",
    "at 90°",
    "1,5 metri",
    "soreness peaks 24 to 48 hours later",
    "passa in 2-3 giorni",
  ])("allows the technique number in %s", (text) => {
    expect(answerAllowed(text, [])).toBe(true);
  });

  it("needs a source for any other number", () => {
    expect(answerAllowed("do 12 reps", [])).toBe(false);
    expect(answerAllowed("do 12 reps", ["3 x 12"])).toBe(true);
    expect(answerAllowed("12 reps, then 3 seconds", [])).toBe(false);
    expect(answerAllowed("100 sets", ["10"])).toBe(false);
    expect(answerAllowed("Keep 60 on the bar", ["3 × 8 · 57.5/60 kg"])).toBe(false);
    expect(answerAllowed("8 clean reps", ["3 × 8 · 57.5/60 kg"])).toBe(true);
  });
});

describe("pain words", () => {
  it.each([
    "my back hurts",
    "Is this PAIN normal?",
    "my knee is aching",
    "mi fa male la spalla",
    "ho un dolore al ginocchio",
    "sento una fitta",
    "mal di schiena dopo gli stacchi",
    "no pain at all",
    "sento male al gomito",
    "ho un po' male alla spalla",
  ])("finds %s", (text) => {
    expect(hasPainWord(text)).toBe(true);
  });

  it.each([
    "the male lifter",
    "female athletes",
    "non va male",
    "painting the gym",
    "I feel it in my back",
    "normale?",
    "ho fatto male l'esercizio",
    "è andata male alla panca",
  ])("not in %s", (text) => {
    expect(hasPainWord(text)).toBe(false);
  });
});

describe("coachAnswer", () => {
  const read = { pain: false, fallback: guideFallback("RDL", { cues: ["a", "b"], mistake: "c." }) };
  const base = { sources: [], message: "why?", read };

  it("keeps a good answer", () => {
    expect(coachAnswer({ ...base, reply: "Hips back." })).toEqual({
      text: "Hips back.",
      rejected: false,
    });
  });

  it("falls back on a rejected or missing answer", () => {
    expect(coachAnswer({ ...base, reply: "Try 60 kg." })).toEqual({
      text: "RDL\n• a\n• b\nCommon mistake: c.",
      rejected: true,
    });
    expect(coachAnswer({ ...base, reply: null }).text).toContain("Common mistake");
    const none = { pain: false, fallback: null };
    expect(coachAnswer({ ...base, reply: null, read: none }).text).toBe(COACH_SORRY);
  });

  it("adds the pain line in Italian to an Italian question", () => {
    const text = coachAnswer({
      ...base,
      reply: "Polsi dritti.",
      message: "mi fa male il polso",
    }).text;
    expect(text).toBe(`Polsi dritti.\n\n${PAIN_LINE_IT}`);
  });

  it("adds the pain line last and once", () => {
    const flagged = { ...read, pain: true };
    const fromTool = coachAnswer({ ...base, reply: "Hips back.", read: flagged });
    expect(fromTool.text).toBe(`Hips back.\n\n${PAIN_LINE}`);
    const fromWords = coachAnswer({ ...base, reply: null, message: "it hurts" });
    expect(fromWords.text.endsWith(`\n\n${PAIN_LINE}`)).toBe(true);
    const repeated = coachAnswer({ ...base, reply: `Hips back. ${PAIN_LINE}`, read: flagged });
    expect(repeated.text.split(PAIN_LINE)).toHaveLength(2);
  });
});
