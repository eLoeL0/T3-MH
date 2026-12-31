import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isSubagentShellActive } from "@t3tools/client-runtime/state/thread-subagents";
import type { CoordinatorNotes } from "@t3tools/contracts/coordinatorNotes";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";

import { checkerNode } from "./mapLayout";
import type { MapSession } from "./mapModel";

export interface MapMessage {
  /** A session key, `${sessionKey}/${subKey}`, or the node of a checker. */
  readonly node: string;
  readonly up: boolean;
  readonly ask: boolean;
}

const FRESH_MS = 20_000;
const MOST_AT_ONCE = 12;

type Timed = MapMessage & { readonly at: number };

/** The newest ones, the oldest of them first. */
const newest = (found: Timed[]): MapMessage[] =>
  found
    .sort((a, b) => b.at - a.at)
    .slice(0, MOST_AT_ONCE)
    .reverse()
    .map(({ node, up, ask }) => ({ node, up, ask }));

const timeOf = (value: string | null | undefined) => (value ? Date.parse(value) : NaN);

/** When the agent began to wait for an answer that it did not wait for before. */
function newRequestAt(before: EnvironmentThreadShell | undefined, after: EnvironmentThreadShell) {
  const request = after.source.pendingRuntimeRequest;
  // The provider signs in again by itself, so nobody gets a message.
  if (request === null || request.kind === "auth_refresh") return NaN;
  return request.id === before?.source.pendingRuntimeRequest?.id
    ? NaN
    : request.createdAt.epochMilliseconds;
}

/** When the latest run ended by itself, if it did so since `before`. */
function completedAt(before: EnvironmentThreadShell | undefined, after: EnvironmentThreadShell) {
  const run = after.latestRun;
  if (run?.status !== "completed" || run.completedAt === null) return NaN;
  // By run, not by time: older servers move the time of the same end with each update.
  const isKnown = before?.latestRun?.runId === run.runId && before.latestRun.completedAt !== null;
  const { latestRunQuiet, latestRunStopRequested } = after.source;
  return isKnown || latestRunQuiet === true || latestRunStopRequested === true
    ? NaN
    : timeOf(run.completedAt);
}

/** When the user answered, and the same run went on. The summary has only the time of its change. */
function answeredAt(before: EnvironmentThreadShell, after: EnvironmentThreadShell) {
  const request = before.source.pendingRuntimeRequest;
  const goesOn =
    after.source.pendingRuntimeRequest === null &&
    threadRuntimeIsActive(after.runtime) &&
    after.latestRun?.runId === before.latestRun?.runId;
  if (request === null || request.kind === "auth_refresh" || !goesOn) return NaN;
  // An answer that came as a message has its own light already.
  return timeOf(after.latestUserAuthoredMessageAt) > request.createdAt.epochMilliseconds
    ? NaN
    : timeOf(after.updatedAt);
}

/** When the user wrote to the session. */
function authoredAt(before: EnvironmentThreadShell, after: EnvironmentThreadShell) {
  const at = timeOf(after.latestUserAuthoredMessageAt);
  return at <= timeOf(before.latestUserAuthoredMessageAt) ? NaN : at;
}

/** When the session gave the sub-agent its first or its next task. */
function taskedAt(before: EnvironmentThreadShell | undefined, after: EnvironmentThreadShell) {
  if (before === undefined) return timeOf(after.createdAt);
  // The first message of a new sub-agent can come after its summary. It is the same task.
  if (before.latestUserMessageAt === null || isProviderNativeSubagentThread(after.source)) {
    return NaN;
  }
  const at = timeOf(after.latestUserMessageAt);
  const isOwn = after.latestUserMessageAt === after.latestUserAuthoredMessageAt;
  return isOwn || at <= timeOf(before.latestUserMessageAt) ? NaN : at;
}

/** Sub-agents of the provider can work without a run. Then only their activity tells the end. */
function nativeEndAt(
  session: EnvironmentThreadShell,
  before: EnvironmentThreadShell | undefined,
  after: EnvironmentThreadShell,
) {
  const ended =
    after.latestRun === null &&
    before !== undefined &&
    isSubagentShellActive(before.source) &&
    !isSubagentShellActive(after.source);
  // A stop of the session stops them too, and that is no message.
  const status = session.latestRun?.status;
  const isStopped = status === "interrupted" || status === "cancelled" || status === "rolled_back";
  return ended && !isStopped ? timeOf(after.updatedAt) : NaN;
}

/**
 * The messages that went over the lines between two states of the summaries, the oldest first.
 * `nowMs` is on the clock of the server that wrote the times. Old changes give nothing, so a
 * reconnect after sleep starts no storm of lights.
 */
export function mapMessages(
  before: ReadonlyMap<string, EnvironmentThreadShell>,
  after: ReadonlyMap<string, EnvironmentThreadShell>,
  sessions: ReadonlyArray<MapSession>,
  nowMs: number,
): MapMessage[] {
  const found: Timed[] = [];
  // One light per line and direction, also if two changes tell the same event.
  const add = (node: string, up: boolean, ask: boolean, times: ReadonlyArray<number>) => {
    const fresh = times.filter((at) => nowMs - at <= FRESH_MS);
    if (fresh.length > 0) found.push({ node, up, ask, at: Math.max(...fresh) });
  };
  for (const session of sessions) {
    const was = before.get(session.key);
    const now = after.get(session.key);
    // A session that was not known before has no news, only a past.
    if (!was || !now) continue;
    if (was !== now) {
      add(session.key, false, false, [authoredAt(was, now), answeredAt(was, now)]);
      add(session.key, true, session.mood === "ask", [
        completedAt(was, now),
        newRequestAt(was, now),
      ]);
    }
    for (const sub of session.subs) {
      const subWas = before.get(sub.key);
      const subNow = after.get(sub.key);
      if (!subNow || subWas === subNow) continue;
      const node = `${session.key}/${sub.key}`;
      const requestAt = newRequestAt(subWas, subNow);
      add(node, false, false, [taskedAt(subWas, subNow)]);
      add(node, true, nowMs - requestAt <= FRESH_MS, [
        completedAt(subWas, subNow),
        nativeEndAt(now, subWas, subNow),
        requestAt,
      ]);
    }
  }
  return newest(found);
}

/**
 * What the coordinator sent between two states of its notebook: a checker to its work, and an
 * answer, faults or open tasks to a session. `sessions` are the ones of its server.
 */
export function noteMessages(
  before: CoordinatorNotes,
  after: CoordinatorNotes,
  sessions: ReadonlyArray<MapSession>,
  nowMs: number,
): MapMessage[] {
  const found: Timed[] = [];
  const add = (node: string, at: string) => {
    if (nowMs - timeOf(at) <= FRESH_MS) found.push({ node, up: false, ask: false, at: timeOf(at) });
  };
  const checkers = new Set(before.checks.map(({ checkerId }) => checkerId));
  const known = new Set(before.decisions.map(({ id }) => id));
  for (const { key, thread } of sessions) {
    const check = after.checks.find(({ threadId }) => threadId === thread.id);
    if (check?.state === "checking" && !checkers.has(check.checkerId)) {
      add(checkerNode(key), check.at);
    }
    for (const { id, threadId, by, step, at } of after.decisions) {
      if (threadId !== thread.id || by !== "coordinator" || known.has(id)) continue;
      // The summary of the session tells the answer to a request already.
      if (step !== undefined || id === `${threadId}:${thread.latestRun?.runId}`) add(key, at);
    }
  }
  return newest(found);
}
