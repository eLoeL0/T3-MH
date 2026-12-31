// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useNavigate, useSearch } from "@tanstack/react-router";
import { LayoutGridIcon } from "lucide-react";
import { useEffect } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Changes } from "./changes/Changes";
import { countWaiting } from "./changes/changesModel";
import { useAgentChanges } from "./changes/useAgentChanges";
import "./coordinator.css";
import { CoordinatorDock } from "./CoordinatorDock";
import { CoordinatorMap } from "./CoordinatorMap";
import { useCoordinatorUi } from "./coordinatorUi";
import { Decided, useUnseenDecisions } from "./Decided";
import type { MapMemory } from "./mapController";
import { useCoordinatorNotes } from "./useCoordinatorNotes";
import { useCoordinatorQuestionCount } from "./useCoordinatorQuestionCount";
import { useMapSessions } from "./useMapSessions";

/** The map opens where the user left it. */
const memory: MapMemory = { camera: null, touched: false, wide: {}, hinted: false };

const Count = ({ value, className }: { readonly value: number; readonly className?: string }) =>
  value > 0 ? <span className={cn("tabular-nums", className)}>{value}</span> : null;

function PaneSwitch(props: {
  readonly pane: "map" | "changes" | "decided";
  readonly keepsChanges: boolean;
  readonly keepsNotes: boolean;
}) {
  const questions = useCoordinatorQuestionCount();
  const { list } = useAgentChanges();
  const unseen = useUnseenDecisions();
  return (
    // The lines of the map run under it.
    <div className="pointer-events-auto rounded-lg bg-background">
      <ToggleGroup
        aria-label="Coordinator view"
        value={[props.pane]}
        onValueChange={(value) => {
          const next = value[0];
          if (next === "map" || next === "changes" || next === "decided") {
            useCoordinatorUi.setState({ pane: next });
          }
        }}
      >
        <Toggle value="map">
          Map
          <Count value={questions} className="text-warning-foreground" />
        </Toggle>
        {props.keepsChanges ? (
          <Toggle value="changes">
            Changes
            <Count value={countWaiting(list?.changes ?? [])} />
          </Toggle>
        ) : null}
        {props.keepsNotes ? (
          <Toggle value="decided">
            Decided
            <Count value={unseen} />
          </Toggle>
        ) : null}
      </ToggleGroup>
    </div>
  );
}

export function CoordinatorPage() {
  const { state, map, change, sessions, threads, machines, openKeys } = useMapSessions();
  const keepsChanges = useAgentChanges().environmentId !== null;
  const wantedPane = useCoordinatorUi((ui) => ui.pane);
  const keepsNotes = useCoordinatorNotes().open !== null;
  const hasPane = { map: true, changes: keepsChanges, decided: keepsNotes };
  const pane = hasPane[wantedPane] ? wantedPane : "map";
  const hasPanes = keepsChanges || keepsNotes;
  const navigate = useNavigate();
  const wanted = useSearch({ from: "/_chat/coordinator", select: (search) => search.thread });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a link opens its card once, then the address is clean again
  useEffect(() => {
    if (wanted === undefined) return;
    useCoordinatorUi.setState({ pane: "map", open: wanted, about: false });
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
          <h1 className={hasPanes ? "sr-only" : "text-sm font-medium"}>Coordinator</h1>
          {hasPanes ? (
            <PaneSwitch pane={pane} keepsChanges={keepsChanges} keepsNotes={keepsNotes} />
          ) : null}
          {pane === "map" && state === "ready" && Object.keys(map.places).length > 0 ? (
            <div className="pointer-events-auto ml-auto">
              <Button size="sm" variant="outline" onClick={() => change({ type: "tidy" })}>
                <LayoutGridIcon />
                <span className="max-sm:sr-only">Tidy up</span>
              </Button>
            </div>
          ) : null}
        </WorkspacePageHeader>
        {pane !== "map" ? (
          <>
            {pane === "changes" ? <Changes /> : <Decided />}
            <CoordinatorDock sessions={sessions} />
          </>
        ) : state === "ready" ? (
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
