import { createFileRoute } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { StartProjectPicker } from "../components/StartProjectPicker";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";

/** No thread open: the sidebar's empty space lands here, with the project picker inline. */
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
        </EmptyHeader>
        <StartProjectPicker />
      </Empty>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/start")({
  component: StartRouteView,
});
