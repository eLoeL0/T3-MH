import { describe, expect, it } from "vite-plus/test";

import {
  applySidebarDividerOrder,
  placeSidebarDividers,
  resolveSidebarDividerAnchor,
  type SidebarDivider,
} from "./sidebarDividers";

const divider = (beforeKey: string | null, afterKey: string | null): SidebarDivider => ({
  id: "d",
  beforeKey,
  afterKey,
  label: "",
});

describe("placeSidebarDividers", () => {
  it.each([
    ["stays above its next row", divider("b", "a"), ["b", "c"], "b"],
    ["stays above it when a new row arrives", divider("b", "a"), ["n", "a", "b"], "b"],
    ["follows the previous row when the next row leaves", divider("x", "a"), ["a", "b"], "b"],
    ["ends the list when the last row was its neighbour", divider("x", "b"), ["a", "b"], null],
    ["moves to the end when both neighbours leave", divider("x", "y"), ["a"], null],
  ])("%s", (_name, input, rows, slot) => {
    const placed = placeSidebarDividers([input], rows, { keepOrphans: true });
    expect(placed.get(slot)).toEqual([input]);
  });

  it("hides a divider without neighbours in a filtered list", () => {
    const placed = placeSidebarDividers([divider("x", "y")], ["a"], { keepOrphans: false });
    expect(placed.size).toBe(0);
  });
});

describe("resolveSidebarDividerAnchor", () => {
  const rows = [
    { key: "a", top: 0, bottom: 10 },
    { key: "b", top: 10, bottom: 20 },
  ];

  it.each([
    [2, { beforeKey: "a", afterKey: null }],
    [8, { beforeKey: "b", afterKey: "a" }],
    [50, { beforeKey: null, afterKey: "b" }],
  ])("resolves y=%d", (y, anchor) => {
    expect(resolveSidebarDividerAnchor(rows, y)).toEqual(anchor);
  });

  it("anchors nothing in an empty list", () => {
    expect(resolveSidebarDividerAnchor([], 5)).toEqual({ beforeKey: null, afterKey: null });
  });
});

describe("applySidebarDividerOrder", () => {
  const line = (id: string): SidebarDivider => ({ ...divider(null, null), id });
  const row = (key: string) => ({ kind: "thread", key, section: "active" }) as const;
  const item = (id: string) => ({ kind: "divider", id }) as const;

  it("stores new gaps and order, skipping shelves and keeping lines outside the list", () => {
    const applied = applySidebarDividerOrder(
      [line("hidden"), line("one"), line("two")],
      [
        row("a"),
        item("two"),
        item("one"),
        row("b"),
        { kind: "marker", marker: "settled-header" },
        row("s"),
      ],
    );
    expect(applied.map(({ id, beforeKey, afterKey }) => [id, beforeKey, afterKey])).toEqual([
      ["hidden", null, null],
      ["two", "b", "a"],
      ["one", "b", "a"],
    ]);
  });
});
