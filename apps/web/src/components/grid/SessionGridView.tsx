import {
  DndContext,
  DragOverlay,
  pointerWithin,
  useDndContext,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import {
  computeGridLayout,
  isCustomGridPreset,
  isPaneMoveAllowed,
  presetGridThreads,
} from "../../sessionGrid.logic";
import { selectActiveGridPreset, useSessionGridStore } from "../../sessionGridStore";
import { useGridPresetChips, useSidebarOrderStore } from "../../sidebarOrderStore";
import { useQuietThreadShell } from "../../state/entities";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { SidebarPointerSensor } from "../Sidebar.pointer";
import { SessionGridButton } from "./GridSizePicker";
import { SessionGridPane } from "./SessionGridPane";

const MIN_PANE_WIDTH_PX = 320;
const MIN_PANE_HEIGHT_PX = 320;
const PANE_GAP_PX = 8;
// useSensor memoizes on options identity, so these stay outside the component.
const PANE_SENSOR_OPTIONS = { distance: 6, onAttach: () => {}, onFinish: () => {} };

const paneCollisionDetection: CollisionDetection = (args) => {
  const { locations } = useSidebarOrderStore.getState();
  const from = locations.get(String(args.active.id));
  return pointerWithin({
    ...args,
    droppableContainers: args.droppableContainers.filter(({ id }) => {
      const to = locations.get(String(id));
      return id !== args.active.id && !!from && !!to && isPaneMoveAllowed(from, to);
    }),
  });
};

function handlePaneDragEnd({ active, over }: DragEndEvent) {
  if (over) useSidebarOrderStore.getState().movePane?.(String(active.id), String(over.id));
}

function PaneDragPreview() {
  const { active } = useDndContext();
  const threadRef = active ? parseScopedThreadKey(String(active.id)) : null;
  const shell = useQuietThreadShell(threadRef);
  if (active === null) return null;
  return (
    <div className="flex h-8 cursor-grabbing items-center truncate rounded-lg border bg-popover px-2 font-medium text-popover-foreground text-xs shadow-lg">
      {shell?.title}
    </div>
  );
}

function gridPlacements(spans: readonly number[], tracks: number) {
  let row = 1;
  let column = 1;
  return spans.map((span) => {
    if (column + span > tracks + 1) {
      row += 1;
      column = 1;
    }
    const placement = { gridRow: `${row}`, gridColumn: `${column} / span ${span}` };
    column += span;
    return placement;
  });
}

export function SessionGridView({
  focusedKey,
  background,
}: {
  focusedKey: string;
  background: boolean;
}) {
  const gt = useGT();
  const preset = useSessionGridStore(selectActiveGridPreset);
  const presetName = useGridPresetChips().find((chip) => chip.isActive)?.name;
  const { canDrag, ...order } = useSidebarOrderStore(
    useShallow(({ orderKeys, existingKeys, locations, projectKeys, canDrag }) => ({
      orderKeys,
      existingKeys,
      locations,
      projectKeys,
      canDrag,
    })),
  );
  const paneDragSensors = useSensors(useSensor(SidebarPointerSensor, PANE_SENSOR_OPTIONS));
  const ordered = preset === null ? [] : presetGridThreads(preset, order);
  const layout = computeGridLayout(ordered.length, preset?.rows ?? 0, preset?.cols ?? 0);
  const removablePresetId = preset !== null && isCustomGridPreset(preset) ? preset.id : null;
  const shown = ordered.slice(0, layout.shown);
  const placements = gridPlacements(layout.spans, layout.tracks);
  const narrowestSpan = Math.min(...layout.spans);
  const [controlsSlot, setControlsSlot] = useState<HTMLDivElement | null>(null);

  const tabPressedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window key listeners tell a user's Tab from focus that code moves into a pane
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      tabPressedRef.current = event.key === "Tab";
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Tab") tabPressedRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);

  // Stable DOM order: moving a keyed pane in the DOM drops focus and reloads its iframes.
  const stableKeys = shown.toSorted();

  return (
    <div className="flex size-full min-h-0 min-w-0 flex-col bg-background" data-session-grid>
      <div
        className={cn(
          "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-2",
          isElectron
            ? "drag-region px-3 wco:pr-(--workspace-native-controls-inset) sm:px-5"
            : "pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
        data-session-grid-topbar
      >
        {presetName === undefined ? null : (
          <span className="truncate font-medium text-xs">{presetName}</span>
        )}
        {layout.overflow > 0 ? (
          <span className="truncate text-muted-foreground text-xs">
            {gt`+${{ count: layout.overflow }} outside the grid`}
          </span>
        ) : null}
        <div className="ml-auto flex h-full shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          <div ref={setControlsSlot} className="flex h-full items-center" />
          <SessionGridButton />
        </div>
      </div>
      <DndContext
        sensors={paneDragSensors}
        collisionDetection={paneCollisionDetection}
        onDragEnd={handlePaneDragEnd}
      >
        <div
          className="grid min-h-0 flex-1 gap-2 overflow-auto p-2"
          data-session-grid-panes
          style={{
            gridTemplateColumns: `repeat(${layout.tracks}, minmax(${Math.ceil((MIN_PANE_WIDTH_PX - (narrowestSpan - 1) * PANE_GAP_PX) / narrowestSpan)}px, 1fr))`,
            gridTemplateRows: `repeat(${layout.rows}, minmax(${MIN_PANE_HEIGHT_PX}px, 1fr))`,
          }}
        >
          {stableKeys.map((threadKey) => {
            const placement = placements[shown.indexOf(threadKey)];
            return placement ? (
              <SessionGridPane
                key={threadKey}
                threadKey={threadKey}
                focused={threadKey === focusedKey}
                background={background}
                canDrag={canDrag.has(threadKey)}
                removablePresetId={removablePresetId}
                gridRow={placement.gridRow}
                gridColumn={placement.gridColumn}
                controlsSlot={controlsSlot}
                tabPressedRef={tabPressedRef}
              />
            ) : null;
          })}
        </div>
        <DragOverlay dropAnimation={null}>
          <PaneDragPreview />
        </DragOverlay>
      </DndContext>
    </div>
  );
}
