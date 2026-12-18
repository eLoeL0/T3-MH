import { describe, expect, it } from "vite-plus/test";

import {
  newlyShelvedGridMembers,
  computeGridLayout,
  isGridActive,
  isPaneMoveAllowed,
  isSidebarFrozenForGrid,
  orderGridThreads,
  resolveGridRemoval,
  resolveGridToggle,
  shownGridThreads,
} from "./sessionGrid.logic";
import { clearSidebarOrder, publishSidebarOrder, useSidebarOrderStore } from "./sidebarOrderStore";

describe("computeGridLayout", () => {
  it.each([
    [2, 5, 5, { shown: 2, overflow: 0, rows: 1, spans: [1, 1] }],
    [3, 2, 2, { shown: 3, overflow: 0, rows: 2, spans: [1, 1, 2] }],
    [7, 2, 2, { shown: 4, overflow: 3, rows: 2, spans: [1, 1, 1, 1] }],
    [3, 3, 1, { shown: 3, overflow: 0, rows: 3, spans: [1, 1, 1] }],
    [7, 5, 5, { shown: 7, overflow: 0, rows: 2, spans: [2, 2, 2, 2, 2, 5, 5] }],
    [0, 2, 2, { shown: 0, overflow: 0, rows: 0, spans: [] }],
  ])("lays out %i sessions in %i rows x %i cols", (count, rows, cols, want) => {
    const layout = computeGridLayout(count, rows, cols);
    expect(layout).toMatchObject({
      shown: want.shown,
      overflow: want.overflow,
      rows: want.rows,
    });
    const smallest = Math.min(...(layout.spans.length > 0 ? layout.spans : [1]));
    const reduced = want.spans.length > 0 ? Math.min(...want.spans) : 1;
    expect(layout.spans.map((span) => span / smallest)).toEqual(
      want.spans.map((span) => span / reduced),
    );

    const columns = Math.min(cols, want.shown);
    for (let start = 0; start < layout.spans.length; start += columns) {
      const row = layout.spans.slice(start, start + columns);
      expect(row.reduce((sum, span) => sum + span, 0)).toBe(layout.tracks);
    }
  });
});

describe("orderGridThreads", () => {
  it("orders members by the sidebar, keeps unknown members last, hides missing ones", () => {
    const existing = new Set(["a", "b", "filtered"]);
    expect(
      orderGridThreads(["b", "x", "a"], ["a", "filtered", "gone", "b"], existing),
    ).toStrictEqual(["b", "a", "filtered"]);
  });

  it("hides a member that the sidebar still lists but no longer exists", () => {
    expect(orderGridThreads(["a", "b"], ["a", "b"], new Set(["b"]))).toStrictEqual(["b"]);
  });
});

describe("shownGridThreads", () => {
  it("keeps sessions beyond the picked size out of the shown list", () => {
    expect(
      shownGridThreads(["c", "b", "a"], ["a", "b", "c"], new Set(["a", "b", "c"]), 1, 2),
    ).toStrictEqual(["c", "b"]);
  });
});

describe("isPaneMoveAllowed", () => {
  it("allows pane moves only inside one section and folder", () => {
    const at = (section: "active" | "pinned", folderKey: string | null) => ({
      section,
      folderKey,
    });
    expect(isPaneMoveAllowed(at("active", "p1"), at("active", "p1"))).toBe(true);
    expect(isPaneMoveAllowed(at("active", "p1"), at("active", "p2"))).toBe(false);
    expect(isPaneMoveAllowed(at("pinned", null), at("active", null))).toBe(false);
  });
});

describe("isGridActive", () => {
  it.each([
    [true, ["a"], "a", true],
    [true, ["a"], "x", false],
    [true, ["a"], null, false],
    [false, ["a"], "a", false],
    [true, [], "a", false],
  ])("open %s, shown %j, route %s is %s", (open, shownKeys, routeKey, want) => {
    expect(isGridActive({ open, shownKeys, routeKey })).toBe(want);
  });
});

