import type { InboxRow } from "@t3tools/client-runtime/state/inbox";

/** Whether the row holds a question for the user, not only news such as a finished report. */
export function isWaitingRow(row: InboxRow): boolean {
  switch (row.reason) {
    case "approval":
    case "input":
    case "guest":
    case "plan":
      return true;
    case "finished":
    case "completed":
      return row.thread.latestReport?.asksUser === true || row.thread.awaitsUser === true;
    default:
      return false;
  }
}
