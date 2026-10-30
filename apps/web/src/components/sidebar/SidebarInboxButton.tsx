import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { InboxIcon } from "lucide-react";

import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useInboxView } from "../inbox/useInboxView";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SidebarInboxButton() {
  const navigate = useNavigate();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const isActive = useLocation({ select: (location) => location.pathname === "/inbox" });
  const { needsYou } = useInboxView();
  const urgent = needsYou.some((row) => row.urgent);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "inbox.open");

  const handleClick = () => {
    if (isMobile) setOpenMobile(false);
    if (!isActive) {
      void navigate({ to: "/inbox" });
    } else if (router.history.canGoBack()) {
      router.history.back();
    } else {
      void navigate({ to: "/" });
    }
  };

  return (
    <SidebarMenu className="mb-1">
      <SidebarMenuItem>
        <Tooltip>
          <TooltipTrigger render={<SidebarMenuButton isActive={isActive} onClick={handleClick} />}>
            <InboxIcon />
            <span className="min-w-0 flex-1 truncate">Inbox</span>
            {needsYou.length > 0 ? (
              <span
                aria-label={`${needsYou.length} need you`}
                className={cn(
                  "shrink-0 text-xs tabular-nums",
                  urgent ? "text-warning-foreground" : "text-sidebar-muted-foreground",
                )}
              >
                {needsYou.length}
              </span>
            ) : null}
          </TooltipTrigger>
          <TooltipPopup side="right">
            {shortcutLabel ? `Open Inbox (${shortcutLabel})` : "Open Inbox"}
          </TooltipPopup>
        </Tooltip>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
