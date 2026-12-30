import type { SidebarThreadSummary } from "../../types";

/** The map leaves out settled threads, and draws a sub-agent below its session. */
export function canGoOnMap(thread: SidebarThreadSummary): boolean {
  return thread.settledOverride !== "settled" && thread.lineage.relationshipToParent !== "subagent";
}
