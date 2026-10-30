import { describe, expect, it } from "vite-plus/test";

import {
  COMBO_WINDOW_MS,
  type InboxProgress,
  loadInboxProgress,
  nextCombo,
  recordClear,
  recordInboxZero,
  saveInboxProgress,
  undoClear,
  undoCombo,
  updateInboxProgress,
} from "./inboxProgress";

const MONDAY = new Date(2026, 9, 26, 9, 0);
const MONDAY_NIGHT = new Date(2026, 9, 26, 23, 59);
const TUESDAY = new Date(2026, 9, 27, 0, 1);
const THURSDAY = new Date(2026, 9, 29, 10, 0);

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    storage: () => ({
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    }),
  };
}

const progressOn = (day: string, extra: Partial<InboxProgress> = {}): InboxProgress => ({
  day,
  cleared: 0,
  lastZeroDay: null,
  zeroStreak: 0,
  ...extra,
});

describe("inboxProgress", () => {
  it("counts clears within the local day and starts from zero on the next day", () => {
    const memory = memoryStorage();
    updateInboxProgress(recordClear, MONDAY, memory.storage);
    const progress = updateInboxProgress(recordClear, MONDAY_NIGHT, memory.storage);

    expect(loadInboxProgress(MONDAY_NIGHT, memory.storage).cleared).toBe(2);
    expect(loadInboxProgress(TUESDAY, memory.storage)).toEqual(progressOn("2026-10-27"));
    expect(recordClear(progress, TUESDAY).cleared).toBe(1);
  });

  it("undo takes one clear off, never below zero, and only from today", () => {
    const progress = progressOn("2026-10-26", { cleared: 2 });
    expect(undoClear(progress, MONDAY).cleared).toBe(1);
    expect(undoClear(progressOn("2026-10-26"), MONDAY).cleared).toBe(0);
    expect(undoClear(progress, TUESDAY).cleared).toBe(0);
  });

  it("a combo grows while clears come less than 30 s apart, and undo takes a step off", () => {
    const start = 1_000_000;
    const first = nextCombo(null, start);
    const second = nextCombo(first, start + COMBO_WINDOW_MS - 1);
    const third = nextCombo(second, start + 2 * COMBO_WINDOW_MS - 2);
    expect([first.count, second.count, third.count]).toEqual([1, 2, 3]);
    expect(nextCombo(third, third.lastAt + COMBO_WINDOW_MS)).toEqual({
      count: 1,
      lastAt: third.lastAt + COMBO_WINDOW_MS,
    });
    expect(undoCombo(third)).toEqual({ count: 2, lastAt: third.lastAt });
    expect(undoCombo(first)).toBeNull();
    expect(undoCombo(null)).toBeNull();
  });

  it("the zero streak grows on consecutive days, counts a day once, and restarts after a gap", () => {
    const monday = recordInboxZero(progressOn("2026-10-26"), MONDAY);
    expect(monday).toMatchObject({ lastZeroDay: "2026-10-26", zeroStreak: 1 });
    expect(recordInboxZero(monday, MONDAY_NIGHT)).toEqual(monday);

    const tuesday = recordInboxZero(monday, TUESDAY);
    expect(tuesday).toMatchObject({ lastZeroDay: "2026-10-27", zeroStreak: 2 });
    expect(recordInboxZero(tuesday, THURSDAY)).toMatchObject({
      lastZeroDay: "2026-10-29",
      zeroStreak: 1,
    });
  });

  it("the day before the first of a month is the last day of the previous month", () => {
    const october31 = progressOn("2026-10-31", { lastZeroDay: "2026-10-31", zeroStreak: 4 });
    expect(recordInboxZero(october31, new Date(2026, 10, 1, 8, 0))).toMatchObject({
      lastZeroDay: "2026-11-01",
      zeroStreak: 5,
    });
  });

  it("broken or blocked storage starts from zero and never throws", () => {
    const empty = progressOn("2026-10-26");
    for (const raw of ["{not json", "null", "[]", '{"day":"x","cleared":1}', '{"cleared":-1}']) {
      const memory = memoryStorage({ "t3code:inbox-progress": raw });
      expect(loadInboxProgress(MONDAY, memory.storage)).toEqual(empty);
    }
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    expect(loadInboxProgress(MONDAY, blocked)).toEqual(empty);
    expect(() => saveInboxProgress(empty, blocked)).not.toThrow();
  });
});
