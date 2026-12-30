// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useNavigate, useSearch } from "@tanstack/react-router";
import { LayoutGridIcon } from "lucide-react";
import { useEffect } from "react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import "./coordinator.css";
import { CoordinatorMap } from "./CoordinatorMap";
import { useCoordinatorUi } from "./coordinatorUi";
import type { MapMemory } from "./mapController";
import { useMapSessions } from "./useMapSessions";

/** The map opens where the user left it. */
const memory: MapMemory = { camera: null, touched: false, wide: {}, hinted: false };

export function CoordinatorPage() {
  const { state, map, change, sessions, threads, machines, openKeys } = useMapSessions();
  const navigate = useNavigate();
  const wanted = useSearch({ from: "/_chat/coordinator", select: (search) => search.thread });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a link opens its card once, then the address is clean again
  useEffect(() => {
    if (wanted === undefined) return;
    useCoordinatorUi.setState({ open: wanted, about: false });
    void navigate({ to: "/coordinator", search: {}, replace: true });
  }, [wanted, navigate]);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div
        {...workspaceAreaProps("coordinator", 1, "Coordinator")}
        data-coordinator
        className="relative min-h-0 min-w-0 flex-1 bg-background"
      >
        <WorkspacePageHeader
          electron={isElectron}
          className="pointer-events-none absolute inset-x-0 top-0 isolate z-7"
        >
          <span aria-hidden data-fade-top className="absolute inset-0 -z-1" />
          <h1 className="text-sm font-medium">Coordinator</h1>
          {state === "ready" && Object.keys(map.places).length > 0 ? (
            <div className="pointer-events-auto ml-auto">
              <Button size="sm" variant="outline" onClick={() => change({ type: "tidy" })}>
                <LayoutGridIcon />
                Tidy up
              </Button>
            </div>
          ) : null}
        </WorkspacePageHeader>
        {state === "ready" ? (
          <CoordinatorMap
            sessions={sessions}
            members={map.members}
            places={map.places}
            threads={threads}
            machines={machines}
            openKeys={openKeys}
            memory={memory}
            change={change}
          />
        ) : state === "too-old" ? (
          <p className="absolute inset-x-0 top-48 mx-auto max-w-72 text-center text-sm text-muted-foreground">
            Update T3 Code on this computer to use the map.
          </p>
        ) : null}
      </div>
    </SidebarInset>
  );
}
