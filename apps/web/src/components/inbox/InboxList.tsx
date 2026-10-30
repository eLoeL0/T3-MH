import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import { resolveSettledThreadTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { INBOX_PRIORITY_LABELS } from "@t3tools/shared/inbox";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useProject } from "../../state/entities";
import { RelativeTime } from "../RelativeTime";
import { snoozeWakeLabel } from "../Sidebar.snooze";
import { ThreadRowLeadingStatus } from "../ThreadStatusIndicators";
import { Badge } from "../ui/badge";
import { PRIORITY_BADGE_VARIANT } from "./InboxCard";

export function InboxList(props: {
  readonly rows: ReadonlyArray<InboxRow>;
  readonly selectedKey: string | null;
  readonly showUrgentHeading: boolean;
  readonly onSelect: (key: string) => void;
}) {
  const urgentCount = props.showUrgentHeading
    ? props.rows.filter((row) => row.urgent && row.tab === "needs-you").length
    : 0;
  return (
    <div role="list" aria-label="Inbox threads" className="flex flex-col gap-px p-2">
      {props.rows.map((row, index) => (
        <div key={row.key} role="listitem" className="flex flex-col">
          {urgentCount > 0 && index === 0 ? <InboxListHeading>Urgent</InboxListHeading> : null}
          {urgentCount > 0 && index === urgentCount ? (
            <div aria-hidden className="mx-2 my-2 border-t" />
          ) : null}
          <InboxListRow
            row={row}
            selected={row.key === props.selectedKey}
            onSelect={() => props.onSelect(row.key)}
          />
        </div>
      ))}
    </div>
  );
}

function InboxListHeading(props: { readonly children: string }) {
  return (
    <h3 className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">{props.children}</h3>
  );
}

function InboxListRow(props: {
  readonly row: InboxRow;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const { row, selected } = props;
  const thread = row.thread;
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const priority = thread.inbox?.priority ?? null;
  return (
    <button
      type="button"
      data-inbox-row
      aria-current={selected ? "true" : undefined}
      ref={selected ? (node) => node?.scrollIntoView({ block: "nearest" }) : undefined}
      onClick={props.onSelect}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
        selected && "bg-accent",
      )}
    >
      <ThreadRowLeadingStatus thread={thread} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "truncate",
            row.unread ? "font-semibold text-foreground" : "text-foreground/90",
          )}
        >
          {thread.title}
        </span>
        {project ? (
          <span className="truncate text-xs text-muted-foreground">{project.title}</span>
        ) : null}
      </span>
      {priority ? (
        <Badge size="sm" variant={PRIORITY_BADGE_VARIANT[priority]}>
          {INBOX_PRIORITY_LABELS[priority]}
        </Badge>
      ) : null}
      {row.queuePosition !== null ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          #{row.queuePosition}
        </span>
      ) : null}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        <InboxRowTime row={row} />
      </span>
    </button>
  );
}

function InboxRowTime(props: { readonly row: InboxRow }) {
  const { row } = props;
  const thread = row.thread;
  if (row.tab === "later" && thread.snoozedUntil !== null) {
    return <InboxWakeTime snoozedUntil={thread.snoozedUntil} />;
  }
  const timestamp =
    row.tab === "done"
      ? (resolveSettledThreadTimestamp(thread) ?? thread.updatedAt)
      : row.activity === "queued"
        ? (thread.inbox?.filedAt ?? thread.createdAt)
        : (thread.latestRun?.completedAt ?? thread.updatedAt);
  return <RelativeTime timestamp={timestamp} />;
}

function InboxWakeTime(props: { readonly snoozedUntil: string }) {
  const nowMinute = useNowMinute();
  const label = snoozeWakeLabel(props.snoozedUntil, { now: `${nowMinute}:00.000Z` });
  return label === "now" ? label : `in ${label}`;
}
