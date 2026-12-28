import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";
import { create } from "zustand";

interface InboxSelectionState {
  /** The thread of the Inbox row on screen, while the Inbox is open. */
  readonly threadRef: ScopedThreadRef | null;
}

export const useInboxSelection = create<InboxSelectionState>(() => ({ threadRef: null }));

/** Tells the sidebar which thread the Inbox shows, so its row lights up there. */
export function useInboxSelectionPublisher(threadRef: ScopedThreadRef | null) {
  const environmentId = threadRef?.environmentId ?? null;
  const threadId = threadRef?.threadId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sidebar is a sibling tree; it reads the Inbox selection from this store and loses it when the Inbox unmounts
  useEffect(() => {
    useInboxSelection.setState({
      threadRef: environmentId === null || threadId === null ? null : { environmentId, threadId },
    });
  }, [environmentId, threadId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the sidebar highlight when the Inbox closes
  useEffect(() => () => useInboxSelection.setState({ threadRef: null }), []);
}
