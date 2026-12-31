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

export const isAtEndOfWork = ({ reason }: WaitingRow) =>
  reason === "finished" || reason === "completed";

/** A sub-agent can still ask after the session has ended its work. That comes before the check. */
const asksBesides = (row: WaitingRow) => isWaitingRow(row) && !isAtEndOfWork(row);

/** A checker looks at the work, or does so in a moment. So there is no news for the user yet. */
export function isBeingChecked(open: OpenNotes | null, row: WaitingRow): boolean {
  if (asksBesides(row)) return false;
  const state = checkOf(open, row)?.state;
  return state === "waiting" || state === "checking";
}

/** The check that still found faults after the last round, so the user decides. */
export function stuckCheckOf(open: OpenNotes | null, row: WaitingRow): CoordinatorCheck | null {
  const check = asksBesides(row) ? null : checkOf(open, row);
  return check?.state === "stuck" ? check : null;
}

/** The check whose faults the session mends in its new run. Null once it has a newer task. */
export function mendedCheckOf(
  open: OpenNotes | null,
  { thread, activity }: Pick<InboxRow, "thread" | "activity">,
): CoordinatorCheck | null {
  const { environmentId, id, latestUserAuthoredMessageAt } = thread;
  if (activity === null || open?.notes.checking.on !== true) return null;
  if (open.environmentId !== environmentId) return null;
  const check = open.notes.checks.find(({ threadId }) => threadId === id);
  const isNewTask = Date.parse(latestUserAuthoredMessageAt ?? "") > Date.parse(check?.at ?? "");
  return check?.state === "faults" && !isNewTask ? check : null;
}

/**
 * Whether the row waits for the user now. False for a finished session that only offers what
 * could come next, and for one that the coordinator still reads or checks.
 */
export function needsUser(open: OpenNotes | null, row: WaitingRow): boolean {
  if (stuckCheckOf(open, row) !== null) return true;
  if (isBeingChecked(open, row)) return false;
  if (!isWaitingRow(row) || isBeingRead(open, row)) return false;
  if (!isAtEndOfWork(row)) return true;
  const ask = askOf(open, row);
  if (ask !== null) return ask.needsUser;
  const headline = row.thread.latestReport?.headline ?? "";
  const { status } = splitReportStatus(headline);
  return status !== "done" && status !== "fyi";
}
