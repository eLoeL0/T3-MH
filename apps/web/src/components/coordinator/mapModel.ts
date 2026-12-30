// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { InboxRow, InboxView } from "@t3tools/client-runtime/state/inbox";
import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  effectiveIgnored,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import { isSubagentShellActive } from "@t3tools/client-runtime/state/thread-subagents";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorMap } from "@t3tools/contracts/coordinatorMap";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import * as DateTime from "effect/DateTime";

import { isWaitingRow } from "./mapMood";

export type MapMood = "working" | "waiting" | "ask" | "failed" | "done" | "idle";

export interface MapSub {
  readonly key: string;
  readonly name: string;
  /** What it does, or what it found when it is over. */
  readonly words: string;
  readonly over: boolean;
  readonly thread: EnvironmentThreadShell;
}

export interface MapSite {
  readonly key: string;
  readonly host: string;
  readonly port: number;
  readonly pid: number | null;
  readonly url: string;
  readonly processName: string | null;
  readonly environmentId: EnvironmentId;
}

export interface MapSession {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly projectKey: string;
  readonly projectTitle: string;
  readonly title: string;
  readonly mood: MapMood;
  /** The question is a permission. */
  readonly permission: boolean;
  readonly label: string;
  /** Start of the run while it works, when the question came, or when the run ended. */
  readonly since: string | null;
  /** While it sleeps: when it wakes. */
  readonly wakesAt: string | null;
  /** While it sleeps: the message that its alarm sends then. */
  readonly wakeMessage: string | null;
  /** Its time has come, and the user has not looked at it since. */
  readonly woke: boolean;
  readonly progress: {
    readonly done: number;
    readonly running: number;
    readonly total: number;
  } | null;
  readonly summary: string;
  readonly row: InboxRow;
  readonly thread: EnvironmentThreadShell;
  readonly subs: ReadonlyArray<MapSub>;
  readonly sites: ReadonlyArray<MapSite>;
}

export interface MapSessionsInput {
  readonly map: Pick<CoordinatorMap, "members">;
  /** Inbox rows by thread key. */
  readonly rows: ReadonlyMap<string, InboxRow>;
  /** Every thread summary by thread key, sub-agents included. */
  readonly threads: ReadonlyMap<string, EnvironmentThreadShell>;
  /** Null while the project is not known. */
  readonly projectOf: (
    thread: EnvironmentThreadShell,
  ) => { readonly key: string; readonly title: string } | null;
  readonly localServers: ReadonlyMap<EnvironmentId, ReadonlyArray<DiscoveredLocalServer>>;
  /** Sessions whose answer is on hold for Undo, or on its way. */
  readonly heldKeys: ReadonlySet<string>;
  /** Moves at least each time a snooze ends. */
  readonly now: number;
  readonly lastVisitedAt: (key: string, thread: EnvironmentThreadShell) => string | undefined;
}

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const byKey = (a: { readonly key: string }, b: { readonly key: string }) =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

const isGone = (thread: EnvironmentThreadShell) =>
  thread.archivedAt !== null || thread.deletedAt !== null;

function groupBy<Key, Value>(values: Iterable<Value>, keyOfValue: (value: Value) => Key | null) {
  const groups = new Map<Key, Value[]>();
  for (const value of values) {
    const key = keyOfValue(value);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(value);
    else groups.set(key, [value]);
  }
  return groups;
}

const parentKeyOf = (thread: EnvironmentThreadShell) => {
  const { parentThreadId, relationshipToParent, sideChat } = thread.lineage;
  return relationshipToParent === "subagent" &&
    sideChat !== true &&
    parentThreadId !== null &&
    !isGone(thread)
    ? scopedThreadKey(scopeThreadRef(thread.environmentId, parentThreadId))
    : null;
};

/** All sub-agents below a session, also below another sub-agent, in the order they started. */
function descendantsOf(
  key: string,
  childrenByParent: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>,
) {
  const found = new Map<string, EnvironmentThreadShell>();
  const parents = [key];
  for (let parent = parents.pop(); parent !== undefined; parent = parents.pop()) {
    for (const thread of childrenByParent.get(parent) ?? []) {
      const childKey = keyOf(thread);
      if (childKey === key || found.has(childKey)) continue;
      found.set(childKey, thread);
      parents.push(childKey);
    }
  }
  // A second task moves the start of the latest run, so the first start keeps the order still.
  return [...found]
    .map(([childKey, thread]) => ({ key: childKey, thread }))
    .sort((a, b) => Date.parse(a.thread.createdAt) - Date.parse(b.thread.createdAt) || byKey(a, b));
}

