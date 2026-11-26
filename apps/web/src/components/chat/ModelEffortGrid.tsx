import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";
import { RotateCcwIcon, StarIcon } from "lucide-react";
import {
  createContext,
  type CSSProperties,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";

import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { getProviderModelCapabilities } from "../../providerModels";
import { observeResize } from "~/lib/observeResize";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  buildEffortGrid,
  effortGridReasoning,
  findGridColumn,
  isGridMoveKey,
  moveGridCursor,
  nearestSupportedCell,
  type EffortGrid,
  type GridCursor,
  type GridPosition,
} from "./modelEffortGrid.logic";
import { DockedPickerContext } from "./ProviderModelPicker";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export interface ModelEffortGridModel {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly slug: string;
  /** The full name for the readout; the row shows `shortName`. */
  readonly name: string;
  readonly shortName: string;
  readonly entry: ProviderInstanceEntry;
  readonly isFavorite: boolean;
  readonly disabledReason: string | null;
}

/** What the picker hands its grid: the open tab's models and the picker's own controls. */
export interface ModelEffortGridSlot {
  readonly models: ReadonlyArray<ModelEffortGridModel>;
  readonly activeModelKey: string | null;
  /** Rows mix providers in Favorites, so each one shows its provider's logo. */
  readonly showProviderIcons: boolean;
  readonly onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
  readonly onRequestClose: () => void;
  /** Typing on the grid continues in the search field. */
  readonly onTypeToSearch: () => void;
}

/** The picker provides the slot to whatever grid its owner renders. */
export const ModelEffortGridSlotContext = createContext<ModelEffortGridSlot | null>(null);

export interface ModelEffortPick {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  /** The pick keeps the model the composer already shows, so only its effort changes. */
  readonly active: boolean;
  readonly effort: { readonly descriptorId: string; readonly value: string } | null;
}

const EFFORT_COLOR_TOKENS: Readonly<Record<string, string>> = {
  none: "--effort-minimal",
  off: "--effort-minimal",
  minimal: "--effort-minimal",
  default: "--effort-default",
  low: "--effort-low",
  medium: "--effort-medium",
  high: "--effort-high",
  xhigh: "--effort-xhigh",
  max: "--effort-max",
};

/** The colour of an effort level; levels outside the known scale share the default one. */
export function effortColor(levelId: string | null): string {
  return `var(${(levelId && EFFORT_COLOR_TOKENS[levelId]) || "--effort-default"})`;
}

const SHORT_LABELS: Readonly<Record<string, string>> = {
  minimal: "Min",
  medium: "Med",
  xhigh: "XHigh",
};

const ROW_HEIGHT = 28;
// Matches the field's p-1.5, so cell centres follow from its width alone.
const FIELD_PADDING = 6;
const LEAD_RADIUS = 11;
const LEAD_RADIUS_PRESSED = 12;
// A press follows the pointer only after it moves this far, so a click glides straight to its cell.
const DRAG_THRESHOLD = 5;
const FRAME_MS = 1000 / 60;
const TAIL_RADIUS = 9.5;
// Dots this close to the drop swell and melt into it.
const REACH = 46;
const GLOW_SIZE = 220;

type Point = { x: number; y: number };
type Body = Point & { vx: number; vy: number };

interface DropLayout {
  readonly key: string;
  readonly columns: number;
  readonly supported: ReadonlyArray<GridPosition>;
  readonly colors: ReadonlyArray<string>;
}

/**
 * The liquid drop: a lead drop that springs after the pointer or the picked cell, a tail that
 * springs after the lead, and dots that swell into them through the goo filter. It draws on
 * animation frames only while something moves, then stops.
 */
