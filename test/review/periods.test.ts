import { describe, expect, it } from "vitest";
import type { VersionInfo, WeekInfo } from "../../src/plan/effective.js";
import { addDays } from "../../src/plan-import/build-plan.js";
import { blockEndingOn, offeredPeriods, phaseBlocks } from "../../src/review/periods.js";

const START = "2026-09-28";

function weeks(phases: string[], start = START): WeekInfo[] {
  return phases.map((phase, i) => ({
    planId: 1,
    versionId: 1,
    week: i + 1,
    phase,
    isDeload: phase === "Deload",
    isTest: phase === "Test",
    startDate: addDays(start, i * 7),
  }));
}

const PLAN = [
  "Base",
  "Base",
  "Base",
  "Deload",
  "Strength",
  "Strength",
  "Strength",
  "Deload",
  "Peak",
  "Peak",
  "Taper",
  "Test",
];

function index(phases: string[], start = START) {
  const version: VersionInfo = {
    planId: 1,
    versionId: 1,
    version: 1,
    startDate: start,
    weeks: phases.length,
    effectiveFrom: start,
  };
  return {
    startedVersionFor: (date: string) => (date < start ? null : version),
    weeksOf: () => weeks(phases, start),
  };
}

const spans = (phases: string[]) =>
  phaseBlocks(weeks(phases)).map((b) => [b.fromWeek, b.toWeek, b.phase]);

describe("phase blocks", () => {
  it("joins one-week phases (deload, taper, test) to the block before", () => {
    expect(spans(PLAN)).toEqual([
      [1, 4, "Base"],
      [5, 8, "Strength"],
      [9, 12, "Peak"],
    ]);
  });

  it("a one-week plan, and a first week on its own, stay", () => {
    expect(spans(["Base"])).toEqual([[1, 1, "Base"]]);
    expect(spans(["Intro", "Base", "Base"])).toEqual([
      [1, 1, "Intro"],
      [2, 3, "Base"],
    ]);
  });

  it("dates run from the first Monday to the last Sunday", () => {
    expect(phaseBlocks(weeks(PLAN))[1]).toMatchObject({ from: "2026-10-26", last: "2026-11-22" });
  });
});

const offered = (today: string, phases = PLAN) =>
  offeredPeriods(index(phases), today).map((p) => [p.kind, p.from, p.to, p.label]);

describe("offered periods", () => {
  it("in the middle of a plan: phase, last 4 weeks, plan; nothing past today", () => {
    expect(offered("2026-11-04")).toEqual([
      ["phase", "2026-10-26", "2026-11-04", "the Strength phase (weeks 5–8)"],
      ["recent", "2026-10-12", "2026-11-04", "the last 4 weeks"],
      ["plan", "2026-09-28", "2026-11-04", "the whole plan"],
    ]);
  });

  it("first week of a plan: all three are the same dates and are offered once", () => {
    expect(offered("2026-09-30")).toEqual([
      ["phase", "2026-09-28", "2026-09-30", "the Base phase (weeks 1–4)"],
    ]);
  });

  it("after a plan: its last phase and the whole of it", () => {
    expect(offered("2027-01-10")).toEqual([
      ["phase", "2026-11-23", "2026-12-20", "the Peak phase (weeks 9–12)"],
      ["plan", "2026-09-28", "2026-12-20", "the last plan"],
    ]);
  });

  it("before the first plan there is nothing", () => {
    expect(offered("2026-09-27")).toEqual([]);
  });

  it("a one-week plan", () => {
    expect(offered("2026-10-06", ["Base"])).toEqual([
      ["phase", "2026-09-28", "2026-10-04", "the Base phase (week 1)"],
    ]);
  });

  it("a deload moved earlier by a new version changes the block's end", () => {
    const moved = ["Base", "Base", "Deload", "Base", "Base"];
    expect(spans(moved)).toEqual([
      [1, 3, "Base"],
      [4, 5, "Base"],
    ]);
    expect(blockEndingOn(index(moved), "2026-10-18")).toMatchObject({ fromWeek: 1, toWeek: 3 });
    expect(blockEndingOn(index(PLAN), "2026-10-18")).toBeNull();
  });

  it("finds the block a Sunday ends", () => {
    expect(blockEndingOn(index(PLAN), "2026-10-25")).toMatchObject({ toWeek: 4, planId: 1 });
    expect(blockEndingOn(index(PLAN), "2026-12-20")).toMatchObject({ toWeek: 12 });
    expect(blockEndingOn(index(PLAN), "2026-12-27")).toBeNull();
  });
});