const runStartOf = (thread: EnvironmentThreadShell) =>
  resolveThreadWorkingStartedAt(thread) ??
  thread.latestRun?.startedAt ??
  thread.latestRun?.requestedAt ??
  null;

function subOf(key: string, thread: EnvironmentThreadShell): MapSub {
  const over = !isSubagentShellActive(thread.source);
  return {
    key,
    name: thread.workflowRun?.step ?? thread.title,
    words: (over ? thread.latestReport?.line.trim() : "") || thread.title,
    over,
    thread,
  };
}

function siteOf(environmentId: EnvironmentId, server: DiscoveredLocalServer): MapSite {
  return {
    key: `${environmentId}:${server.host}:${server.port}`,
    host: server.host,
    port: server.port,
    pid: server.pid,
    url: server.url,
    processName: server.processName,
    environmentId,
  };
}

type Mood = Pick<MapSession, "mood" | "label">;

function moodOf(row: InboxRow): Mood {
  if (isWaitingRow(row)) {
    return { mood: "ask", label: row.reason === "approval" ? "Permission" : "Needs you" };
  }
  if (row.tab === "later") {
    return { mood: "idle", label: effectiveIgnored(row.thread) ? "Ignored" : "Snoozed" };
  }
  if (row.activity === "queued") return { mood: "idle", label: "Queued" };
  if (row.activity === "waiting") return { mood: "waiting", label: "Waiting" };
  if (row.activity !== null) return { mood: "working", label: "Working" };
  if (row.reason === "limited") return { mood: "failed", label: "Limit reached" };
  if (row.reason === "failed" || row.reason === "start-failed") {
    return { mood: "failed", label: "Failed" };
  }
  return { mood: "done", label: "Done" };
}

function snoozeOf(
  thread: EnvironmentThreadShell,
  nowMs: number,
  lastVisitedAt: string | undefined,
): Pick<MapSession, "wakesAt" | "wakeMessage" | "woke"> {
  const now = new Date(nowMs).toISOString();
  if (effectiveSnoozed(thread, { now })) {
    const { snoozedUntil, snoozeWakeMessage } = thread;
    return { wakesAt: snoozedUntil ?? null, wakeMessage: snoozeWakeMessage ?? null, woke: false };
  }
  const wokeAt = threadWokeAt(thread, { now });
  const isSeen =
    wokeAt === null ||
    (lastVisitedAt !== undefined && Date.parse(lastVisitedAt) >= Date.parse(wokeAt));
  return { wakesAt: null, wakeMessage: null, woke: !isSeen };
}

/** When the question of a session came. A request of a sub-agent shows on its session too. */
function askedAt(
  { thread, reason }: InboxRow,
  below: ReadonlyArray<{ readonly thread: EnvironmentThreadShell }>,
): string | null {
  if (reason === "approval" || reason === "input") {
    const request =
      thread.source.pendingRuntimeRequest ??
      below.find((sub) => sub.thread.source.pendingRuntimeRequest !== null)?.thread.source
        .pendingRuntimeRequest;
    return request ? DateTime.formatIso(request.createdAt) : (thread.pendingUserInputAt ?? null);
  }
  // The summary has no time for a guest message.
  if (reason === "guest") return null;
  return thread.latestReport?.asksUser === true
    ? thread.latestReport.at
    : (thread.latestRun?.completedAt ?? null);
}

/** The Inbox has no row for a session that never ran, or whose answer is on hold. */
const rowWithout = (key: string, thread: EnvironmentThreadShell): InboxRow => ({
  key,
  thread,
  tab: "later",
  reason: null,
  activity: null,
  urgent: false,
  score: 0,
  unread: false,
  filed: false,
  queuePosition: null,
  summary: thread.latestReport?.line ?? "",
});

