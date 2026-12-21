import { msg, mSource } from "gt-react";

import type { SidebarSection } from "./components/Sidebar.logic";
import type { MessageResolver } from "./i18n/messages";

export interface PaneLocation {
  readonly section: SidebarSection;
  readonly folderKey: string | null;
}

export type GridPresetSource =
  | { readonly kind: "project"; readonly projectKey: string }
  | { readonly kind: "custom"; readonly members: readonly string[] };

export interface GridPreset {
  readonly id: string;
  readonly name: string | null;
  readonly rows: number;
  readonly cols: number;
  readonly source: GridPresetSource;
}

export type CustomGridPreset = GridPreset & {
  readonly source: Extract<GridPresetSource, { kind: "custom" }>;
};

export function isCustomGridPreset(preset: GridPreset): preset is CustomGridPreset {
  return preset.source.kind === "custom";
}

/** What the sidebar publishes for the grid; `projectKeys` maps a thread to its project's `projectKey`. */
export interface GridSidebarOrder {
  readonly orderKeys: readonly string[];
  readonly existingKeys: ReadonlySet<string>;
  readonly locations: ReadonlyMap<string, PaneLocation>;
  readonly projectKeys: ReadonlyMap<string, string>;
}

export type GridMarkerStatus = `${"project" | "custom"}-${"shown" | "overflow"}`;

export interface GridPresetChip {
  readonly id: string;
  readonly name: string;
  readonly hasCustomName: boolean;
  readonly projectKeys: readonly string[];
  readonly isActive: boolean;
  readonly kind: GridPresetSource["kind"];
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

/** A project preset holds its project's threads that are not snoozed or settled, so it never stores members. */
export function presetGridThreads(preset: GridPreset, order: GridSidebarOrder): string[] {
  const { source } = preset;
  if (source.kind === "custom") {
    return orderGridThreads(order.orderKeys, source.members, order.existingKeys);
  }
  return order.orderKeys.filter((key) => {
    const section = order.locations.get(key)?.section;
    return (
      order.existingKeys.has(key) &&
      order.projectKeys.get(key) === source.projectKey &&
      section !== undefined &&
      section !== "snoozed" &&
      section !== "settled"
    );
  });
}

export function shownGridThreads(preset: GridPreset, order: GridSidebarOrder): string[] {
  const ordered = presetGridThreads(preset, order);
  return ordered.slice(0, computeGridLayout(ordered.length, preset.rows, preset.cols).shown);
}

export function gridMarkerStatuses(
  presets: readonly GridPreset[],
  order: GridSidebarOrder,
): ReadonlyMap<string, GridMarkerStatus> {
  const shownKeys = new Set<string>();
  const customKeys = new Set<string>();
  const heldKeys = new Set<string>();
  for (const preset of presets) {
    const ordered = presetGridThreads(preset, order);
    const shown = computeGridLayout(ordered.length, preset.rows, preset.cols).shown;
    const custom = isCustomGridPreset(preset);
    ordered.forEach((key, index) => {
      heldKeys.add(key);
      if (index < shown) shownKeys.add(key);
      if (custom) customKeys.add(key);
    });
  }
  const statuses = new Map<string, GridMarkerStatus>();
  for (const key of heldKeys) {
    statuses.set(
      key,
      `${customKeys.has(key) ? "custom" : "project"}-${shownKeys.has(key) ? "shown" : "overflow"}`,
    );
  }
  return statuses;
}

function deriveGridPresetName(
  projectNames: readonly string[],
  resolve: MessageResolver = mSource,
): string {
  return projectNames.length === 0
    ? resolve(msg({ context: "name of a session grid preset that holds no project yet" })`Grid`)
    : projectNames.join(" + ");
}

export function gridPresetChips(input: {
  readonly presets: readonly GridPreset[];
  readonly activePresetId: string | null;
  readonly projectKeys: ReadonlyMap<string, string>;
  readonly projectNames: ReadonlyMap<string, string>;
  readonly resolve?: MessageResolver;
}): GridPresetChip[] {
  return input.presets.map((preset) => {
    const { source } = preset;
    const projectKeys =
      source.kind === "project"
        ? [source.projectKey]
        : [
            ...new Set(
              source.members.flatMap((key) => {
                const projectKey = input.projectKeys.get(key);
                return projectKey === undefined ? [] : [projectKey];
              }),
            ),
          ];
    return {
      id: preset.id,
      name:
        preset.name ??
        deriveGridPresetName(
          projectKeys.flatMap((key) => {
            const name = input.projectNames.get(key);
            return name === undefined ? [] : [name];
          }),
          input.resolve,
        ),
      hasCustomName: preset.name !== null,
      projectKeys,
      isActive: preset.id === input.activePresetId,
      kind: source.kind,
    };
  });
}

/** Cmd+G and the size picker act on the active preset, else the first one. */
export function gridTogglePreset(input: {
  readonly presets: readonly GridPreset[];
  readonly activePresetId: string | null;
}): GridPreset | null {
  return (
    input.presets.find((preset) => preset.id === input.activePresetId) ?? input.presets[0] ?? null
  );
}

/** Add to grid edits the active preset if it is custom, else the custom one used last. */
export function gridMemberTarget(input: {
  readonly presets: readonly GridPreset[];
  readonly activePresetId: string | null;
  readonly lastCustomPresetId: string | null;
}): CustomGridPreset | null {
  const custom = input.presets.filter(isCustomGridPreset);
  return (
    custom.find((preset) => preset.id === input.activePresetId) ??
    custom.find((preset) => preset.id === input.lastCustomPresetId) ??
    custom.at(-1) ??
    null
  );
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
  readonly preset: GridPreset | null;
}): boolean {
  const { open, preset } = input;
  if (!open || preset === null) return false;
  return preset.source.kind === "project" || preset.source.members.length > 0;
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

/** Grid members settled or snoozed since the sidebar's last look; adding one already shelved keeps it. */
export function newlyShelvedGridMembers(input: {
  readonly members: readonly string[];
  readonly previousActive: ReadonlySet<string>;
  readonly shelved: ReadonlySet<string>;
}): string[] {
  return input.members.filter((key) => input.previousActive.has(key) && input.shelved.has(key));
}
