import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { computeGridLayout, orderGridThreads } from "../../sessionGrid.logic";
import { useSessionGridStore } from "../../sessionGridStore";
import { useSidebarOrderStore } from "../../sidebarOrderStore";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { SessionGridButton } from "./GridSizePicker";
import { SessionGridPane } from "./SessionGridPane";

const MIN_PANE_WIDTH_PX = 320;
const MIN_PANE_HEIGHT_PX = 240;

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
  const { members, rows, cols } = useSessionGridStore(
    useShallow(({ members, rows, cols }) => ({ members, rows, cols })),
  );
  const { orderKeys, existingKeys } = useSidebarOrderStore(
    useShallow(({ orderKeys, existingKeys }) => ({ orderKeys, existingKeys })),
  );
  const ordered = orderGridThreads(orderKeys, members, existingKeys);
  const layout = computeGridLayout(ordered.length, rows, cols);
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
    <div className="flex size-full min-h-0 min-w-0 flex-col bg-background">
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
        {layout.overflow > 0 ? (
          <span className="truncate text-muted-foreground text-xs">
            +{layout.overflow} outside the grid
          </span>
        ) : null}
        <div className="ml-auto flex h-full shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          <div ref={setControlsSlot} className="flex h-full items-center" />
          <SessionGridButton />
        </div>
      </div>
      <div
        className="grid min-h-0 flex-1 gap-2 overflow-auto p-2"
        style={{
          gridTemplateColumns: `repeat(${layout.tracks}, minmax(${Math.ceil(MIN_PANE_WIDTH_PX / narrowestSpan)}px, 1fr))`,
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
              gridRow={placement.gridRow}
              gridColumn={placement.gridColumn}
              controlsSlot={controlsSlot}
              tabPressedRef={tabPressedRef}
            />
          ) : null;
        })}
      </div>
    </div>
  );
}
