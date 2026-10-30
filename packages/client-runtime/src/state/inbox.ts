import {
  compareInboxList,
  compareInboxQueue,
  inboxPriorityWeight,
  inboxScore,
  type InboxRanked,
} from "@t3tools/shared/inbox";
import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { resolveSettledThreadTimestamp, toSortableTimestamp } from "./threadSort.ts";

export type InboxTab = "needs-you" | "in-progress" | "later" | "done";
export type InboxAttention =
  | "approval"
  | "input"
  | "guest"
  | "failed"
  | "limited"
  | "plan"
  | "completed";
export type InboxActivity = "working" | "connecting" | "waiting";
/** The web adapts T3's own status pill to this. */
export type InboxThreadStatus = InboxAttention | InboxActivity | null;
export type InboxReason =
  | "approval"
  | "input"
  | "guest"
  | "start-failed"
  | "failed"
  | "limited"
  | "plan"
  | "completed"
  | "finished";

export interface InboxRow {
  /** `${environmentId}:${threadId}` */
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly tab: InboxTab;
  /** Set on needs-you rows. */
  readonly reason: InboxReason | null;
  /** Set on in-progress rows. */
  readonly activity: InboxActivity | "queued" | null;
  readonly urgent: boolean;
  readonly score: number;
  readonly unread: boolean;
  /** `inbox.filedAt != null` */
  readonly filed: boolean;
  /** 1-based inside its environment's waiting line. */
  readonly queuePosition: number | null;
}

export interface InboxView {
  /** Urgent rows first. */
  readonly needsYou: ReadonlyArray<InboxRow>;
  /** Working rows, then queued rows in queue order. */
  readonly inProgress: ReadonlyArray<InboxRow>;
  /** Soonest wake first. */
  readonly later: ReadonlyArray<InboxRow>;
  /** Newest settled first. */
  readonly done: ReadonlyArray<InboxRow>;
}

export interface AgentReportOption {
  readonly number: number;
  readonly text: string;
  readonly recommended: boolean;
}

export interface AgentReport {
  readonly headline: string | null;
  readonly body: string;
  readonly options: ReadonlyArray<AgentReportOption>;
}

type Placement = Pick<InboxRow, "tab" | "reason" | "activity">;

function placeThread(
  thread: EnvironmentThreadShell,
  status: InboxThreadStatus,
  nowIso: string,
): Placement | null {
  const held = thread.inbox?.held === true;
  if (
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.lineage.relationshipToParent === "subagent" ||
    (thread.latestRun === null && !held)
  ) {
    return null;
  }
  if (status === "approval" || status === "input" || status === "guest") {
    return { tab: "needs-you", reason: status, activity: null };
  }
  const snoozed = effectiveSnoozed(thread, { now: nowIso });
  const settled = thread.settledOverride === "settled";
  if (held) {
    if (thread.inbox?.holdError != null) {
      return { tab: "needs-you", reason: "start-failed", activity: null };
    }
    if (snoozed) return { tab: "later", reason: null, activity: null };
    if (settled) return { tab: "done", reason: null, activity: null };
    return { tab: "in-progress", reason: null, activity: "queued" };
  }
  if (status === "working" || status === "connecting" || status === "waiting") {
    return { tab: "in-progress", reason: null, activity: status };
  }
  if (snoozed) return { tab: "later", reason: null, activity: null };
  if (settled) return { tab: "done", reason: null, activity: null };
  if (status !== null) return { tab: "needs-you", reason: status, activity: null };
  // Like T3's own sidebar inbox, a thread stays until it is settled, not until it is seen.
  return {
    tab: "needs-you",
    reason: thread.latestRun?.status === "failed" ? "failed" : "finished",
    activity: null,
  };
}

function isUnread(thread: EnvironmentThreadShell): boolean {
  const completedAt = toSortableTimestamp(thread.latestRun?.completedAt ?? undefined);
  if (completedAt === null) return false;
  const visitedAt = toSortableTimestamp(thread.lastVisitedAt ?? undefined);
  return visitedAt === null || completedAt > visitedAt;
}

