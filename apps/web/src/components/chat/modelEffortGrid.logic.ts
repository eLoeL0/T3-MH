import {
  getDescriptorStringValue,
  isReasoningSelect,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";

/** Columns run left to right in this order; other ids follow in the order the models list them. */
const COLUMN_ORDER: ReadonlyArray<string> = [
  "none",
  "off",
  "minimal",
  "default",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
// A workflow level changes how the agent works, not how hard it thinks, so it stays in the list.
const WORKFLOW_LEVELS: ReadonlySet<string> = new Set(["ultracode"]);
/** A model without a reasoning control has one cell, in this column. */
const DEFAULT_COLUMN_ID = "default";
// Rows sit closer than columns, so a drag counts vertical distance a little more.
const VERTICAL_WEIGHT = 1.15;

export interface EffortGridReasoning {
  readonly descriptorId: string;
  readonly levels: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  /** The level the model uses when nothing is chosen. */
  readonly defaultLevel: string | null;
}

/** The model's reasoning select as grid levels, without prompt-injected and workflow levels. */
export function effortGridReasoning(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): EffortGridReasoning | null {
  const descriptor = descriptors.find(isReasoningSelect);
  if (!descriptor) return null;
  const levels = selectableProviderOptionChoices(descriptor)
    .filter((option) => !WORKFLOW_LEVELS.has(option.id))
    .map((option) => ({ id: option.id, label: option.label }));
  if (levels.length === 0) return null;
  return {
    descriptorId: descriptor.id,
    levels,
    defaultLevel: getDescriptorStringValue(descriptor),
  };
}

export interface EffortGridCell {
  /** The level a pick writes; null for a model without a reasoning control. */
  readonly value: string | null;
  readonly label: string;
}

export interface EffortGrid {
  readonly columns: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  /** One entry per row and column; null where the row's model lacks the level. */
  readonly cells: ReadonlyArray<ReadonlyArray<EffortGridCell | null>>;
}

export interface GridPosition {
  readonly row: number;
  readonly col: number;
}

/** The grid position, plus the column Up and Down aim for, so a short row does not lose it. */
export interface GridCursor extends GridPosition {
  readonly want: number;
}

export function buildEffortGrid(
  rows: ReadonlyArray<{
    readonly reasoning: EffortGridReasoning | null;
    readonly disabled: boolean;
  }>,
): EffortGrid {
  const labels = new Map<string, string>();
  for (const row of rows) {
    if (row.disabled) continue;
    if (!row.reasoning) {
      if (!labels.has(DEFAULT_COLUMN_ID)) labels.set(DEFAULT_COLUMN_ID, "Default");
      continue;
    }
    for (const level of row.reasoning.levels) {
      if (!labels.has(level.id)) labels.set(level.id, level.label);
    }
  }
  if (labels.size === 0 && rows.length > 0) labels.set(DEFAULT_COLUMN_ID, "Default");
  const seen = [...labels.keys()];
  const rank = (id: string) => {
    const index = COLUMN_ORDER.indexOf(id);
    return index >= 0 ? index : COLUMN_ORDER.length + seen.indexOf(id);
  };
  const columns = seen
    .toSorted((left, right) => rank(left) - rank(right))
    .map((id) => ({ id, label: labels.get(id)! }));
  const cells = rows.map((row) =>
    columns.map((column): EffortGridCell | null => {
      if (row.disabled) return null;
      if (!row.reasoning) {
        return column.id === DEFAULT_COLUMN_ID ? { value: null, label: column.label } : null;
      }
      const level = row.reasoning.levels.find((candidate) => candidate.id === column.id);
      return level ? { value: level.id, label: level.label } : null;
    }),
  );
  return { columns, cells };
}

function isSupportedCell(grid: EffortGrid, row: number, col: number): boolean {
  return grid.cells[row]?.[col] != null;
}

/** The column in `row` whose level sits at `value`, or -1 when the row does not offer it. */
export function findGridColumn(grid: EffortGrid, row: number, value: string | null): number {
  return grid.cells[row]?.findIndex((cell) => cell !== null && cell.value === value) ?? -1;
}

/** The row's supported column nearest `want`, the left one on a tie; -1 for an empty row. */
function nearestColumnInRow(grid: EffortGrid, row: number, want: number): number {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  grid.cells[row]?.forEach((cell, col) => {
    const distance = Math.abs(col - want);
    if (cell !== null && distance < bestDistance) {
      best = col;
      bestDistance = distance;
    }
  });
  return best;
}

/**
 * The supported cell nearest a point, for cells of one size laid out from the origin. Points use
 * the same units as `cell`.
 */
export function nearestSupportedCell(
  grid: EffortGrid,
  point: { readonly x: number; readonly y: number },
  cell: { readonly width: number; readonly height: number },
): GridPosition | null {
  let best: GridPosition | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  grid.cells.forEach((cells, row) => {
    cells.forEach((value, col) => {
      if (value === null) return;
      const dx = point.x - (col + 0.5) * cell.width;
      const dy = (point.y - (row + 0.5) * cell.height) * VERTICAL_WEIGHT;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) {
        best = { row, col };
        bestDistance = distance;
      }
    });
  });
  return best;
}

export type GridMoveKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End";

export function isGridMoveKey(key: string): key is GridMoveKey {
  return (
    key === "ArrowUp" ||
    key === "ArrowDown" ||
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "Home" ||
    key === "End"
  );
}

/**
 * Moves to the adjacent supported cell. Up and Down keep aiming for the remembered column, so
 * passing a model with fewer levels and coming back restores it. Without a cursor, any move lands
 * on the first row that has a cell.
 */
export function moveGridCursor(
  grid: EffortGrid,
  cursor: GridCursor | null,
  key: GridMoveKey,
): GridCursor | null {
  if (cursor === null) {
    for (let row = 0; row < grid.cells.length; row++) {
      const col = nearestColumnInRow(grid, row, 0);
      if (col >= 0) return { row, col, want: col };
    }
    return null;
  }
  const { row } = cursor;
  const columnCount = grid.columns.length;
  const toColumn = (col: number) => (col >= 0 ? { row, col, want: col } : cursor);
  switch (key) {
    case "ArrowLeft":
    case "ArrowRight": {
      const step = key === "ArrowRight" ? 1 : -1;
      for (let col = cursor.col + step; col >= 0 && col < columnCount; col += step) {
        if (isSupportedCell(grid, row, col)) return toColumn(col);
      }
      return cursor;
    }
    case "Home":
      return toColumn(nearestColumnInRow(grid, row, 0));
    case "End":
      return toColumn(nearestColumnInRow(grid, row, columnCount - 1));
    case "ArrowUp":
    case "ArrowDown": {
      const step = key === "ArrowDown" ? 1 : -1;
      for (let next = row + step; next >= 0 && next < grid.cells.length; next += step) {
        const col = nearestColumnInRow(grid, next, cursor.want);
        if (col >= 0) return { row: next, col, want: cursor.want };
      }
      return cursor;
    }
  }
}
