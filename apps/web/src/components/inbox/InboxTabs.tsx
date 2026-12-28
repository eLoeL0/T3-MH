// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import type { InboxTab } from "@t3tools/client-runtime/state/inbox";
import { useNavigate } from "@tanstack/react-router";

import { cn } from "../../lib/utils";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useInboxView } from "./useInboxView";

const INBOX_TABS: ReadonlyArray<InboxTab> = ["needs-you", "in-progress", "later", "done"];

/** The Inbox tabs, in the page header so the sidebar keeps the thread list. */
export function InboxTabs(props: { readonly activeTab: InboxTab }) {
  const navigate = useNavigate();
  const { needsYou, inProgress, later } = useInboxView();
  const urgent = needsYou.some((row) => row.urgent);
  const rows: ReadonlyArray<{ tab: InboxTab; label: string; count: number | null }> = [
    { tab: "needs-you", label: "Needs you", count: needsYou.length },
    { tab: "in-progress", label: "In progress", count: inProgress.length },
    { tab: "later", label: "Later", count: later.length },
    // The shell keeps only the newest settled threads, so a Done count would be wrong.
    { tab: "done", label: "Done", count: null },
  ];

  const openTab = (tab: InboxTab) =>
    // A tab is a view of the same page, so it replaces the entry and the view switch's back leaves the Inbox.
    void navigate({
      to: "/inbox",
      search: { tab: tab === "needs-you" ? undefined : tab, thread: undefined },
      replace: true,
    });

  return (
    <ToggleGroup
      aria-label="Inbox tabs"
      className="min-w-0 overflow-x-auto"
      value={[props.activeTab]}
      onValueChange={(value) => {
        const tab = INBOX_TABS.find((candidate) => candidate === value[0]);
        if (tab) openTab(tab);
      }}
    >
      {rows.map(({ tab, label, count }) => (
        <Toggle key={tab} value={tab} data-inbox-tab={tab}>
          {label}
          {count === null || count === 0 ? null : (
            <span
              className={cn(
                "tabular-nums",
                tab === "needs-you" && urgent ? "text-warning-foreground" : "text-muted-foreground",
              )}
            >
              {count}
            </span>
          )}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