interface Ranked {
  readonly row: InboxRow;
  /** Ranks against rows of the same environment. */
  readonly local: InboxRanked;
  /** Ranks against other environments: project order is local to each one. */
  readonly global: InboxRanked;
}

function rank(row: InboxRow, at: number): Ranked {
  const priorityOnly = inboxPriorityWeight(row.thread.inbox?.priority);
  return {
    row,
    local: { score: row.score, urgent: row.urgent, at },
    global: { score: priorityOnly, urgent: row.urgent, at },
  };
}

type RankedCompare = (a: Ranked, b: Ranked) => number;

/**
 * Sorts each environment's rows by its own project order, then merges the environments by
 * priority and time only, so one environment's ranked project never outranks another's rows.
 */
function orderAcrossEnvironments(
  ranked: ReadonlyArray<Ranked>,
  compare: (a: InboxRanked, b: InboxRanked) => number,
  first: RankedCompare = () => 0,
): ReadonlyArray<InboxRow> {
  const byKey: RankedCompare = (a, b) => a.row.key.localeCompare(b.row.key);
  const lines = new Map<string, Ranked[]>();
  for (const item of ranked) {
    const line = lines.get(item.row.thread.environmentId) ?? [];
    line.push(item);
    lines.set(item.row.thread.environmentId, line);
  }
  const sorted = [...lines.values()].map((line) =>
    line.sort((a, b) => first(a, b) || compare(a.local, b.local) || byKey(a, b)),
  );
  const heads = sorted.map(() => 0);
  const merged: InboxRow[] = [];
  for (;;) {
    let best: Ranked | undefined;
    let bestLine = -1;
    for (const [index, line] of sorted.entries()) {
      const head = line[heads[index]!];
      if (
        head !== undefined &&
        (best === undefined ||
          (first(head, best) || compare(head.global, best.global) || byKey(head, best)) < 0)
      ) {
        best = head;
        bestLine = index;
      }
    }
    if (best === undefined) return merged;
    merged.push(best.row);
    heads[bestLine]! += 1;
  }
}

function epoch(value: string | null | undefined): number {
  return toSortableTimestamp(value ?? undefined) ?? 0;
}

export function buildInboxView(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly statusOf: (thread: EnvironmentThreadShell) => InboxThreadStatus;
  readonly projectOrderByEnvironment: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly now: number;
}): InboxView {
  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(input.now));
  const needsYou: Ranked[] = [];
  const working: Ranked[] = [];
  const queued: Ranked[] = [];
  const later: InboxRow[] = [];
  const done: InboxRow[] = [];
  for (const thread of input.threads) {
    const placement = placeThread(thread, input.statusOf(thread), nowIso);
    if (placement === null) continue;
    const priority = thread.inbox?.priority ?? null;
    const row: InboxRow = {
      key: `${thread.environmentId}:${thread.id}`,
      thread,
      ...placement,
      urgent: priority === "urgent",
      score: inboxScore(
        { projectId: thread.projectId, priority },
        input.projectOrderByEnvironment.get(thread.environmentId) ?? [],
      ),
      unread: isUnread(thread),
      filed: thread.inbox?.filedAt != null,
      queuePosition: null,
    };
    const activityAt = epoch(thread.latestRun?.completedAt ?? thread.updatedAt);
    if (row.tab === "needs-you") needsYou.push(rank(row, activityAt));
    else if (row.tab === "later") later.push(row);
    else if (row.tab === "done") done.push(row);
    else if (row.activity === "queued") queued.push(rank(row, epoch(thread.inbox?.filedAt)));
    else working.push(rank(row, activityAt));
  }

  // The server starts a "Start now" task before any other waiting task.
  const startNowFirst: RankedCompare = (a, b) =>
    Number(b.row.thread.inbox?.startNow === true) - Number(a.row.thread.inbox?.startNow === true);
  const positions = new Map<string, number>();
  const queue = orderAcrossEnvironments(queued, compareInboxQueue, startNowFirst).map((row) => {
    const position = (positions.get(row.thread.environmentId) ?? 0) + 1;
    positions.set(row.thread.environmentId, position);
    return { ...row, queuePosition: position };
  });

  const wakeAt = (row: InboxRow) => epoch(row.thread.snoozedUntil);
  const settledAt = (row: InboxRow) => epoch(resolveSettledThreadTimestamp(row.thread));
  return {
    needsYou: orderAcrossEnvironments(needsYou, compareInboxList),
    inProgress: [...orderAcrossEnvironments(working, compareInboxList), ...queue],
    later: later.sort((a, b) => wakeAt(a) - wakeAt(b) || a.key.localeCompare(b.key)),
    done: done.sort((a, b) => settledAt(b) - settledAt(a) || a.key.localeCompare(b.key)),
  };
}

