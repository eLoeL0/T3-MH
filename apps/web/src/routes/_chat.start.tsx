import { createFileRoute } from "@tanstack/react-router";
import { SquarePenIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { Button } from "../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";

/** No thread open: the sidebar's empty space lands here, with the project picker on top. */
function StartRouteView() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>No thread open</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>Pick a project to start a new thread.</T>
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={() => openCommandPalette({ open: "new-thread-in" })}>
              <SquarePenIcon />
              <T>New thread</T>
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/start")({
  component: StartRouteView,
});
