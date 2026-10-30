import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { buildInboxView, type InboxView } from "@t3tools/client-runtime/state/inbox";

import { useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import {
  isSidebarSubagentThread,
  resolveThreadLastVisitedAt,
  useSnoozeWakeClock,
} from "../Sidebar.logic";
import { inboxThreadStatus } from "./inboxStatus";

/** Every environment's Inbox. Reads quiet shells, so streaming agent text does not rebuild it. */
export function useInboxView(): InboxView {
  const shells = useQuietThreadShells();
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const serverConfigs = useServerConfigs();
  const now = useSnoozeWakeClock(shells);
  const threads = shells.filter((thread) => !isSidebarSubagentThread(thread));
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
  });
}
