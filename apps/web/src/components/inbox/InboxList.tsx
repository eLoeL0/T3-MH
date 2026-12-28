// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import { effectiveIgnored } from "@t3tools/client-runtime/state/thread-settled";
import { resolveSettledThreadTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { OrchestrationV2InboxPriority } from "@t3tools/contracts/orchestrationV2";
import { INBOX_PRIORITY_LABELS, splitReportStatus } from "@t3tools/shared/inbox";
import { useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useProject } from "../../state/entities";
import { RelativeTime } from "../RelativeTime";
import { snoozeWakeLabel } from "../Sidebar.snooze";
import { inboxRowFailed, ReportStatusBadge } from "./InboxCard";

// Medium is the default, so the row names only the priorities that stand out.
const PRIORITY_WORD_CLASS: Partial<Record<OrchestrationV2InboxPriority, string>> = {
  urgent: "text-destructive-foreground",
  high: "text-warning-foreground",
  low: "text-muted-foreground",
};

export function InboxList(props: {
  readonly rows: ReadonlyArray<InboxRow>;
  readonly selectedKey: string | null;
  readonly showUrgentHeading: boolean;
  readonly onOpen: (key: string) => void;
}) {
  const urgentCount = props.showUrgentHeading
    ? props.rows.filter((row) => row.urgent && row.tab === "needs-you").length
    : 0;
  return (
    <div role="list" aria-label="Inbox threads" className="flex flex-col px-2 py-2 sm:px-4">
      {props.rows.map((row, index) => (
        <div key={row.key} role="listitem" className="flex flex-col">
          {urgentCount > 0 && index === 0 ? <InboxListHeading>Urgent</InboxListHeading> : null}
          {urgentCount > 0 && index === urgentCount ? (
            <InboxListHeading>Everything else</InboxListHeading>
          ) : null}
          <InboxListRow
            row={row}
            selected={row.key === props.selectedKey}
            onOpen={() => props.onOpen(row.key)}
          />
        </div>
      ))}
    </div>
  );
}

function InboxListHeading(props: { readonly children: string }) {
  return (
    <h3 className="px-3 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">{props.children}</h3>
  );
}

function InboxListRow(props: {
  readonly row: InboxRow;
  readonly selected: boolean;
  readonly onOpen: () => void;
}) {
  const { row, selected } = props;
  const thread = row.thread;
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const priority = thread.inbox?.priority ?? null;
  const priorityClass = priority === null ? undefined : PRIORITY_WORD_CLASS[priority];
  const headline = thread.latestReport?.headline ?? null;
  // The chip goes with the report line only, never with a fixed summary or a stale report.
  const report = headline !== null && row.summary === headline ? splitReportStatus(headline) : null;
  const status = inboxRowFailed(row) ? "blocked" : (report?.status ?? null);
  const summary = report?.status ? report.text : row.summary;
  return (
    <button
      type="button"
      data-inbox-row
      aria-current={selected ? "true" : undefined}
      ref={selected ? (node) => node?.scrollIntoView({ block: "nearest" }) : undefined}
      onClick={props.onOpen}
      className={cn(
        "relative flex w-full min-w-0 items-start gap-4 rounded-md px-3 py-2.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
        selected && "bg-accent",
      )}
    >
      {row.unread ? (
        <span aria-hidden className="absolute top-4 left-1 size-1 rounded-xs bg-primary" />
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "truncate text-sm",
            row.unread ? "font-semibold text-foreground" : "text-foreground/90",
          )}
        >
          {thread.title}
        </span>
        <span className="flex min-h-[1lh] min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
          {status ? <ReportStatusBadge status={status} /> : null}
          <span className="min-w-0 truncate">{summary}</span>
        </span>
      </span>
      <span className="flex shrink-0 items-baseline gap-3 pt-0.5 text-xs text-muted-foreground tabular-nums">
        {project ? (
          <span className="max-w-40 truncate font-mono text-3xs tracking-wider text-muted-foreground/72 uppercase">
            {project.title}
          </span>
        ) : null}
        <InboxRowTime row={row} />
        {priority !== null && priorityClass !== undefined ? (
          <span className={cn("font-medium", priorityClass)}>
            {INBOX_PRIORITY_LABELS[priority]}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function InboxRowTime(props: { readonly row: InboxRow }) {
  const { row } = props;
  const thread = row.thread;
  if (row.tab === "later" && effectiveIgnored(thread)) return "Until next reply";
  if (row.tab === "later" && thread.snoozedUntil !== null) {
    return <InboxWakeTime snoozedUntil={thread.snoozedUntil} />;
  }
  if (row.tab === "in-progress") {
    if (row.activity === "queued") return "queued";
    const startedAt = thread.latestRun?.startedAt ?? null;
    return startedAt === null ? (
      row.activity
    ) : (
      <InboxRunTime state={row.activity} since={startedAt} />
    );
  }
  const timestamp =
    row.tab === "done"
      ? (resolveSettledThreadTimestamp(thread) ?? thread.updatedAt)
      : (thread.latestRun?.completedAt ?? thread.updatedAt);
  return <RelativeTime timestamp={timestamp} />;
}

function InboxRunTime(props: { readonly state: InboxRow["activity"]; readonly since: string }) {
  const messages = useMessages();
  const nowMinute = useNowMinute();
  return `${props.state} · ${formatCompactRelativeTime(props.since, messages, Date.parse(`${nowMinute}:00.000Z`))}`;
}

function InboxWakeTime(props: { readonly snoozedUntil: string }) {
  const nowMinute = useNowMinute();
  const label = snoozeWakeLabel(props.snoozedUntil, { now: `${nowMinute}:00.000Z` });
  return label === "now" ? label : `in ${label}`;
}