function createDropMotion(field: HTMLElement, group: SVGGElement, glow: HTMLElement) {
  const svg = "http://www.w3.org/2000/svg";
  const tailCircle = document.createElementNS(svg, "circle");
  const leadCircle = document.createElementNS(svg, "circle");
  let layout: DropLayout | null = null;
  let cellWidth = 0;
  let target: GridPosition | null = null;
  let pointer: Point | null = null;
  let pressOrigin: Point | null = null;
  let following = false;
  let leadRadius = LEAD_RADIUS;
  let lastTime = 0;
  let frame = 0;
  let dots: Array<{ element: SVGCircleElement; cell: GridPosition; radius: number }> = [];
  const lead: Body = { x: 0, y: 0, vx: 0, vy: 0 };
  const tail: Body = { x: 0, y: 0, vx: 0, vy: 0 };
  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const center = (cell: GridPosition): Point => ({
    x: FIELD_PADDING + (cell.col + 0.5) * cellWidth,
    y: FIELD_PADDING + (cell.row + 0.5) * ROW_HEIGHT,
  });

  const colorAt = (x: number) => {
    const colors = layout?.colors ?? [];
    const position = cellWidth > 0 ? (x - FIELD_PADDING) / cellWidth - 0.5 : 0;
    if (colors.length === 0) return effortColor(null);
    if (position <= 0) return colors[0]!;
    if (position >= colors.length - 1) return colors[colors.length - 1]!;
    const index = Math.floor(position);
    const mix = Math.round((position - index) * 100);
    return `color-mix(in oklab, ${colors[index + 1]} ${mix}%, ${colors[index]})`;
  };

  const draw = () => {
    const pressed = pointer !== null;
    const visible = layout !== null && (pressed || target !== null);
    group.style.opacity = visible ? "1" : "0";
    glow.style.opacity = visible ? "1" : "0";
    leadCircle.setAttribute("cx", String(lead.x));
    leadCircle.setAttribute("cy", String(lead.y));
    leadCircle.setAttribute("r", String(leadRadius));
    const stretch = Math.min(Math.hypot(lead.x - tail.x, lead.y - tail.y), 40);
    tailCircle.setAttribute("cx", String(tail.x));
    tailCircle.setAttribute("cy", String(tail.y));
    tailCircle.setAttribute("r", String(TAIL_RADIUS - stretch * 0.12));
    for (const dot of dots) {
      const { x, y } = center(dot.cell);
      const distance = Math.hypot(x - lead.x, y - lead.y);
      let radius = distance < REACH ? 1.5 + 7 * (1 - distance / REACH) ** 2 : 0;
      if (pressed && target && dot.cell.row === target.row && dot.cell.col === target.col) {
        radius = Math.max(radius, 5.5);
      }
      const rounded = Math.round(radius * 100) / 100;
      if (rounded !== dot.radius) {
        dot.radius = rounded;
        dot.element.setAttribute("r", String(rounded));
      }
    }
    group.style.fill = colorAt(lead.x);
    glow.style.transform = `translate(${lead.x - GLOW_SIZE / 2}px, ${lead.y - GLOW_SIZE / 2}px)`;
  };

  const spring = (body: Body, to: Point, stiffness: number, damping: number) => {
    body.vx = (body.vx + (to.x - body.x) * stiffness) * damping;
    body.vy = (body.vy + (to.y - body.y) * stiffness) * damping;
    body.x += body.vx;
    body.y += body.vy;
  };

  const goal = () => (following ? pointer : null) ?? (target ? center(target) : null);

  const tick = (time: number) => {
    frame = 0;
    const to = goal();
    if (!to) return draw();
    const radiusGoal = pointer ? LEAD_RADIUS_PRESSED : LEAD_RADIUS;
    if (reducedMotion()) {
      Object.assign(lead, { ...to, vx: 0, vy: 0 });
      Object.assign(tail, lead);
      leadRadius = radiusGoal;
    } else {
      // Fixed 60 Hz steps keep the feel the same on 120 Hz displays.
      const steps = lastTime
        ? Math.min(Math.max(Math.round((time - lastTime) / FRAME_MS), 1), 4)
        : 1;
      for (let step = 0; step < steps; step++) {
        // Near critical damping: the drop glides in without bouncing past the cell.
        spring(lead, to, 0.14, 0.62);
        spring(tail, lead, 0.2, 0.58);
        leadRadius += (radiusGoal - leadRadius) * 0.25;
      }
    }
    lastTime = time;
    draw();
    const moving =
      Math.hypot(lead.vx, lead.vy) + Math.hypot(tail.vx, tail.vy) > 0.03 ||
      Math.hypot(to.x - lead.x, to.y - lead.y) > 0.1 ||
      Math.hypot(lead.x - tail.x, lead.y - tail.y) > 0.1 ||
      Math.abs(radiusGoal - leadRadius) > 0.02;
    if (moving) frame = window.requestAnimationFrame(tick);
    else lastTime = 0;
  };

  const kick = () => {
    if (frame === 0) frame = window.requestAnimationFrame(tick);
  };

  const jump = () => {
    const to = goal();
    if (to) {
      Object.assign(lead, { ...to, vx: 0, vy: 0 });
      Object.assign(tail, lead);
    }
    draw();
  };

  const measure = () => {
    cellWidth = layout ? (field.clientWidth - FIELD_PADDING * 2) / Math.max(layout.columns, 1) : 0;
    for (const dot of dots) {
      const { x, y } = center(dot.cell);
      dot.element.setAttribute("cx", String(x));
      dot.element.setAttribute("cy", String(y));
    }
  };

  const stopObserving = observeResize(field, () => {
    measure();
    jump();
  });

  return {
    update(next: DropLayout, nextTarget: GridPosition | null) {
      const relayout = next.key !== layout?.key;
      const moved = nextTarget?.row !== target?.row || nextTarget?.col !== target?.col;
      layout = next;
      target = nextTarget;
      if (relayout) {
        dots = next.supported.map((cell) => ({
          element: document.createElementNS(svg, "circle"),
          cell,
          radius: -1,
        }));
        group.replaceChildren(tailCircle, leadCircle, ...dots.map((dot) => dot.element));
        measure();
        jump();
        return;
      }
      if (moved) kick();
    },
    toLocal(clientX: number, clientY: number): Point {
      const bounds = field.getBoundingClientRect();
      const inset = FIELD_PADDING * 2;
      return {
        x: Math.min(Math.max(clientX - bounds.left, inset), bounds.width - inset),
        y: Math.min(Math.max(clientY - bounds.top, inset), bounds.height - inset),
      };
    },
    cellAt(grid: EffortGrid, point: Point) {
      return nearestSupportedCell(
        grid,
        { x: point.x - FIELD_PADDING, y: point.y - FIELD_PADDING },
        { width: cellWidth, height: ROW_HEIGHT },
      );
    },
    setPointer(next: Point | null) {
      if (!next) {
        pressOrigin = null;
        following = false;
      } else if (!pressOrigin) {
        pressOrigin = next;
      } else if (Math.hypot(next.x - pressOrigin.x, next.y - pressOrigin.y) > DRAG_THRESHOLD) {
        following = true;
      }
      pointer = next;
      kick();
    },
    dispose() {
      window.cancelAnimationFrame(frame);
      stopObserving();
    },
  };
}

