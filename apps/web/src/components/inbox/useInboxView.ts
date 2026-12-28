import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { buildInboxView, type InboxView } from "@t3tools/client-runtime/state/inbox";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";

import { useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import { useHeldInboxKeys } from "./inboxSendHold";
import { inboxThreadStatus } from "./inboxStatus";

/**
 * Every environment's Inbox. Reads quiet shells, so streaming agent text does not rebuild it.
 * A row whose send is on hold leaves Needs you until the send settles or is undone.
 */
export function useInboxView(): InboxView {
  const shells = useQuietThreadShells();
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const serverConfigs = useServerConfigs();
  const now = useSnoozeWakeClock(shells);
  const hiddenKeys = useHeldInboxKeys();
  const threads = shells.filter((thread) => isListedThreadLineage(thread.lineage));
  const projectOrderByEnvironment = new Map<string, ReadonlyArray<string>>();
  for (const [environmentId, config] of serverConfigs) {
    projectOrderByEnvironment.set(environmentId, config.settings.inboxProjectOrder);
  }
  return buildInboxView({
    threads,
    statusOf: (thread) =>
      inboxThreadStatus(
        thread,
        resolveThreadLastVisitedAt(
          thread.lastVisitedAt,
          localVisits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
        ),
      ),
    projectOrderByEnvironment,
    now,
    hiddenKeys,
  });
}
