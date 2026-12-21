import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import type { GridPresetChip } from "../../sessionGrid.logic";
import { activatePreset, toggleSessionGrid } from "../../sessionGridActions";
import { useSessionGridStore } from "../../sessionGridStore";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useGridPresetChips } from "../../sidebarOrderStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const MAX_PRESET_ICONS = 3;

function PresetIcons({ groups }: { groups: readonly SidebarProjectSnapshot[] }) {
  if (groups.length === 0) return null;
  const shown = groups.slice(0, MAX_PRESET_ICONS);
  const extra = groups.length - shown.length;
  return (
    <span className="inline-flex shrink-0 items-center">
      {shown.map((group, index) => (
        <span
          key={group.projectKey}
          // As in the provider stack: the next icon overlaps this one, and the mask cuts a circle
          // around it out of this one, so each icon stays visible.
          className={cn(
            "inline-flex",
            index < shown.length - 1 &&
              "-mr-1 [mask-image:radial-gradient(circle_at_1.0625rem_50%,transparent_0.5rem,black_0.53125rem)]",
          )}
        >
          <ProjectFavicon
            project={group}
            fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
            className="size-3.5"
          />
        </span>
      ))}
      {extra > 0 ? (
        <span className="ms-1 tabular-nums text-sidebar-muted-foreground">+{extra}</span>
      ) : null}
    </span>
  );
}

const CHIP_CLASS_NAME =
  "flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 text-xs font-medium";

/** Named session grids above Threads | Inbox: a click opens one, a second click closes it. */
export function SidebarGridPresetBar(props: {
  projectGroups: readonly SidebarProjectSnapshot[];
  gridActive: boolean;
}) {
  const chips = useGridPresetChips();
  const router = useRouter();
  const gt = useGT();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  if (chips.length === 0) return null;
  const groupByKey = new Map(props.projectGroups.map((group) => [group.projectKey, group]));

  const commitRename = (chip: GridPresetChip, value: string) => {
    setRenamingId(null);
    const name = value.trim();
    if (name !== chip.name) useSessionGridStore.getState().renamePreset(chip.id, name);
  };

  const openMenu = (chip: GridPresetChip, event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const position = { x: event.clientX, y: event.clientY };
    const source = contextMenuSourceOf(event);
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            { id: "rename", label: gt`Rename` },
            {
              id: "delete",
              label: chip.kind === "project" ? gt`Stop showing as grid` : gt`Delete preset`,
              destructive: true,
            },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure") return;
      if (clicked.value === "rename") setRenamingId(chip.id);
      if (clicked.value === "delete") useSessionGridStore.getState().deletePreset(chip.id);
    })();
  };

  return (
    <div role="toolbar" aria-label={gt`Grid presets`} className="mb-1 flex items-start gap-1">
      <div className="flex min-w-0 flex-1 flex-wrap gap-1">
        {chips.map((chip) => {
          const icons = (
            <PresetIcons groups={chip.projectKeys.flatMap((key) => groupByKey.get(key) ?? [])} />
          );
          if (chip.id === renamingId) {
            return (
              <span
                key={chip.id}
                className={cn(CHIP_CLASS_NAME, "bg-sidebar-row-active text-sidebar-foreground")}
              >
                {icons}
                <input
                  aria-label={gt`Grid preset name`}
                  dir={textDirection(chip.name) ?? "auto"}
                  defaultValue={chip.name}
                  ref={(element) => {
                    element?.focus();
                    element?.select();
                  }}
                  onBlur={(event) => commitRename(chip, event.currentTarget.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") {
                      event.currentTarget.value = chip.name;
                      event.currentTarget.blur();
                    }
                  }}
                  className="w-32 min-w-0 rounded-sm bg-background px-1 outline-none ring-1 ring-inset ring-ring"
                />
              </span>
            );
          }
          const open = chip.isActive && props.gridActive;
          return (
            <SharedTooltipTrigger
              key={chip.id}
              label={chip.name}
              render={
                <button
                  type="button"
                  aria-pressed={open}
                  onClick={(event) => {
                    // The second click of a double-click renames, so it must not close the grid again.
                    if (event.detail > 1) return;
                    if (chip.isActive) toggleSessionGrid(router);
                    else activatePreset(router, chip.id);
                  }}
                  onDoubleClick={() => setRenamingId(chip.id)}
                  onContextMenu={(event) => openMenu(chip, event)}
                  className={cn(
                    CHIP_CLASS_NAME,
                    "cursor-pointer outline-none transition-transform duration-150 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    open
                      ? "bg-sidebar-row-active text-sidebar-foreground"
                      : chip.isActive
                        ? "text-sidebar-foreground ring-1 ring-inset ring-sidebar-border hover:bg-sidebar-row-hover"
                        : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                />
              }
            >
              {icons}
              <span className="max-w-48 truncate" dir={textDirection(chip.name)}>
                {chip.name}
              </span>
            </SharedTooltipTrigger>
          );
        })}
      </div>
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={gt`New grid preset`}
            onClick={() =>
              activatePreset(router, useSessionGridStore.getState().createCustomPreset())
            }
          />
        }
        label={gt`New grid preset`}
      >
        <PlusIcon aria-hidden />
      </SharedTooltipTrigger>
    </div>
  );
}
