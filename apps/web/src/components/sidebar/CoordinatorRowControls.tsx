// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useLocation } from "@tanstack/react-router";
import { NetworkIcon, PlusIcon } from "lucide-react";
import type { SyntheticEvent } from "react";

import { cn } from "~/lib/utils";

import type { SidebarThreadSummary } from "../../types";
import { useCoordinatorMapControl, useIsOnMap } from "../coordinator/useCoordinatorMap";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { canGoOnMap } from "./coordinatorRow.logic";

const stopRowPropagation = (event: SyntheticEvent) => event.stopPropagation();

function useRowOnMap(thread: SidebarThreadSummary) {
  const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const { supported, change } = useCoordinatorMapControl();
  const onMap = useIsOnMap(threadKey);
  const mapOpen = useLocation({ select: (location) => location.pathname === "/coordinator" });
  return {
    onMap,
    mapOpen,
    canGive: supported && !onMap && canGoOnMap(thread),
    give: () => change({ type: "add", keys: [threadKey] }),
  };
}

function GiveButton(props: { readonly onGive: () => void; readonly className: string }) {
  return (
    <SharedTooltipTrigger
      side="right"
      label="Give it to the coordinator"
      render={
        <button
          type="button"
          aria-label="Give it to the coordinator"
          onPointerDown={stopRowPropagation}
          onKeyDown={stopRowPropagation}
          onDoubleClick={stopRowPropagation}
          onClick={(event) => {
            event.stopPropagation();
            props.onGive();
          }}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md bg-transparent text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            props.className,
          )}
        />
      }
    >
      <PlusIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

/** Always on the row: the mark of a thread on the map, or the plus while the map is open. */
export function CoordinatorRowMark({ thread }: { readonly thread: SidebarThreadSummary }) {
  const { onMap, mapOpen, canGive, give } = useRowOnMap(thread);
  if (onMap) {
    return (
      <NetworkIcon
        role="img"
        aria-label="With the coordinator"
        className="size-4 shrink-0 text-foreground/90"
      />
    );
  }
  return canGive && mapOpen ? <GiveButton onGive={give} className="-mx-0.5 size-5" /> : null;
}

/** The plus among the row's hover controls. While the map is open, the mark's place has it. */
export function CoordinatorRowButton({ thread }: { readonly thread: SidebarThreadSummary }) {
  const { mapOpen, canGive, give } = useRowOnMap(thread);
  return canGive && !mapOpen ? <GiveButton onGive={give} className="px-1.5" /> : null;
}
