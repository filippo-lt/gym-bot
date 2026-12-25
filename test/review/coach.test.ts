import { describe, expect, it } from "vitest";
import { parseReviewCallback } from "../../src/bot/callbacks.js";
import { coachEnv } from "../../src/config/env.js";
import {
  COACH_JSON_SCHEMA,
  costUsd,
  fits,
  parseReview,
  priceOf,
  reserveUsd,
} from "../../src/review/coach.js";
import {
  budgetText,
  ESTIMATE,
  formatReview,
  NO_GOAL_LINE,
  periodMenu,
} from "../../src/review/format.js";
import type { Review } from "../../src/review/types.js";

const review: Review = {
  summary: "Squat went up from 80 kg to 85 kg.",
  improved: ["Squat: <b>better</b> & stronger", "Volume is up by 42 sets"],
  stuck: [],
  fatigue: "Two YELLOW days.",
  changes: [{ what: "Try paused squats", why: "the bar speed" }],
};
const view = {
  label: "the Base phase (weeks 1–4)",
  from: "2026-09-28",
  to: "2026-10-25",
  review,
  facts: JSON.stringify({ first: "80 kg", latest: "85 kg" }),
  hasGoal: false,
};

describe("review message", () => {
  it("lays out, escapes, and marks only lines with numbers the facts don't have", () => {
    const lines = formatReview(view).split("\n");
    expect(lines.slice(0, 2)).toEqual([
      "<b>Training review: the Base phase (weeks 1–4)</b>",
      "Mon 28 Sep – Sun 25 Oct",
    ]);
    expect(lines).toContain("Squat went up from 80 kg to 85 kg.");
    expect(lines).toContain("• Squat: &lt;b&gt;better&lt;/b&gt; &amp; stronger");
    expect(lines).toContain(`• Volume is up by 42 sets${ESTIMATE}`);
    expect(lines).toContain("• Try paused squats — the bar speed");
    expect(lines).not.toContain("<b>Stuck</b>");
    expect(lines.at(-1)).toBe(NO_GOAL_LINE);
    expect(formatReview({ ...view, hasGoal: true })).not.toContain(NO_GOAL_LINE);
  });

  it("stays under Telegram's limit whatever the model writes", () => {
    const long = "word & <tag> ".repeat(2000);
    const text = formatReview({
      ...view,
      review: {
        summary: long,
        improved: [long, long, long, long],
        stuck: [long, long, long],
        fatigue: long,
        changes: [
          { what: long, why: long },
          { what: long, why: long },
        ],
      },
    });
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).not.toContain("<tag>");
  });

  it("never cuts an emoji in half", () => {
    const text = formatReview({
      ...view,
      review: { ...review, summary: `${"a".repeat(498)}💪💪💪` },
    });
    expect(text).toContain("a💪…");
  });

  it("budget and buttons", () => {
    expect(budgetText("the last 4 weeks", 10, new Date("2026-12-25T10:00:00Z"))).toBe(
      "The coach budget for this month ($10.00) is used up, so I didn't review the last 4 weeks. It resets on 1 Jan.",
    );
    expect(periodMenu([]).keyboard).toEqual([]);
    expect(parseReviewCallback("rv:20260928:20261025")).toEqual({
      from: "2026-09-28",
      to: "2026-10-25",
    });
    expect(parseReviewCallback("rv:20261340:20261025")).toBeNull();
    expect(parseReviewCallback("rv:20260928")).toBeNull();
  });
});

describe("coach answer and money", () => {
  it("accepts only a complete answer, and drops blank and extra items", () => {
    const many = { ...review, improved: ["1", "2", "3", "4", "5"] };
    expect(parseReview(JSON.stringify(many))?.improved).toHaveLength(4);
    expect(parseReview(JSON.stringify({ ...review, changes: [] }))?.changes).toEqual([]);
    const blank = { ...review, improved: ["", " Squat "], changes: [{ what: "a", why: "" }] };
    expect(parseReview(JSON.stringify(blank))).toMatchObject({ improved: ["Squat"], changes: [] });
    expect(parseReview(JSON.stringify({ ...review, summary: " " }))).toBeNull();
    expect(parseReview(JSON.stringify({ ...review, fatigue: undefined }))).toBeNull();
    expect(parseReview('{"summary": "cut')).toBeNull();
    expect(COACH_JSON_SCHEMA.additionalProperties).toBe(false);
  });

  it("prices: per model, unknown at the highest; the reserve is the largest call", () => {
    expect(costUsd("claude-opus-5-6", 1_000_000, 1_000_000)).toBe(24);
    expect(costUsd("claude-sonnet-5-6", 1_000_000, 0)).toBe(2);
    expect(priceOf("claude-haiku-5-5")).toEqual({ input: 0.5, output: 2.5 });
    expect(priceOf("claude-new")).toEqual({ input: 4, output: 20 });
    expect(reserveUsd("claude-opus-5-6")).toBeCloseTo(0.32);
    expect(fits("x".repeat(70_000))).toBe(true);
    expect(fits("x".repeat(90_000))).toBe(false);
  });

  it("env defaults", () => {
    const before = { ...process.env };
    process.env.ANTHROPIC_API_KEY = "k";
    process.env.COACH_MODEL = "";
    delete process.env.COACH_MONTHLY_USD_CAP;
    expect(coachEnv()).toMatchObject({
      COACH_MODEL: "claude-opus-5-6",
      COACH_MONTHLY_USD_CAP: 10,
    });
    process.env = before;
  });
});
