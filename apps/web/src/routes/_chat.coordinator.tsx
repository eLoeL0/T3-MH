import { createFileRoute } from "@tanstack/react-router";

import { CoordinatorPage } from "../components/coordinator/CoordinatorPage";

export interface CoordinatorSearch {
  /** The card to open: `${environmentId}:${threadId}`. */
  readonly thread?: string | undefined;
}

export const Route = createFileRoute("/_chat/coordinator")({
  validateSearch: (raw: Record<string, unknown>): CoordinatorSearch =>
    typeof raw.thread === "string" && raw.thread ? { thread: raw.thread.slice(0, 400) } : {},
  component: CoordinatorPage,
});
