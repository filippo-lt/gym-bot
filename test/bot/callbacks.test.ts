import { describe, expect, it } from "vitest";
import {
  CALLBACK_MAX_BYTES,
  cb,
  parseCallback,
  parseChartCallback,
} from "../../src/bot/callbacks.js";

// Worst-case ids: Postgres int4 for rows, a long Telegram update id for source keys.
const ID = 2_147_483_647;
const UPDATE = 999_999_999_999_999;

describe("callback data", () => {
  const all = [
    cb.pending(ID, "ok"),
    cb.pending(ID, "ed"),
    cb.pending(ID, "no"),
    cb.exercise(ID, 5, 19),
    cb.rir(ID, 4),
    cb.clean(ID, false),
    cb.undoGroup(ID),
    cb.undoEdit(`u:${UPDATE}`, 19),
    cb.undoEdit(`p:${ID}`, 19),
    cb.memory(ID),
    cb.undoWrite(`u:${UPDATE}`, 19),
    cb.readiness("t"),
    cb.classMask(7, "2026-10-01"),
    cb.classSave(7, "2026-10-01"),
    cb.proposal(ID, "ok"),
    cb.skip("2026-10-19", ID),
    cb.skip("2026-10-19", "all"),
    cb.undoSkip(`u:${UPDATE}`, 19),
    cb.undoSkip(`p:${ID}`, 19),
    cb.swap(ID, "t"),
    cb.swap(ID, "a"),
    cb.undoPlan(`p:${ID}`, 19),
    cb.undoPlan(`r:${ID}`, 19),
  ];

  it("is at most 64 bytes", () => {
    for (const data of all)
      expect(Buffer.byteLength(data), data).toBeLessThanOrEqual(CALLBACK_MAX_BYTES);
  });

  it("round-trips", () => {
    expect(parseCallback(cb.swap(7, "r"))).toEqual({ t: "sw", id: 7, ans: "r" });
    expect(cb.swap(7, "d")).toBe("sw:7:d");
    expect(parseCallback("sw:7:x")).toBeNull();
    expect(parseCallback("sw:x:t")).toBeNull();
    expect(cb.undoPlan("p:42", 0)).toBe("up:p:42:0");
    expect(parseCallback(cb.undoPlan("p:42", 3))).toEqual({ t: "up", key: "p:42", index: 3 });
    expect(parseCallback(cb.undoPlan("r:7", 0))).toEqual({ t: "up", key: "r:7", index: 0 });
    expect(parseCallback("up:p:x:0")).toBeNull();
    expect(parseCallback("up:p:42")).toBeNull();
    expect(parseCallback(cb.pending(7, "ok"))).toEqual({ t: "pa", id: 7, act: "ok" });
    expect(parseCallback(cb.exercise(7, 2, 1))).toEqual({
      t: "ex",
      pendingId: 7,
      index: 2,
      action: 1,
    });
    // buttons sent before the clarify position was encoded
    expect(parseCallback("ex:7:2")).toEqual({ t: "ex", pendingId: 7, index: 2, action: null });
    expect(parseCallback(cb.rir(9, 4))).toEqual({ t: "rir", groupId: 9, value: 4 });
    expect(parseCallback(cb.clean(9, false))).toEqual({ t: "cl", groupId: 9, clean: false });
    expect(parseCallback(cb.undoGroup(9))).toEqual({ t: "ug", groupId: 9 });
    expect(parseCallback(cb.undoEdit("u:123", 1))).toEqual({ t: "ue", key: "u:123", index: 1 });
    expect(parseCallback(cb.undoEdit("p:5", 0))).toEqual({ t: "ue", key: "p:5", index: 0 });
    expect(parseCallback(cb.memory(3))).toEqual({ t: "md", id: 3 });
    expect(cb.skip("2026-10-19", 12)).toBe("sk:20261019:12");
    expect(parseCallback(cb.skip("2026-10-19", 12))).toEqual({
      t: "sk",
      date: "2026-10-19",
      item: 12,
    });
    expect(parseCallback(cb.skip("2026-10-19", "all"))).toEqual({
      t: "sk",
      date: "2026-10-19",
      item: "all",
    });
    expect(parseCallback(cb.undoSkip("u:123", 0))).toEqual({ t: "us", key: "u:123", index: 0 });
    expect(parseCallback(cb.undoSkip("p:5", 2))).toEqual({ t: "us", key: "p:5", index: 2 });
  });

  it("rejects junk", () => {
    for (const bad of [
      "",
      "noop",
      "pa:1",
      "pa:x:ok",
      "pa:1:zz",
      "rir:1:5",
      "cl:1:2",
      "ue:x:1",
      "ug:1:2",
      "sk:",
      "sk:20261019",
      "sk:20261019:",
      "sk:20261019:x",
      "sk:20261019:1:2",
      "sk:2026-10-19:1",
      "sk:20261340:1",
      "sk:20260230:1",
      "us:x:1",
      "us:u:1",
      "us:q:1:0",
      "us:u:1:x",
    ]) {
      expect(parseCallback(bad), bad).toBeNull();
    }
  });
});

