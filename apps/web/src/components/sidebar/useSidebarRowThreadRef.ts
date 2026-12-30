import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useLocation } from "@tanstack/react-router";

import { useCoordinatorUi } from "../coordinator/coordinatorUi";
import { useInboxSelection } from "../inbox/inboxSelection";

/** The thread whose row lights up: in the Inbox and on the map, the one of the open card. */
export function useSidebarRowThreadRef(
  routeThreadRef: ScopedThreadRef | null,
): ScopedThreadRef | null {
  const view = useLocation({
    select: ({ pathname }) =>
      pathname === "/inbox" || pathname === "/coordinator" ? pathname : null,
  });
  const inboxThreadRef = useInboxSelection((state) => state.threadRef);
  const openCard = useCoordinatorUi((state) => state.open);
  if (view === "/inbox") return inboxThreadRef;
  if (view === "/coordinator") return openCard === null ? null : parseScopedThreadKey(openCard);
  return routeThreadRef;
}
