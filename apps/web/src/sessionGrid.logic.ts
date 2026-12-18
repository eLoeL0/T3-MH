import type { SidebarSection } from "./components/Sidebar.logic";

export interface PaneLocation {
  readonly section: SidebarSection;
  readonly folderKey: string | null;
}

export function computeGridLayout(count: number, pickedRows: number, pickedCols: number) {
  const shown = Math.min(count, pickedRows * pickedCols);
  const overflow = count - shown;
  if (shown === 0) return { shown, overflow, tracks: 0, rows: 0, spans: [] as number[] };
  const cols = Math.min(pickedCols, shown);
  const last = shown % cols || cols;
  const spans = Array.from({ length: shown }, (_, index) => (index < shown - last ? last : cols));
  return { shown, overflow, tracks: cols * last, rows: Math.ceil(shown / cols), spans };
}

export function orderGridThreads(
  sidebarOrder: readonly string[],
  members: readonly string[],
  existing: ReadonlySet<string>,
): string[] {
  const memberSet = new Set(members);
  const orderSet = new Set(sidebarOrder);
  return [
    ...sidebarOrder.filter((key) => memberSet.has(key) && existing.has(key)),
    ...members.filter((key) => !orderSet.has(key) && existing.has(key)),
  ];
}

export function shownGridThreads(
  sidebarOrder: readonly string[],
  members: readonly string[],
  existing: ReadonlySet<string>,
  rows: number,
  cols: number,
): string[] {
  const ordered = orderGridThreads(sidebarOrder, members, existing);
  return ordered.slice(0, computeGridLayout(ordered.length, rows, cols).shown);
}

export function isPaneMoveAllowed(a: PaneLocation, b: PaneLocation): boolean {
  return a.section === b.section && a.folderKey === b.folderKey;
}

export function isGridActive(input: {
  readonly open: boolean;
  readonly shownKeys: readonly string[];
  readonly routeKey: string | null;
}): boolean {
  return input.open && input.routeKey !== null && input.shownKeys.includes(input.routeKey);
}

/** Depends only on the store, because the frozen sidebar is what publishes the order. */
export function isSidebarFrozenForGrid(input: {
  readonly open: boolean;
  readonly memberCount: number;
}): boolean {
  return input.open && input.memberCount > 0;
}

/** The route must leave a removed pane first, or the grid drops out with panes left. */
export function resolveGridRemoval(input: {
  readonly threadKey: string;
  readonly active: boolean;
  readonly shown: readonly string[];
  readonly routeKey: string | null;
}): { readonly navigateTo: string | null; readonly close: boolean } {
  if (!input.active || input.routeKey !== input.threadKey) {
    return { navigateTo: null, close: false };
  }
  const index = input.shown.indexOf(input.threadKey);
  const next = input.shown[index + 1] ?? input.shown[index - 1] ?? null;
  return { navigateTo: next, close: next === null };
}

export function resolveGridToggle(input: {
  readonly open: boolean;
  readonly shown: readonly string[];
  readonly routeKey: string | null;
}): { readonly open: boolean; readonly navigateTo: string | null; readonly hint?: true } {
  const { open, shown, routeKey } = input;
  if (isGridActive({ open, shownKeys: shown, routeKey })) return { open: false, navigateTo: null };
  const first = shown[0];
  if (first === undefined) return { open: false, navigateTo: null, hint: true };
  const routeShown = routeKey !== null && shown.includes(routeKey);
  return { open: true, navigateTo: routeShown ? null : first };
}

/** Grid members that moved into Settled since the sidebar's last look; adding a settled one keeps it. */
export function newlySettledGridMembers(input: {
  readonly members: readonly string[];
  readonly previousUnsettled: ReadonlySet<string>;
  readonly settled: ReadonlySet<string>;
}): string[] {
  return input.members.filter((key) => input.previousUnsettled.has(key) && input.settled.has(key));
}
