import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { describe, expect, it } from "vite-plus/test";

import {
  buildEffortGrid,
  effortGridReasoning,
  findGridColumn,
  moveGridCursor,
  nearestSupportedCell,
  type EffortGridReasoning,
} from "./modelEffortGrid.logic";

function reasoning(ids: ReadonlyArray<string>, defaultLevel: string | null = null) {
  return {
    descriptorId: "effort",
    levels: ids.map((id) => ({ id, label: id.toUpperCase() })),
    defaultLevel,
  } satisfies EffortGridReasoning;
}

const claude = reasoning(["low", "medium", "high", "xhigh", "max"]);
const codex = reasoning(["minimal", "low", "medium", "high", "xhigh"]);
const haiku = reasoning(["low", "medium"]);

describe("effortGridReasoning", () => {
  it("takes the reasoning select without prompt-injected and workflow levels", () => {
    const descriptors: ReadonlyArray<ProviderOptionDescriptor> = [
      { id: "fastMode", label: "Fast", type: "boolean" },
      {
        id: "effort",
        label: "Effort",
        type: "select",
        options: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
          { id: "ultrathink", label: "Ultrathink" },
          { id: "ultracode", label: "Ultracode" },
        ],
        promptInjectedValues: ["ultrathink"],
      },
    ];
    expect(effortGridReasoning(descriptors)).toEqual({
      descriptorId: "effort",
      levels: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
      defaultLevel: "high",
    });
  });

  it("is null for a model whose only reasoning control is a switch", () => {
    expect(effortGridReasoning([{ id: "thinking", label: "Thinking", type: "boolean" }])).toBe(
      null,
    );
  });
});

describe("buildEffortGrid", () => {
  it("orders the union of levels canonically and appends unknown ids in model order", () => {
    const grid = buildEffortGrid([
      { reasoning: reasoning(["turbo", "high", "low"]), disabled: false },
      { reasoning: reasoning(["none", "warp", "medium"]), disabled: false },
    ]);
    expect(grid.columns.map((column) => column.id)).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "turbo",
      "warp",
    ]);
  });

  it("gives a model without reasoning one cell in the Default column, and a disabled row none", () => {
    const grid = buildEffortGrid([
      { reasoning: codex, disabled: false },
      { reasoning: null, disabled: false },
      { reasoning: claude, disabled: true },
    ]);
    expect(grid.columns.map((column) => column.id)).toEqual([
      "minimal",
      "default",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(grid.cells[1]).toEqual([
      null,
      { value: null, label: "Default" },
      null,
      null,
      null,
      null,
    ]);
    expect(grid.cells[2]?.every((cell) => cell === null)).toBe(true);
    expect(findGridColumn(grid, 1, null)).toBe(1);
    expect(findGridColumn(grid, 0, "high")).toBe(4);
    expect(findGridColumn(grid, 0, "ultrathink")).toBe(-1);
  });
});

describe("moveGridCursor", () => {
  // Columns: minimal low medium high xhigh max
  const grid = buildEffortGrid([
    { reasoning: claude, disabled: false },
    { reasoning: haiku, disabled: false },
    { reasoning: null, disabled: true },
    { reasoning: codex, disabled: false },
  ]);

  it("restores the remembered column after passing a model with fewer levels", () => {
    const start = { row: 0, col: 4, want: 4 };
    const down = moveGridCursor(grid, start, "ArrowDown");
    expect(down).toEqual({ row: 1, col: 2, want: 4 });
    expect(moveGridCursor(grid, down, "ArrowUp")).toEqual(start);
  });

  it("skips a row without cells and stops at the edges", () => {
    const fromHaiku = moveGridCursor(grid, { row: 1, col: 2, want: 4 }, "ArrowDown");
    expect(fromHaiku).toEqual({ row: 3, col: 4, want: 4 });
    expect(moveGridCursor(grid, fromHaiku, "ArrowDown")).toBe(fromHaiku);
  });

  it("moves sideways to the next supported cell and remembers it", () => {
    expect(moveGridCursor(grid, { row: 0, col: 1, want: 1 }, "ArrowLeft")).toEqual({
      row: 0,
      col: 1,
      want: 1,
    });
    expect(moveGridCursor(grid, { row: 1, col: 1, want: 4 }, "ArrowRight")).toEqual({
      row: 1,
      col: 2,
      want: 2,
    });
    expect(moveGridCursor(grid, { row: 3, col: 2, want: 2 }, "Home")).toEqual({
      row: 3,
      col: 0,
      want: 0,
    });
    expect(moveGridCursor(grid, { row: 1, col: 1, want: 1 }, "End")).toEqual({
      row: 1,
      col: 2,
      want: 2,
    });
  });

  it("starts on the first row with a cell when nothing is selected", () => {
    expect(moveGridCursor(grid, null, "ArrowDown")).toEqual({ row: 0, col: 1, want: 1 });
  });
});

describe("nearestSupportedCell", () => {
  const grid = buildEffortGrid([
    { reasoning: reasoning(["low", "medium", "high"]), disabled: false },
    { reasoning: reasoning(["low"]), disabled: false },
  ]);
  const cell = { width: 40, height: 32 };

  it("snaps a diagonal point to the closest cell the model offers", () => {
    expect(nearestSupportedCell(grid, { x: 50, y: 56 }, cell)).toEqual({ row: 1, col: 0 });
    expect(nearestSupportedCell(grid, { x: 100, y: 40 }, cell)).toEqual({ row: 0, col: 2 });
    expect(nearestSupportedCell(grid, { x: -20, y: 200 }, cell)).toEqual({ row: 1, col: 0 });
  });
});