type DropMotion = ReturnType<typeof createDropMotion>;

/** Crossfades a readout value: the old text rises out while the new one rises in. */
function SwapText(props: { text: string }) {
  const [shown, setShown] = useState({
    text: props.text,
    previous: null as string | null,
    swaps: 0,
  });
  if (shown.text !== props.text) {
    setShown({ text: props.text, previous: shown.text, swaps: shown.swaps + 1 });
  }
  return (
    <span className="relative grid min-w-0">
      {shown.previous !== null ? (
        <span
          key={`out-${shown.swaps}`}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 truncate animate-effort-text-out motion-reduce:hidden"
          onAnimationEnd={() => setShown((current) => ({ ...current, previous: null }))}
        >
          {shown.previous}
        </span>
      ) : null}
      <span
        key={`in-${shown.swaps}`}
        className={cn(
          "truncate",
          shown.swaps > 0 && "animate-effort-text-in motion-reduce:animate-none",
        )}
      >
        {props.text}
      </span>
    </span>
  );
}

const COLOR_TRANSITION =
  "transition-[color,background-color] duration-200 ease-out motion-reduce:transition-none";

/**
 * Picks a model and its effort in one move: rows are the tab's models, columns their effort
 * levels. Dragging the drop shows the nearest cell the model offers and picks it on release.
 */
