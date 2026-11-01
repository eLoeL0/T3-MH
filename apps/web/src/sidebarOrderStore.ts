import { useShallow } from "zustand/react/shallow";
import { create } from "zustand";

import { shownGridThreads, type PaneLocation } from "./sessionGrid.logic";
import { useSessionGridStore } from "./sessionGridStore";

interface SidebarOrderPublication {
  readonly orderKeys: string[];
  readonly existingKeys: ReadonlySet<string>;
  readonly locations: ReadonlyMap<string, PaneLocation>;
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
  const { members, rows, cols } = useSessionGridStore.getState();
  const { orderKeys, existingKeys } = useSidebarOrderStore.getState();
  return shownGridThreads(orderKeys, members, existingKeys, rows, cols);
}

export function useShownGridKeys(): string[] {
  const { members, rows, cols } = useSessionGridStore(
    useShallow(({ members, rows, cols }) => ({ members, rows, cols })),
  );
  const { orderKeys, existingKeys } = useSidebarOrderStore(
    useShallow(({ orderKeys, existingKeys }) => ({ orderKeys, existingKeys })),
  );
  return shownGridThreads(orderKeys, members, existingKeys, rows, cols);
}
