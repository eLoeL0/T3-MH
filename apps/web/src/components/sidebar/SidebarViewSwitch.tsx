// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { InboxIcon, MessagesSquareIcon } from "lucide-react";

import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useCoordinatorMapControl } from "../coordinator/useCoordinatorMap";
import { useInboxView } from "../inbox/useInboxView";
import { useSidebar } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CoordinatorToggle } from "./CoordinatorToggle";
import { useNavigateToThreads } from "./mainAppLocation";

type SidebarView = "threads" | "inbox" | "coordinator";

/** Switches the main area between threads, Inbox and Coordinator. The thread list stays in all. */
export function SidebarViewSwitch() {
  const navigate = useNavigate();
  const navigateToThreads = useNavigateToThreads();
  const { supported: hasCoordinator } = useCoordinatorMapControl();
  const { isMobile, setOpenMobile } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const view: SidebarView = useLocation({
    select: ({ pathname }) =>
      pathname === "/inbox" ? "inbox" : pathname === "/coordinator" ? "coordinator" : "threads",
  });
  const { needsYou } = useInboxView();
  const urgent = needsYou.some((row) => row.urgent);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "inbox.open");

  const show = (next: SidebarView) => {
    if (next === view) return;
    if (isMobile) setOpenMobile(false);
    if (next === "threads") void navigateToThreads();
    else void navigate({ to: next === "inbox" ? "/inbox" : "/coordinator" });
  };

  return (
    <ToggleGroup
      aria-label="View"
      className="mb-1 w-full flex-wrap"
      value={[view]}
      onValueChange={(value) => {
        const next = value[0];
        if (next === "threads" || next === "inbox" || next === "coordinator") show(next);
      }}
    >
      <Toggle value="threads" aria-label="Threads" className="flex-1">
        <MessagesSquareIcon />
        Threads
      </Toggle>
      <Tooltip>
        <TooltipTrigger render={<Toggle value="inbox" aria-label="Inbox" className="flex-1" />}>
          <InboxIcon />
          Inbox
          {needsYou.length > 0 ? (
            <span
              aria-label={`${needsYou.length} need you`}
              className={cn(
                "tabular-nums",
                urgent ? "text-warning-foreground" : "text-sidebar-muted-foreground",
              )}
            >
              {needsYou.length}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="bottom">
          {shortcutLabel ? `Open Inbox (${shortcutLabel})` : "Open Inbox"}
        </TooltipPopup>
      </Tooltip>
      {hasCoordinator ? <CoordinatorToggle /> : null}
    </ToggleGroup>
  );
}
