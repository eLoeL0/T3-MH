import type { ProjectIconColor } from "@t3tools/contracts";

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
        left: "calc(2px - var(--sidebar-content-inset))",
        // -1px bridges the list's gap-px so adjacent rails touch.
        top: props.above === null ? "2px" : "-1px",
        bottom: props.below === null ? "2px" : "0",
        background: `linear-gradient(in oklab to bottom, ${junctionColor(props.above, props.color)} 0, ${own} 12px, ${own} calc(100% - 12px), ${junctionColor(props.below, props.color)} 100%)`,
      }}
    />
  );
}
