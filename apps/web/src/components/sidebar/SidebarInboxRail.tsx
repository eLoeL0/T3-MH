import type { InboxTab } from "@t3tools/client-runtime/state/inbox";
import { useNavigate, useSearch } from "@tanstack/react-router";

import { cn } from "../../lib/utils";
import { useInboxView } from "../inbox/useInboxView";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";

/** The Inbox tabs, shown in the sidebar while `/inbox` is open. */
export function SidebarInboxRail() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const activeTab = useSearch({ strict: false, select: (search) => search.tab ?? "needs-you" });
  const { needsYou, inProgress, later } = useInboxView();
  const urgent = needsYou.some((row) => row.urgent);
  const rows: ReadonlyArray<{ tab: InboxTab; label: string; count: number | null }> = [
    { tab: "needs-you", label: "Needs you", count: needsYou.length },
    { tab: "in-progress", label: "In progress", count: inProgress.length },
    { tab: "later", label: "Later", count: later.length },
    // The shell keeps only the newest settled threads, so a Done count would be wrong.
    { tab: "done", label: "Done", count: null },
  ];

  const openTab = (tab: InboxTab) => {
    if (isMobile) setOpenMobile(false);
    // A tab is a view of the same page, so it replaces the entry and the Inbox button's back leaves the Inbox.
    void navigate({
      to: "/inbox",
      search: { tab: tab === "needs-you" ? undefined : tab, thread: undefined },
      replace: true,
    });
  };

  return (
    <SidebarMenu>
      {rows.map(({ tab, label, count }) => (
        <SidebarMenuItem key={tab}>
          <SidebarMenuButton
            data-inbox-rail-tab={tab}
            isActive={activeTab === tab}
            onClick={() => openTab(tab)}
          >
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {count === null ? null : (
              <span
                className={cn(
                  "shrink-0 text-xs tabular-nums",
                  tab === "needs-you" && urgent
                    ? "text-warning-foreground"
                    : "text-sidebar-muted-foreground",
                )}
              >
                {count}
              </span>
            )}
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}
