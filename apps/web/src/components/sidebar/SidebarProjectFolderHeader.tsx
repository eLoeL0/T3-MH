import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { ChevronDownIcon, PinIcon, PlusIcon, LayoutGridIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { memo, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useRouter } from "@tanstack/react-router";
import { activatePreset, toggleProjectPreset } from "../../sessionGridActions";
import { useProjectPresetId } from "../../sessionGridStore";

const PROJECT_DRAG_TYPE = "application/x-t3-project-folder";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

function folderSection(group: SidebarProjectSnapshot) {
  return group.archived ? "archived" : group.pinned ? "pinned" : "open";
}

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

/** Whether a pointer is on the invisible strip above a folder's row, not on the row itself. */
export function isOnFolderGap(row: Element, clientY: number) {
  const above = row.getBoundingClientRect().top - clientY;
  return above > 0 && above <= 12;
}

/**
 * Martin's grouping: the line under the folder's icon, down the left of its rows. Each row draws
 * its own piece over its full height, so the row overlaps the 1px list gap above it.
 */
export function ProjectFolderRail() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 start-[calc(var(--sidebar-row-content-inset)+--spacing(2)-0.5px)] w-px bg-sidebar-foreground opacity-20"
    />
  );
}

const HOVER_REVEAL_CLASS_NAME =
  "opacity-0 transition-opacity duration-150 ease-out group-hover/project-folder:opacity-100 group-has-[[data-sidebar-action-for]:focus]/project-folder:opacity-100 pointer-coarse:opacity-100";