export function ModelEffortGrid(
  props: ModelEffortGridSlot & {
    /** The active model's effort, as its reasoning select stores it. */
    readonly currentEffort: string | null;
    /** The default for new threads, marked with a ring and restored by Reset. */
    readonly defaultSelection: ModelSelection | null;
    readonly onPick: (pick: ModelEffortPick, options: { close: boolean }) => void;
  },
) {
  const picker = use(DockedPickerContext);
  // Feeds `url(#…)` and element ids, which take no punctuation.
  const baseId = `grid${useId().replace(/[^\w-]/g, "")}`;
  const fieldRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<SVGGElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<DropMotion | null>(null);
  const [dragging, setDragging] = useState(false);

  const rows = props.models.map((model) => ({
    model,
    reasoning: effortGridReasoning(
      getProviderOptionDescriptors({
        caps: getProviderModelCapabilities(model.entry.models, model.slug, model.entry.driverKind),
      }),
    ),
  }));
  const grid = buildEffortGrid(
    rows.map((row) => ({ reasoning: row.reasoning, disabled: row.model.disabledReason !== null })),
  );
  const locate = (rowIndex: number, effort: string | null): GridCursor | null => {
    const row = rows[rowIndex];
    if (!row) return null;
    const col = findGridColumn(grid, rowIndex, row.reasoning ? effort : null);
    return col >= 0 ? { row: rowIndex, col, want: col } : null;
  };
  const committed = locate(
    props.models.findIndex((model) => model.key === props.activeModelKey),
    props.currentEffort,
  );
  const defaultSelection = props.defaultSelection;
  const defaultRow = defaultSelection
    ? props.models.findIndex(
        (model) =>
          model.instanceId === defaultSelection.instanceId && model.slug === defaultSelection.model,
      )
    : -1;
  const defaultReasoning = rows[defaultRow]?.reasoning ?? null;
  const defaultEffort = defaultReasoning
    ? (defaultSelection?.options?.find((option) => option.id === defaultReasoning.descriptorId)
        ?.value ?? defaultReasoning.defaultLevel)
    : null;
  const ring = locate(defaultRow, typeof defaultEffort === "string" ? defaultEffort : null);

  const layoutKey = `${props.models.map((model) => model.key).join("|")}#${grid.columns
    .map((column) => column.id)
    .join(",")}#${grid.cells
    .map((cells) => cells.map((cell) => (cell ? 1 : 0)).join(""))
    .join("/")}`;
  const basis = `${layoutKey}#${committed ? `${committed.row}:${committed.col}` : "none"}`;
  const [cursorState, setCursorState] = useState({ basis, cursor: committed });
  let cursor = cursorState.cursor;
  // A new tab, model list or committed pick moves the drop back onto the picked cell.
  if (cursorState.basis !== basis) {
    cursor = committed;
    setCursorState({ basis, cursor: committed });
  }
  const setCursor = (next: GridCursor | null) => setCursorState({ basis, cursor: next });

  const cursorColumn = cursor ? (grid.columns[cursor.col] ?? null) : null;
  const cursorModel = cursor ? (props.models[cursor.row] ?? null) : null;
  const cursorCell = cursor ? (grid.cells[cursor.row]?.[cursor.col] ?? null) : null;
  const colors = grid.columns.map((column) => effortColor(column.id));
  const supported = grid.cells.flatMap((cells, row) =>
    cells.flatMap((cell, col) => (cell ? [{ row, col }] : [])),
  );
  const cellId = (position: GridPosition) => `${baseId}-${position.row}-${position.col}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the imperative drop animation for the field's lifetime
  useLayoutEffect(() => {
    const field = fieldRef.current;
    const group = groupRef.current;
    const glow = glowRef.current;
    if (!field || !group || !glow) return;
    const motion = createDropMotion(field, group, glow);
    motionRef.current = motion;
    return () => {
      motion.dispose();
      motionRef.current = null;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the drawn layout and the cursor cell to the imperative drop animation
  useLayoutEffect(() => {
    motionRef.current?.update(
      { key: layoutKey, columns: grid.columns.length, supported, colors },
      cursor ? { row: cursor.row, col: cursor.col } : null,
    );
  });

  const commit = (position: GridPosition, close: boolean) => {
    const row = rows[position.row];
    const cell = grid.cells[position.row]?.[position.col];
    if (!row || !cell) return;
    const unchanged = committed?.row === position.row && committed.col === position.col;
    if (!unchanged) {
      props.onPick(
        {
          instanceId: row.model.instanceId,
          model: row.model.slug,
          active: row.model.key === props.activeModelKey,
          effort:
            cell.value !== null && row.reasoning
              ? { descriptorId: row.reasoning.descriptorId, value: cell.value }
              : null,
        },
        { close },
      );
    }
    if (close) props.onRequestClose();
  };

  const dragTo = (event: PointerEvent<HTMLDivElement>) => {
    const motion = motionRef.current;
    if (!motion) return null;
    const point = motion.toLocal(event.clientX, event.clientY);
    motion.setPointer(point);
    const cell = motion.cellAt(grid, point);
    if (cell && (cell.row !== cursor?.row || cell.col !== cursor.col)) {
      setCursor({ ...cell, want: cell.col });
    }
    return cell;
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>, pick: boolean) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    const motion = motionRef.current;
    const cell =
      pick && motion ? motion.cellAt(grid, motion.toLocal(event.clientX, event.clientY)) : null;
    motion?.setPointer(null);
    setDragging(false);
    if (cell) commit(cell, false);
    else setCursor(committed);
  };

  const resetAvailable =
    ring !== null && (committed?.row !== ring.row || committed.col !== ring.col);
  const gridTemplate = {
    gridTemplateColumns: `repeat(${grid.columns.length}, calc(var(--spacing) * 12))`,
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      style={{ "--sel": effortColor(cursorColumn?.id ?? null) } as CSSProperties}
    >
      <div className="flex shrink-0 items-end justify-between gap-4 px-3 pt-2.5 pb-1">
        <div className="min-w-0">
          <div className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
            Model
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-sm font-medium">
            {cursorModel ? (
              <ProviderInstanceIcon
                driverKind={cursorModel.entry.driverKind}
                displayName={cursorModel.entry.displayName}
                accentColor={cursorModel.entry.accentColor}
                acpRegistryAgentId={cursorModel.entry.acpRegistryAgentId}
                acpRegistryIconUrl={cursorModel.entry.acpRegistryIconUrl}
                className="size-4"
                iconClassName="size-4"
              />
            ) : null}
            <SwapText text={cursorModel?.name ?? picker.modelLabel} />
          </div>
        </div>
        <div className="flex min-w-0 shrink-0 flex-col items-end">
          <div className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
            Effort
          </div>
          <div className={cn("mt-0.5 text-sm font-medium text-(--sel)", COLOR_TRANSITION)}>
            <SwapText text={cursorCell?.label ?? ""} />
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="grid grid-cols-[minmax(0,auto)_auto] justify-center gap-x-3">
          <div className="py-1.5">
            {rows.map(({ model }, rowIndex) => (
              <div
                key={model.key}
                className={cn(
                  "group flex h-7 max-w-34 min-w-0 items-center justify-end gap-1.5",
                  model.disabledReason && "opacity-64",
                )}
              >
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  onClick={() => props.onToggleFavorite(model.instanceId, model.slug)}
                  aria-label={model.isFavorite ? "Remove from favorites" : "Add to favorites"}
                >
                  <StarIcon
                    className={cn(
                      "size-3",
                      model.isFavorite && "fill-current text-warning",
                      (!model.isFavorite || props.showProviderIcons) &&
                        "opacity-0 group-hover:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100",
                    )}
                  />
                </Button>
                {props.showProviderIcons ? (
                  <ProviderInstanceIcon
                    driverKind={model.entry.driverKind}
                    displayName={model.entry.displayName}
                    accentColor={model.entry.accentColor}
                    acpRegistryAgentId={model.entry.acpRegistryAgentId}
                    acpRegistryIconUrl={model.entry.acpRegistryIconUrl}
                    className="size-3.5"
                    iconClassName="size-3.5"
                  />
                ) : null}
                {model.disabledReason ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={<span className="min-w-0 truncate text-sm text-muted-foreground" />}
                    >
                      {model.shortName}
                    </TooltipTrigger>
                    <TooltipPopup side="left">{model.disabledReason}</TooltipPopup>
                  </Tooltip>
                ) : (
                  <span
                    className={cn(
                      "min-w-0 truncate text-sm",
                      cursor?.row === rowIndex
                        ? "font-medium text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {model.shortName}
                  </span>
                )}
              </div>
            ))}
          </div>

          <div
            ref={fieldRef}
            role="grid"
            tabIndex={0}
            aria-label="Model and effort"
            aria-activedescendant={cursor ? cellId(cursor) : undefined}
            data-model-picker-grid
            className={cn(
              "relative isolate grid touch-none auto-rows-[--spacing(7)] overflow-hidden rounded-lg bg-foreground/[0.035] p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              dragging ? "cursor-grabbing" : "cursor-grab",
            )}
            style={gridTemplate}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              setDragging(true);
              dragTo(event);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) dragTo(event);
            }}
            onPointerUp={(event) => endDrag(event, true)}
            onPointerCancel={(event) => endDrag(event, false)}
            onDoubleClick={() => {
              if (cursor) commit(cursor, true);
            }}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey) return;
              if (isGridMoveKey(event.key)) {
                event.preventDefault();
                event.stopPropagation();
                const next = moveGridCursor(grid, cursor, event.key);
                if (!next) return;
                setCursor(next);
                document.getElementById(cellId(next))?.scrollIntoView({ block: "nearest" });
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                if (cursor) commit(cursor, true);
                return;
              }
              // The key lands in the search field, which takes focus before the key is typed.
              if (event.key.length === 1 && event.key !== " ") props.onTypeToSearch();
            }}
          >
            <div
              ref={glowRef}
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute top-0 left-0 z-0 rounded-full text-(--sel) opacity-0 transition-[opacity,color] duration-200 ease-out motion-reduce:transition-none",
              )}
              style={{
                width: GLOW_SIZE,
                height: GLOW_SIZE,
                background:
                  "radial-gradient(closest-side, color-mix(in srgb, currentColor 22%, transparent), transparent)",
              }}
            />
            {rows.map(({ model }, rowIndex) => (
              <div key={model.key} role="row" className="contents">
                {grid.columns.map((column, colIndex) => {
                  const cell = grid.cells[rowIndex]?.[colIndex] ?? null;
                  const selected = cursor?.row === rowIndex && cursor.col === colIndex;
                  const lit =
                    cell !== null &&
                    cursor !== null &&
                    (cursor.row === rowIndex || cursor.col === colIndex);
                  const ringed = ring?.row === rowIndex && ring.col === colIndex && !selected;
                  return (
                    <div
                      key={column.id}
                      id={cellId({ row: rowIndex, col: colIndex })}
                      role="gridcell"
                      aria-selected={selected}
                      aria-disabled={cell === null || undefined}
                      aria-label={`${model.name}, ${cell?.label ?? column.label}${
                        cell === null ? ", not offered" : ""
                      }${ringed || (selected && ring?.row === rowIndex && ring.col === colIndex) ? ", default" : ""}`}
                      className="relative z-0 grid place-items-center"
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "[grid-area:1/1] rounded-full transition-[width,height,background-color] duration-200 ease-out motion-reduce:transition-none",
                          cell === null
                            ? "h-px w-0.75 bg-muted-foreground/15"
                            : lit
                              ? "size-1.5"
                              : "size-1 bg-muted-foreground/35",
                        )}
                        style={lit ? { backgroundColor: colors[colIndex] } : undefined}
                      />
                      {ringed ? (
                        <span
                          aria-hidden="true"
                          className="[grid-area:1/1] size-4.5 rounded-full border-2 border-muted-foreground/60"
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ))}
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 size-full overflow-visible"
            >
              <defs>
                <filter
                  id={`${baseId}-goo`}
                  x="-20%"
                  y="-20%"
                  width="140%"
                  height="140%"
                  colorInterpolationFilters="sRGB"
                >
                  <feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur" />
                  <feColorMatrix
                    in="blur"
                    mode="matrix"
                    values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"
                  />
                </filter>
              </defs>
              <g
                ref={groupRef}
                filter={`url(#${baseId}-goo)`}
                className="opacity-0 transition-opacity"
              />
            </svg>
          </div>

          <div className="flex items-center justify-end pt-1 pb-1.5">
            {resetAvailable ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  if (ring) commit(ring, false);
                  fieldRef.current?.focus({ preventScroll: true });
                }}
              >
                <RotateCcwIcon aria-hidden="true" />
                Reset
              </Button>
            ) : null}
          </div>
          <div className="grid px-1.5 pt-1 pb-1.5" style={gridTemplate}>
            {grid.columns.map((column, colIndex) => {
              const active = cursor?.col === colIndex;
              const offered = !cursor || grid.cells[cursor.row]?.[colIndex] != null;
              return (
                <div
                  key={column.id}
                  className={cn(
                    "overflow-hidden text-center text-2xs whitespace-nowrap",
                    COLOR_TRANSITION,
                    active
                      ? "font-medium text-(--sel)"
                      : offered
                        ? "text-muted-foreground"
                        : "text-muted-foreground/50",
                  )}
                >
                  {SHORT_LABELS[column.id] ?? column.label}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
