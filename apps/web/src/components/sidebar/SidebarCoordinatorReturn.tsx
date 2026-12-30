// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { cn } from "~/lib/utils";

import { useCoordinatorUi } from "../coordinator/coordinatorUi";

/** Covers the list while a card of the map is in the hand: letting go here takes it off the map. */
export function SidebarCoordinatorReturn() {
  const carried = useCoordinatorUi((state) => state.carry !== null);
  const over = useCoordinatorUi((state) => state.carry?.over === true);
  if (!carried) return null;
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-1.5 z-30 flex items-center justify-center rounded-lg border-2 border-dashed transition-colors duration-150 motion-reduce:transition-none",
        over ? "border-primary bg-primary/8" : "border-foreground/24",
      )}
    >
      <span className="rounded-md bg-popover px-3 py-1.5 text-center text-sm font-medium text-foreground shadow-lg">
        {over ? "Let go to take it back" : "Drop here to take it back"}
      </span>
    </div>
  );
}
