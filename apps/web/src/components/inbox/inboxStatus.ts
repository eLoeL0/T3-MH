import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { InboxThreadStatus } from "@t3tools/client-runtime/state/inbox";

import { resolveSidebarThreadStatus, resolveThreadStatusPill } from "../Sidebar.logic";

/** T3's own status pill, in the Inbox's words. `lastVisitedAt` is the resolved visit mark. */
export function inboxThreadStatus(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): InboxThreadStatus {
  const pill = resolveThreadStatusPill({ thread: { ...thread, lastVisitedAt } });
  switch (pill?.label) {
    case "Pending Approval":
      return "approval";
    case "Awaiting Input":
      return "input";
    case "Guest Request":
      return "guest";
    case "Failed":
      return resolveSidebarThreadStatus(thread) === "limited" ? "limited" : "failed";
    case "Plan Ready":
      return "plan";
    case "Completed":
      return "completed";
    case "Working":
      return "working";
    case "Connecting":
      return "connecting";
    case "Waiting":
      return "waiting";
    case undefined:
      return null;
  }
}
