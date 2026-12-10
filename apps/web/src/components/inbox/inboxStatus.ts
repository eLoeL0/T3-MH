import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { InboxThreadStatus } from "@t3tools/client-runtime/state/inbox";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

import { resolveThreadStatusPill } from "../Sidebar.logic";

/** T3's own status pill, in the Inbox's words. `lastVisitedAt` is the resolved visit mark. */
export function inboxThreadStatus(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): InboxThreadStatus {
  const pill = resolveThreadStatusPill({ thread: { ...thread, lastVisitedAt } });
  // Pill labels are untranslated `msg()` strings, so they compare as the English text.
  switch (pill?.label) {
    case "Pending Approval":
      return "approval";
    case "Awaiting Input":
      return "input";
    case "Guest Request":
      return "guest";
    case "Failed":
      return resolveThreadListStatus(thread) === "limited" ? "limited" : "failed";
    case "Plan Ready":
      return "plan";
    case "Completed":
      return "completed";
    case "Working":
      return "working";
    case "Connecting":
    case "Reconnecting":
      return "connecting";
    case "Waiting":
      return "waiting";
    default:
      return null;
  }
}
