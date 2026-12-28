// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { InboxIcon, MessagesSquareIcon } from "lucide-react";

import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useInboxView } from "../inbox/useInboxView";
import { useSidebar } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

type SidebarView = "threads" | "inbox";

/** Switches the main area between the threads and the Inbox. The thread list stays in both. */
export function SidebarViewSwitch() {
  const navigate = useNavigate();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const view: SidebarView = useLocation({
    select: (location) => (location.pathname === "/inbox" ? "inbox" : "threads"),
  });
  const { needsYou } = useInboxView();
  const urgent = needsYou.some((row) => row.urgent);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "inbox.open");

  const show = (next: SidebarView) => {
    if (next === view) return;
    if (isMobile) setOpenMobile(false);
    if (next === "inbox") {
      void navigate({ to: "/inbox" });
    } else if (router.history.canGoBack()) {
      router.history.back();
    } else {
      void navigate({ to: "/" });
    }
  };

  return (
    <ToggleGroup
      aria-label="View"
      className="mb-1 w-full"
      value={[view]}
      onValueChange={(value) => {
        const next = value[0];
        if (next === "threads" || next === "inbox") show(next);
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
    </ToggleGroup>
  );
}
