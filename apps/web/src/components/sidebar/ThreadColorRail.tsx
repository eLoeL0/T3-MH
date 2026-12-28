import type { ProjectIconColor } from "@t3tools/contracts/project";

import { cn } from "~/lib/utils";
import { threadColorCss } from "../../threadColorStore";

function junctionColor(neighbour: ProjectIconColor | null, color: ProjectIconColor): string {
  const own = threadColorCss(color);
  return neighbour !== null && neighbour !== color
    ? `color-mix(in oklab, ${threadColorCss(neighbour)}, ${own})`
    : own;
}

export function ThreadColorRail(props: {
  color: ProjectIconColor;
  above: ProjectIconColor | null;
  below: ProjectIconColor | null;
  // Rows in a project folder draw it over the folder's line instead of at the sidebar's edge.
  onFolderRail?: boolean;
  // Shelf rows reach the sidebar's edge themselves.
  bleeds?: boolean;
}) {
  const own = threadColorCss(props.color);
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute w-[3px]",
        props.above === null && "rounded-t-full",
        props.below === null && "rounded-b-full",
      )}
      style={{
        left: props.onFolderRail
          ? "calc(var(--sidebar-row-content-inset) + 8px - 1.5px)"
          : props.bleeds
            ? "2px"
            : "calc(2px - var(--sidebar-content-inset))",
        // -1px bridges the list's gap-px so adjacent rails touch. Folder rows already overlap it.
        top:
          props.above === null
            ? props.onFolderRail
              ? "3px"
              : "2px"
            : props.onFolderRail
              ? "0"
              : "-1px",
        bottom: props.below === null ? "2px" : "0",
        background: `linear-gradient(in oklab to bottom, ${junctionColor(props.above, props.color)} 0, ${own} 12px, ${own} calc(100% - 12px), ${junctionColor(props.below, props.color)} 100%)`,
      }}
    />
  );
}
