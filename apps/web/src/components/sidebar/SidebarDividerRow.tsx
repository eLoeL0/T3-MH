// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type PointerEvent, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { animateSidebarLayoutChanges } from "../Sidebar.logic";
import type { SidebarDivider } from "./sidebarDividers";

const DIVIDER_DRAG_DISTANCE = 4;
// useSortable memoizes on its `disabled` object, so these must keep their identity.
const SORT_ENABLED = { draggable: false, droppable: false } as const;
const SORT_EDITING = { draggable: true, droppable: false } as const;
const SORT_OFF = { draggable: true, droppable: true } as const;

export function SidebarDividerRow(props: {
  divider: SidebarDivider;
  sortableId: string;
  /** Project folders draw rows outside the sortable list, so their lines move on their own. */
  sortable: boolean;
  onMove: (id: string, clientY: number) => void;
  onDelete: (id: string, position: { x: number; y: number }) => void;
  onLabelChange: (id: string, label: string) => void;
}) {
  const { divider } = props;
  const [draft, setDraft] = useState<string | null>(null);
  const [freeDragging, setFreeDragging] = useState(false);
  const gestureRef = useRef<{ pointerId: number; startY: number; moved: boolean } | null>(null);
  const editFinishedRef = useRef(false);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.sortableId,
    disabled: !props.sortable ? SORT_OFF : draft !== null ? SORT_EDITING : SORT_ENABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const dragging = isDragging || freeDragging;

  const finishEdit = (commit: boolean) => {
    if (editFinishedRef.current) return;
    editFinishedRef.current = true;
    if (commit && draft !== null) props.onLabelChange(divider.id, draft.trim());
    setDraft(null);
  };

  const endGesture = (event: PointerEvent<HTMLLIElement>, commit: boolean) => {
    const gesture = gestureRef.current;
    if (gesture?.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    event.currentTarget.style.transform = "";
    setFreeDragging(false);
    if (commit && gesture.moved) props.onMove(divider.id, event.clientY);
  };

  const freeGesture = {
    onPointerDown: (event: PointerEvent<HTMLLIElement>) => {
      if (event.button !== 0 || draft !== null) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      gestureRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        moved: false,
      };
    },
    onPointerMove: (event: PointerEvent<HTMLLIElement>) => {
      const gesture = gestureRef.current;
      if (gesture?.pointerId !== event.pointerId) return;
      const offset = event.clientY - gesture.startY;
      if (!gesture.moved) {
        if (Math.abs(offset) < DIVIDER_DRAG_DISTANCE) return;
        gesture.moved = true;
        setFreeDragging(true);
      }
      event.currentTarget.style.transform = `translateY(${offset}px)`;
    },
    onPointerUp: (event: PointerEvent<HTMLLIElement>) => endGesture(event, true),
    onPointerCancel: (event: PointerEvent<HTMLLIElement>) => endGesture(event, false),
  };

  return (
    <li
      ref={setNodeRef}
      role="none"
      data-sidebar-divider={divider.id}
      data-thread-selection-safe
      className={cn(
        "flex h-6 shrink-0 list-none items-center gap-2 px-2 select-none",
        draft === null && "cursor-grab",
        dragging && "relative z-10 cursor-grabbing",
      )}
      style={
        props.sortable ? { transform: CSS.Translate.toString(transform), transition } : undefined
      }
      {...(props.sortable ? listeners : freeGesture)}
      onDoubleClick={() => {
        editFinishedRef.current = false;
        setDraft(divider.label);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onDelete(divider.id, { x: event.clientX, y: event.clientY });
      }}
    >
      <span aria-hidden className="h-px min-w-2 flex-1 bg-border" />
      {draft !== null ? (
        <input
          autoFocus
          aria-label="Line text"
          value={draft}
          size={Math.max(draft.length, 1)}
          className="max-w-[80%] min-w-0 bg-transparent text-center text-xs text-sidebar-foreground outline-none"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => finishEdit(true)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") finishEdit(true);
            else if (event.key === "Escape") finishEdit(false);
          }}
        />
      ) : divider.label ? (
        <span className="max-w-[80%] truncate text-xs text-sidebar-muted-foreground">
          {divider.label}
        </span>
      ) : null}
      {draft !== null || divider.label ? (
        <span aria-hidden className="h-px min-w-2 flex-1 bg-border" />
      ) : null}
    </li>
  );
}
