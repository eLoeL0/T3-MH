import { useMessages } from "gt-react";
import { useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { create } from "zustand";

import {
  gridMarkerStatuses,
  gridPresetChips,
  shownGridThreads,
  type GridMarkerStatus,
  type GridPreset,
  type GridPresetChip,
  type GridSidebarOrder,
} from "./sessionGrid.logic";
import { selectActiveGridPreset, useSessionGridStore } from "./sessionGridStore";

interface SidebarOrderPublication extends GridSidebarOrder {
  readonly orderKeys: string[];
  readonly projectNames: ReadonlyMap<string, string>;
  readonly canDrag: ReadonlySet<string>;
  readonly movePane: ((activeKey: string, overKey: string) => void) | null;
}

interface SidebarOrderStoreState extends SidebarOrderPublication {
  readonly published: boolean;
  readonly publicationKey: string;
}

const UNPUBLISHED: SidebarOrderStoreState = {
  published: false,
  publicationKey: "",
  orderKeys: [],
  existingKeys: new Set(),
  locations: new Map(),
  projectKeys: new Map(),
  projectNames: new Map(),
  canDrag: new Set(),
  movePane: null,
};

export const useSidebarOrderStore = create<SidebarOrderStoreState>()(() => UNPUBLISHED);

export function publishSidebarOrder(publication: SidebarOrderPublication): void {
  const publicationKey = [
    publication.orderKeys.join("\n"),
    [...publication.existingKeys].join("\n"),
    [...publication.locations]
      .map(([key, location]) => `${key}:${location.section}:${location.folderKey}`)
      .join("\n"),
    [...publication.projectKeys].map(([key, projectKey]) => `${key}:${projectKey}`).join("\n"),
    [...publication.projectNames].map(([key, name]) => `${key}:${name}`).join("\n"),
    [...publication.canDrag].join("\n"),
  ].join("\0");
  const current = useSidebarOrderStore.getState();
  if (current.published && current.publicationKey === publicationKey) return;
  useSidebarOrderStore.setState({ ...publication, published: true, publicationKey });
}

export function clearSidebarOrder(): void {
  useSidebarOrderStore.setState(UNPUBLISHED);
}

export function readShownGridKeys(): string[] {
  const preset = selectActiveGridPreset(useSessionGridStore.getState());
  return preset === null ? [] : shownGridThreads(preset, useSidebarOrderStore.getState());
}

export function useShownGridKeys(): string[] {
  const preset = useSessionGridStore(selectActiveGridPreset);
  const order = useSidebarOrderStore(
    useShallow(({ orderKeys, existingKeys, locations, projectKeys }) => ({
      orderKeys,
      existingKeys,
      locations,
      projectKeys,
    })),
  );
  return preset === null ? [] : shownGridThreads(preset, order);
}

function subscribeGridStores(listener: () => void): () => void {
  const unsubscribeGrid = useSessionGridStore.subscribe(listener);
  const unsubscribeOrder = useSidebarOrderStore.subscribe(listener);
  return () => {
    unsubscribeGrid();
    unsubscribeOrder();
  };
}

let markerStatusCache: {
  readonly presets: readonly GridPreset[];
  readonly order: GridSidebarOrder;
  readonly statuses: ReadonlyMap<string, GridMarkerStatus>;
} | null = null;

// Every sidebar row asks, so the map is built once per change and each row reads one key.
function readGridMarkerStatuses(): ReadonlyMap<string, GridMarkerStatus> {
  const { presets } = useSessionGridStore.getState();
  const order = useSidebarOrderStore.getState();
  if (markerStatusCache?.presets !== presets || markerStatusCache.order !== order) {
    markerStatusCache = { presets, order, statuses: gridMarkerStatuses(presets, order) };
  }
  return markerStatusCache.statuses;
}

export function useGridMarkerStatus(threadKey: string): GridMarkerStatus | null {
  return useSyncExternalStore(
    subscribeGridStores,
    () => readGridMarkerStatuses().get(threadKey) ?? null,
  );
}

export function useGridPresetChips(): ReadonlyArray<GridPresetChip> {
  const { presets, activePresetId } = useSessionGridStore(
    useShallow(({ presets, activePresetId }) => ({ presets, activePresetId })),
  );
  const { projectKeys, projectNames } = useSidebarOrderStore(
    useShallow(({ projectKeys, projectNames }) => ({ projectKeys, projectNames })),
  );
  const resolve = useMessages();
  return gridPresetChips({ presets, activePresetId, projectKeys, projectNames, resolve });
}