describe("substitute callbacks", () => {
  it("round-trips within 64 bytes", () => {
    const big = 999_999_999_999_999;
    const data = cb.substitute(big, big, "2026-10-01");
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(CALLBACK_MAX_BYTES);
    expect(parseCallback(cb.substitute(3, 4, "2026-10-01"))).toEqual({
      t: "sb",
      pick: { from: 3, to: 4, date: "2026-10-01" },
    });
    expect(parseCallback(cb.substituteCancel())).toEqual({ t: "sb", pick: null });
    expect(parseCallback("up:u:42:0")).toEqual({ t: "up", key: "u:42", index: 0 });
  });

  it("rejects junk", () => {
    for (const bad of [
      "sb:",
      "sb:x:1",
      "sb:1:2",
      "sb:1:2:20261340",
      "sb:1:2:20260230",
      "sb:1:2:2026-10-01",
      "sb:a:2:20261001",
      "sb:1:2:20261001:1",
    ]) {
      expect(parseCallback(bad), bad).toBeNull();
    }
  });
});

describe("M5 callbacks", () => {
  it("round-trips", () => {
    expect(parseCallback(cb.readiness("s"))).toEqual({ t: "rd", level: "s" });
    expect(parseCallback(cb.classMask(5, "2026-10-01"))).toEqual({
      t: "cg",
      mask: 5,
      date: "2026-10-01",
      save: false,
    });
    expect(parseCallback(cb.classSave(5, "2026-10-01"))).toEqual({
      t: "cg",
      mask: 5,
      date: "2026-10-01",
      save: true,
    });
    expect(parseCallback("cm:123:5")).toEqual({ t: "cm", id: 123, mask: 5, save: false });
    expect(parseCallback(cb.classMovesSave(123, 5))).toEqual({
      t: "cm",
      id: 123,
      mask: 5,
      save: true,
    });
    expect(parseCallback(cb.classMoves(7, 0))).toEqual({ t: "cm", id: 7, mask: 0, save: false });
    expect(parseCallback("cm:123:8")).toBeNull();
    expect(parseCallback("cm:123:5:no")).toBeNull();
    expect(parseCallback(cb.proposal(12, "no"))).toEqual({ t: "pr", id: 12, act: "no" });
    expect(parseCallback(cb.undoWrite("u:123", 0))).toEqual({ t: "uw", key: "u:123", index: 0 });
    expect(parseCallback(cb.undoWrite("p:9", 2))).toEqual({ t: "uw", key: "p:9", index: 2 });
  });

  it("rejects malformed data", () => {
    for (const bad of [
      "rd:x",
      "rd",
      "cg:8",
      "cg:3:no",
      "cg:a",
      "pr:1",
      "pr:1:ed",
      "uw:x:1",
      "uw:u:1",
    ]) {
      expect(parseCallback(bad), bad).toBeNull();
    }
  });
});

describe("morning readiness callback", () => {
  it("round-trips and keeps the old form", () => {
    expect(cb.readinessMorning("t", "2026-10-26")).toBe("rd:t:m:20261026");
    expect(parseCallback("rd:t:m:20261026")).toEqual({
      t: "rd",
      level: "t",
      morningDate: "2026-10-26",
    });
    expect(parseCallback("rd:t")).toEqual({ t: "rd", level: "t" });
    expect(parseCallback("rd:t:m:20261340")).toBeNull();
    expect(parseCallback("rd:t:x:20261026")).toBeNull();
  });
});

describe("chart callbacks", () => {
  it("round-trips an exercise id and volume", () => {
    expect(cb.chart(123)).toBe("ch:123");
    expect(cb.chart("v")).toBe("ch:v");
    expect(parseChartCallback("ch:123")).toEqual({ exerciseId: 123 });
    expect(parseChartCallback("ch:v")).toEqual({ volume: true });
  });
  it("rejects anything else and stays within the byte limit", () => {
    expect(parseChartCallback("ch:x")).toBeNull();
    expect(parseChartCallback("ch:")).toBeNull();
    expect(parseChartCallback("hx:1")).toBeNull();
    expect(parseCallback("ch:1")).toBeNull();
    expect(cb.chart(999999999).length).toBeLessThanOrEqual(CALLBACK_MAX_BYTES);
  });
});
