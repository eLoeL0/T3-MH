import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  CoordinatorAsk,
  CoordinatorCheck,
  CoordinatorNotes,
} from "@t3tools/contracts/coordinatorNotes";
import { splitReportStatus } from "@t3tools/shared/inbox";

/** What the coordinator keeps, and the one server that the sessions in it run on. */
export interface OpenNotes {
  readonly environmentId: EnvironmentId;
  readonly notes: CoordinatorNotes;
}

/** What tells if a row waits: the Inbox has it, and a notification too. */
export type WaitingRow = Pick<InboxRow, "reason" | "thread">;

/** Whether the row holds a question for the user, not only news such as a finished report. */
export function isWaitingRow(row: WaitingRow): boolean {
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

/** The server's name for the row's question. Null for one that the coordinator never reads. */
export function askIdOf(row: WaitingRow): string | null {
  if (!isWaitingRow(row)) return null;
  switch (row.reason) {
    case "approval":
    case "input":
      return row.thread.source.pendingRuntimeRequest?.id ?? null;
    case "finished":
    case "completed":
      return row.thread.latestRun?.runId ?? null;
    default:
      return null;
  }
}

/** What the coordinator has for the question that the row holds now. */
export function askOf(open: OpenNotes | null, row: WaitingRow): CoordinatorAsk | null {
  if (open?.notes.reads !== true || open.environmentId !== row.thread.environmentId) return null;
  const askId = askIdOf(row);
  if (askId === null) return null;
  return (
    open.notes.asks.find((ask) => ask.threadId === row.thread.id && ask.askId === askId) ?? null
  );
}

/** The coordinator has the question, so it does not wait for the user yet. */
export const isBeingRead = (open: OpenNotes | null, row: WaitingRow): boolean =>
  askOf(open, row)?.state === "reading";

/** The check of the work that the session stands at now. Null once it goes on. */
export function checkOf(open: OpenNotes | null, row: WaitingRow): CoordinatorCheck | null {
  const { environmentId, id, latestRun } = row.thread;
  if (open?.notes.checking.on !== true || open.environmentId !== environmentId) return null;
  return (
    open.notes.checks.find(
      ({ threadId, runId }) => threadId === id && runId === latestRun?.runId,
    ) ?? null
  );
}

/** A checker looks at the work, or does so in a moment. So there is no news for the user yet. */
export function isBeingChecked(open: OpenNotes | null, row: WaitingRow): boolean {
  const state = checkOf(open, row)?.state;
  return state === "waiting" || state === "checking";
}

/**
 * Whether the row waits for the user now. False for a finished session that only offers what
 * could come next, and for one that the coordinator still reads or checks.
 */
export function needsUser(open: OpenNotes | null, row: WaitingRow): boolean {
  if (checkOf(open, row)?.state === "stuck") return true;
  if (isBeingChecked(open, row)) return false;
  if (!isWaitingRow(row) || isBeingRead(open, row)) return false;
  if (row.reason !== "finished" && row.reason !== "completed") return true;
  const ask = askOf(open, row);
  if (ask !== null) return ask.needsUser;
  const headline = row.thread.latestReport?.headline ?? "";
  const { status } = splitReportStatus(headline);
  return status !== "done" && status !== "fyi";
}