/**
 * A project folder in the boring sidebar. It reads like a shelf header: a trailing
 * count and chevron, with the count only while closed and a status dot whenever hidden
 * threads need you.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  /** False on mobile, where the session grid is off. */
  gridAvailable: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  /** Martin's smart grouping: working threads a closed folder hides. Null in other groupings. */
  hiddenWorkingCount: number | null;
  onDragProject: ((key: string | null) => void) | undefined;
  draggedProject: SidebarProjectSnapshot | undefined;
  onDropProject: (group: SidebarProjectSnapshot) => void;
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, collapsed, hiddenThreads } = props;
  const [dragOver, setDragOver] = useState(false);
  const [cutOffName, setCutOffName] = useState<string | null>(null);
  const canDrop =
    props.onDragProject &&
    props.draggedProject &&
    props.draggedProject !== group &&
    folderSection(props.draggedProject) === folderSection(group);
  if (dragOver && !canDrop) setDragOver(false);
  const rowId = sidebarFolderRowId(group.projectKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const hasHiddenThreads = hiddenThreads.length > 0;
  const dot = hasHiddenThreads
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  // Martin's smart grouping counts only the working threads a closed folder hides.
  const count = props.hiddenWorkingCount ?? hiddenThreads.length;
  const hasCount = collapsed && count > 0;
  const router = useRouter();
  const presetId = useProjectPresetId(group.projectKey);
  const gridPresetId = props.gridAvailable ? presetId : null;
  const gridLabel =
    gridPresetId === null ? gt`Show project as grid` : gt`Stop showing project as grid`;
  return (
    <li
      data-testid="sidebar-project-folder"
      data-sidebar-folder={rowId}
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        data-project-folder={group.projectKey}
        aria-expanded={gridPresetId === null ? !collapsed : undefined}
        draggable={!!props.onDragProject}
        onDragStart={(event) => {
          event.dataTransfer.setData(PROJECT_DRAG_TYPE, "");
          event.dataTransfer.effectAllowed = "move";
          props.onDragProject?.(group.projectKey);
        }}
        onDragEnd={() => props.onDragProject?.(null)}
        onDragOver={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragOver(true);
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          setDragOver(false);
        }}
        onDrop={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          setDragOver(false);
          props.onDropProject(group);
        }}
        data-thread-move-over={dragOver ? "" : undefined}
        onClick={() =>
          gridPresetId === null ? props.onToggle(group) : activatePreset(router, gridPresetId)
        }
        onContextMenu={(event) => {
          // The strip above the row still opens the list's own menu, which adds a line there.
          if (isOnFolderGap(event.currentTarget, event.clientY)) return;
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        // The strip covers the margin and the list gap above, so clicks between projects land here.
        className="relative flex h-8 w-full cursor-pointer before:absolute before:inset-x-0 before:-top-2.25 before:h-2.25 group-first/project-folder:before:hidden [&[draggable=true]]:cursor-grab items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-thread-move-over:bg-sidebar-row-hover data-thread-move-over:ring-1 data-thread-move-over:ring-inset data-thread-move-over:ring-primary/70"
      >
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="pointer-events-none size-4 shrink-0"
        />
        <SharedTooltipTrigger
          render={
            <span
              ref={(name) => {
                if (name === null) return;
                return observeResize(name, () =>
                  setCutOffName(name.scrollWidth > name.clientWidth ? group.displayName : null),
                );
              }}
              className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90"
              dir={textDirection(group.displayName)}
            />
          }
          label={group.displayName}
          align="start"
          disabled={cutOffName !== group.displayName}
        >
          {group.displayName}
        </SharedTooltipTrigger>
        {group.pinned ? (
          <PinIcon
            aria-label={gt`Pinned`}
            role="img"
            className="size-3 shrink-0 text-sidebar-muted-foreground"
          />
        ) : null}
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {/* Widens to the header buttons while they show; empty, it also gives back its flex gap. */}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end",
            props.gridAvailable
              ? "group-hover/project-folder:min-w-10 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-10 pointer-coarse:min-w-10"
              : "group-hover/project-folder:min-w-4 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-4 pointer-coarse:min-w-4",
            gridPresetId !== null && "min-w-10",
            !hasCount &&
              gridPresetId === null &&
              "-ml-2.5 group-hover/project-folder:ml-0 group-has-[[data-sidebar-action-for]:focus]/project-folder:ml-0 pointer-coarse:ml-0",
          )}
        >
          {hasCount ? (
            <span className="relative text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible">
              {count}
              {props.hiddenWorkingCount === null ? null : (
                // A brighter copy fades in and out over the count, so only opacity animates.
                <span
                  aria-hidden
                  className="count-glow pointer-events-none absolute inset-0 text-sidebar-foreground opacity-0 motion-safe:animate-count-breathe"
                >
                  {count}
                </span>
              )}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
            gridPresetId !== null && "invisible",
          )}
        />
      </button>
      {gridPresetId === null ? null : (
        // The row opens the grid, so the chevron alone folds the project.
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={
            collapsed
              ? gt`Expand ${{ project: group.displayName }}`
              : gt`Collapse ${{ project: group.displayName }}`
          }
          onClick={() => props.onToggle(group)}
          className="absolute inset-y-0 right-0 flex w-8 cursor-pointer items-center justify-center rounded-(--control-radius) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 text-sidebar-muted-foreground transition-transform",
              collapsed && "-rotate-90",
            )}
          />
        </button>
      )}
      {/* Sits over the count, which hides on hover or focus. The grid button stays next to the chevron. */}
      <span className="absolute inset-y-0 right-6 flex items-center">
        <span className={cn("flex", HOVER_REVEAL_CLASS_NAME)}>
          <SharedTooltipTrigger
            render={
              <Button
                data-sidebar-action-for={rowId}
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`New thread in ${{ project: group.displayName }}`}
                onClick={() => props.onNewThread(group)}
              />
            }
            label={
              <>
                <T>
                  New thread in <Var>{group.displayName}</Var>
                </T>
              </>
            }
          >
            <PlusIcon aria-hidden />
          </SharedTooltipTrigger>
        </span>
        {props.gridAvailable ? (
          <span className={cn("flex", gridPresetId === null && HOVER_REVEAL_CLASS_NAME)}>
            <SharedTooltipTrigger
              render={
                <Button
                  data-sidebar-action-for={rowId}
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gridLabel}
                  aria-pressed={gridPresetId !== null}
                  onClick={() => toggleProjectPreset(router, group.projectKey)}
                />
              }
              label={gridLabel}
            >
              <LayoutGridIcon
                aria-hidden
                className={gridPresetId === null ? undefined : "text-sidebar-foreground"}
              />
            </SharedTooltipTrigger>
          </span>
        ) : null}
      </span>
    </li>
  );
});
