import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { LayoutGridIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { shortcutLabelForCommand } from "../../keybindings";
import { gridTogglePreset, isGridActive } from "../../sessionGrid.logic";
import { pickGridSize, toggleSessionGrid } from "../../sessionGridActions";
import { DEFAULT_GRID_SIZE, useSessionGridStore } from "../../sessionGridStore";
import { useShownGridKeys } from "../../sidebarOrderStore";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { resolveActiveThreadRouteRef } from "../../threadRoutes";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SIDEBAR_MOBILE_QUERY } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";

const PICKER_SIZE = 5;
const PICKER_INDEXES = Array.from({ length: PICKER_SIZE }, (_, index) => index + 1);

const ARROW_STEPS: Record<string, { rows: number; cols: number }> = {
  ArrowRight: { rows: 0, cols: 1 },
  ArrowLeft: { rows: 0, cols: -1 },
  ArrowDown: { rows: 1, cols: 0 },
  ArrowUp: { rows: -1, cols: 0 },
};

function clampToPicker(value: number) {
  return Math.min(PICKER_SIZE, Math.max(1, value));
}

/** Highlight state stays here, so moving across cells never renders a pane. */
function GridSizePicker({
  rows,
  cols,
  focusRef,
  onPick,
}: {
  rows: number;
  cols: number;
  focusRef: RefObject<HTMLDivElement | null>;
  onPick: (rows: number, cols: number) => void;
}) {
  const gt = useGT();
  const [highlight, setHighlight] = useState({ rows, cols });
  const onKeyDown = (event: KeyboardEvent) => {
    const step = ARROW_STEPS[event.key];
    if (step) {
      event.preventDefault();
      setHighlight({
        rows: clampToPicker(highlight.rows + step.rows),
        cols: clampToPicker(highlight.cols + step.cols),
      });
    } else if (event.key === "Enter") {
      event.preventDefault();
      onPick(highlight.rows, highlight.cols);
    }
  };
  return (
    <div className="flex flex-col items-center gap-2">
      <div
        ref={focusRef}
        aria-label={gt`Grid size`}
        role="group"
        tabIndex={0}
        className="grid grid-cols-5 gap-0.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onKeyDown={onKeyDown}
      >
        {PICKER_INDEXES.flatMap((row) =>
          PICKER_INDEXES.map((col) => (
            <button
              key={`${row}-${col}`}
              type="button"
              tabIndex={-1}
              aria-label={`${col} × ${row}`}
              data-grid-size-cell
              data-active={row <= highlight.rows && col <= highlight.cols ? "" : undefined}
              className="size-4 cursor-pointer rounded-xs border border-border bg-background data-active:border-primary data-active:bg-primary/40"
              onPointerEnter={() => setHighlight({ rows: row, cols: col })}
              onClick={() => onPick(row, col)}
            />
          )),
        )}
      </div>
      <span className="text-muted-foreground text-xs tabular-nums">
        {highlight.cols} × {highlight.rows}
      </span>
    </div>
  );
}

export function SessionGridButton() {
  const router = useRouter();
  const isMobile = useMediaQuery(SIDEBAR_MOBILE_QUERY);
  const target = useThreadRouteTarget();
  const draft = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getDraftSession(target.draftId) : null,
  );
  const routeRef = resolveActiveThreadRouteRef(target, draft);
  const gt = useGT();
  const open = useSessionGridStore((store) => store.open);
  const rows = useSessionGridStore((store) => gridTogglePreset(store)?.rows ?? DEFAULT_GRID_SIZE);
  const cols = useSessionGridStore((store) => gridTogglePreset(store)?.cols ?? DEFAULT_GRID_SIZE);
  const shownKeys = useShownGridKeys();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  if (isMobile) return null;

  const pressed = isGridActive({
    open,
    shownKeys,
    routeKey: routeRef === null ? null : scopedThreadKey(routeRef),
  });
  const shortcut = shortcutLabelForCommand(keybindings, "grid.toggle");

  return (
    <Popover
      open={pickerOpen}
      onOpenChange={(next, details) => {
        // A press toggles the grid, so the popover closes instead of toggling with it.
        setPickerOpen(details.reason === "trigger-press" ? false : next);
      }}
    >
      <PopoverTrigger
        openOnHover
        render={
          <Toggle
            className="shrink-0 [-webkit-app-region:no-drag]"
            pressed={pressed}
            onPressedChange={() => toggleSessionGrid(router)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setPickerOpen(true);
              }
            }}
            aria-label={gt`Toggle session grid`}
            variant="ghost"
            size="sm"
          />
        }
      >
        <LayoutGridIcon className="size-4" />
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" padding="compact" initialFocus={pickerRef}>
        <div className="mb-2 text-center text-muted-foreground text-xs">
          {gt`Session grid`}
          {shortcut ? ` (${shortcut})` : ""}
        </div>
        <GridSizePicker
          rows={rows}
          cols={cols}
          focusRef={pickerRef}
          onPick={(pickedRows, pickedCols) => {
            setPickerOpen(false);
            pickGridSize(router, pickedRows, pickedCols);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}