const MAX_REPORT_OPTIONS = 9;
const OPTIONS_HEADING = /^#{2,3}\s+options\s*:?\s*$/i;
const ANY_HEADING = /^#{1,6}\s/;
const NUMBERED_LINE = /^\s*\d+[.)]\s+(.*)$/;
const RECOMMENDED = /\(recommended\)/i;

function boldHeadline(line: string): string | null {
  const match = /^\*\*(.+)\*\*([.!?:;,…]*)$/.exec(line.trim());
  if (match === null || match[1]!.includes("**")) return null;
  const text = `${match[1]!.trim()}${match[2]}`;
  return text.length === 0 ? null : text;
}

export function parseAgentReport(markdown: string): AgentReport {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const firstIndex = lines.findIndex((line) => line.trim().length > 0);
  const headline = firstIndex === -1 ? null : boldHeadline(lines[firstIndex]!);

  let optionsStart = -1;
  for (const [index, line] of lines.entries()) {
    if (OPTIONS_HEADING.test(line.trim())) optionsStart = index;
  }
  let optionsEnd = lines.length;
  const options: AgentReportOption[] = [];
  if (optionsStart !== -1) {
    for (let index = optionsStart + 1; index < lines.length; index++) {
      const line = lines[index]!;
      if (ANY_HEADING.test(line.trim())) {
        optionsEnd = index;
        break;
      }
      const match = NUMBERED_LINE.exec(line);
      if (match === null || options.length >= MAX_REPORT_OPTIONS) continue;
      const recommended = RECOMMENDED.test(match[1]!);
      const text = match[1]!
        .replaceAll(/\(recommended\)/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (text.length > 0) options.push({ number: options.length + 1, text, recommended });
    }
  }

  const bodyLines = lines.filter(
    (_line, index) =>
      !(headline !== null && index === firstIndex) &&
      !(optionsStart !== -1 && index >= optionsStart && index < optionsEnd),
  );
  return { headline, body: bodyLines.join("\n").trim(), options };
}

const LIST_ITEM = /^(?:[-*•]|\d+[.)])\s+(.*)$/;

/** The items of a pasted list, or null unless every non-empty line is one of 2+ list items. */
export function splitInboxTaskList(text: string): ReadonlyArray<string> | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) return null;
  const items: string[] = [];
  for (const line of lines) {
    const item = LIST_ITEM.exec(line)?.[1]?.trim();
    if (!item) return null;
    items.push(item);
  }
  return items;
}

const TITLE_MAX_CHARS = 80;

/** First non-empty line, list mark and emphasis stripped, cut at a word to 80 characters. */
export function inboxTaskTitle(text: string): string {
  const first = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  const title = first
    .trim()
    .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
    .replace(/(\*\*|~~|\*|`)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/(?<!\w)(__|_)(\S(?:.*?\S)?)\1(?!\w)/g, "$2")
    .trim();
  if (title.length <= TITLE_MAX_CHARS) return title;
  const cut = title.slice(0, TITLE_MAX_CHARS - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function inboxOptionReply(option: AgentReportOption): string {
  return `Option ${option.number}: ${option.text}`;
}