describe("isSidebarFrozenForGrid", () => {
  it.each([
    [true, 2, true],
    [true, 0, false],
    [false, 2, false],
  ])("open %s with %i members is %s", (open, memberCount, want) => {
    expect(isSidebarFrozenForGrid({ open, memberCount })).toBe(want);
  });
});

describe("resolveGridToggle", () => {
  it.each([
    [
      { open: true, shown: ["a"], routeKey: "a" },
      { open: false, navigateTo: null },
    ],
    [
      { open: false, shown: ["a", "b"], routeKey: "b" },
      { open: true, navigateTo: null },
    ],
    [
      { open: false, shown: ["a", "b"], routeKey: null },
      { open: true, navigateTo: "a" },
    ],
    [
      { open: false, shown: ["a"], routeKey: "x" },
      { open: true, navigateTo: "a" },
    ],
    [
      { open: true, shown: ["a"], routeKey: "x" },
      { open: true, navigateTo: "a" },
    ],
    [
      { open: false, shown: [], routeKey: "x" },
      { open: false, navigateTo: null, hint: true },
    ],
    [
      { open: true, shown: [], routeKey: "x" },
      { open: false, navigateTo: null, hint: true },
    ],
  ])("%j gives %j", (input, want) => {
    expect(resolveGridToggle(input)).toEqual(want);
  });
});

describe("resolveGridRemoval", () => {
  const base = { active: true, shown: ["a", "b", "c"], routeKey: "b" };
  it.each([
    [
      "a pane that is not the route",
      { ...base, threadKey: "a" },
      { navigateTo: null, close: false },
    ],
    ["the route, next pane first", { ...base, threadKey: "b" }, { navigateTo: "c", close: false }],
    [
      "the route in the last place, previous pane",
      { ...base, routeKey: "c", threadKey: "c" },
      { navigateTo: "b", close: false },
    ],
    [
      "the only pane",
      { active: true, shown: ["a"], routeKey: "a", threadKey: "a" },
      { navigateTo: null, close: true },
    ],
    [
      "any session while the grid is not on screen",
      { active: false, shown: ["a"], routeKey: "a", threadKey: "a" },
      { navigateTo: null, close: false },
    ],
  ])("removing %s", (_name, input, expected) => {
    expect(resolveGridRemoval(input)).toEqual(expected);
  });
});

describe("newlyShelvedGridMembers", () => {
  it("drops only members that were active before and are settled or snoozed now", () => {
    expect(
      newlyShelvedGridMembers({
        members: ["a", "b", "c", "d"],
        previousActive: new Set(["a", "b", "e"]),
        shelved: new Set(["a", "c", "e"]),
      }),
    ).toEqual(["a"]);
  });
});

describe("publishSidebarOrder", () => {
  const publication = () => ({
    orderKeys: ["a", "b"],
    existingKeys: new Set(["a", "b"]),
    locations: new Map([["a", { section: "active" as const, folderKey: null }]]),
    canDrag: new Set(["a"]),
    movePane: () => {},
  });

  it("keeps store identity when an equal order is published, and clears on unmount", () => {
    clearSidebarOrder();
    expect(useSidebarOrderStore.getState().published).toBe(false);

    publishSidebarOrder(publication());
    const first = useSidebarOrderStore.getState();
    expect(first.published).toBe(true);

    publishSidebarOrder(publication());
    expect(useSidebarOrderStore.getState()).toBe(first);

    publishSidebarOrder({ ...publication(), orderKeys: ["b", "a"] });
    expect(useSidebarOrderStore.getState().orderKeys).toStrictEqual(["b", "a"]);

    publishSidebarOrder({ ...publication(), orderKeys: ["b", "a"], canDrag: new Set() });
    expect(useSidebarOrderStore.getState().canDrag.size).toBe(0);

    clearSidebarOrder();
    expect(useSidebarOrderStore.getState()).toMatchObject({ published: false, orderKeys: [] });
  });
});