/** The cards of the map, in the order in which they were put there. */
export function buildMapSessions(input: MapSessionsInput): MapSession[] {
  const childrenByParent = groupBy(input.threads.values(), parentKeyOf);
  const sitesByOwner = new Map<string, MapSite[]>();
  for (const [environmentId, servers] of input.localServers) {
    const owned = groupBy(
      servers,
      (server) => server.agent?.threadId ?? server.terminal?.threadId ?? null,
    );
    for (const [threadId, list] of owned) {
      sitesByOwner.set(
        scopedThreadKey(scopeThreadRef(environmentId, threadId)),
        list.map((server) => siteOf(environmentId, server)),
      );
    }
  }

  const members = [...input.map.members].sort(
    (a, b) => Date.parse(a.addedAt) - Date.parse(b.addedAt) || byKey(a, b),
  );
  const sessions: MapSession[] = [];
  for (const { key } of members) {
    const thread = input.threads.get(key);
    if (!thread || isGone(thread) || !isListedThreadLineage(thread.lineage)) continue;
    const known = input.rows.get(key);
    const held = input.heldKeys.has(key);
    // The Inbox keeps a settled thread that asks or works again out of Done, so the map does too.
    const settled = known ? known.tab === "done" : thread.settledOverride === "settled";
    if (settled && !held) continue;

    const row = known ?? rowWithout(key, thread);
    const { mood, label }: Mood = held
      ? { mood: "idle", label: "Answer goes out" }
      : known
        ? moodOf(known)
        : { mood: "idle", label: "Not started" };
    const snooze = snoozeOf(thread, input.now, input.lastVisitedAt(key, thread));
    // A question or a new run says more than the wake before it.
    const woke = snooze.woke && mood === "done";
    const below = descendantsOf(key, childrenByParent);
    const runStart = runStartOf(thread);
    const runStartMs = Date.parse(runStart ?? "");
    const project = input.projectOf(thread);
    sessions.push({
      key,
      ref: scopeThreadRef(thread.environmentId, thread.id),
      projectKey: project?.key ?? `${thread.environmentId}:${thread.projectId}`,
      projectTitle: project?.title ?? "Unknown project",
      title: thread.title,
      mood,
      permission: !held && row.reason === "approval",
      label: woke ? "Woke" : label,
      ...snooze,
      woke,
      since:
        mood === "working" || mood === "waiting"
          ? runStart
          : mood === "ask"
            ? askedAt(row, below)
            : mood === "done" || mood === "failed"
              ? (thread.latestRun?.completedAt ?? null)
              : null,
      progress: thread.taskProgress ?? null,
      summary: row.summary,
      row,
      thread,
      subs: below
        .map((sub) => subOf(sub.key, sub.thread))
        .filter(
          (sub) =>
            !sub.over || Date.parse(runStartOf(sub.thread) ?? sub.thread.createdAt) >= runStartMs,
        ),
      sites: [key, ...below.map((sub) => sub.key)]
        .flatMap((owner) => sitesByOwner.get(owner) ?? [])
        .sort((a, b) => a.port - b.port || byKey(a, b)),
    });
  }
  return sessions;
}

/** A question that the user put off. The next question of the same session has another time. */
export type PutOff = Pick<MapSession, "key" | "since">;

function sortQuestions(sessions: ReadonlyArray<MapSession>, later: ReadonlyArray<PutOff>) {
  const waiting = sessions
    .filter((session) => session.mood === "ask")
    .sort(
      (a, b) =>
        (a.since === null ? Infinity : Date.parse(a.since)) -
          (b.since === null ? Infinity : Date.parse(b.since)) || byKey(a, b),
    );
  const isSame = (a: PutOff, b: PutOff) => a.key === b.key && a.since === b.since;
  return {
    fresh: waiting
      .filter((session) => !later.some((entry) => isSame(entry, session)))
      .map((session) => session.key),
    putOff: later
      .filter((entry) => waiting.some((session) => isSame(entry, session)))
      .map((entry) => entry.key),
  };
}

/** The waiting questions, the oldest first. The ones that the user put off are at the end. */
export function questionLine(
  sessions: ReadonlyArray<MapSession>,
  later: ReadonlyArray<PutOff>,
): string[] {
  const { fresh, putOff } = sortQuestions(sessions, later);
  return [...fresh, ...putOff];
}

/**
 * The question after `after` in the line, around its end. Without `after`, or if that one does not
 * wait any more, the first question that the user did not put off.
 */
export function nextQuestion(
  sessions: ReadonlyArray<MapSession>,
  later: ReadonlyArray<PutOff>,
  after?: string,
): string | null {
  const { fresh, putOff } = sortQuestions(sessions, later);
  const line = [...fresh, ...putOff];
  const at = after === undefined ? -1 : line.indexOf(after);
  if (at === -1) return fresh[0] ?? null;
  return line.length > 1 ? line[(at + 1) % line.length]! : null;
}

/** The sessions that "Add my N open sessions" puts on the map. */
export function openSessionKeys(
  view: Pick<InboxView, "needsYou" | "inProgress">,
  onMap: ReadonlySet<string>,
): string[] {
  return [...view.needsYou, ...view.inProgress]
    .map((row) => row.key)
    .filter((key) => !onMap.has(key));
}
