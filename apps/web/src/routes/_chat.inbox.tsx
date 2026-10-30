import type { InboxTab } from "@t3tools/client-runtime/state/inbox";
import { createFileRoute } from "@tanstack/react-router";

import { InboxPage } from "../components/inbox/InboxPage";

export interface InboxSearch {
  readonly tab?: InboxTab | undefined;
  readonly thread?: string | undefined;
  readonly new?: boolean | undefined;
}

const INBOX_TABS: ReadonlyArray<InboxTab> = ["needs-you", "in-progress", "later", "done"];

export const Route = createFileRoute("/_chat/inbox")({
  validateSearch: (raw: Record<string, unknown>): InboxSearch => ({
    ...(INBOX_TABS.includes(raw.tab as InboxTab) ? { tab: raw.tab as InboxTab } : {}),
    ...(typeof raw.thread === "string" && raw.thread ? { thread: raw.thread.slice(0, 400) } : {}),
    ...(raw.new === true || raw.new === "true" ? { new: true } : {}),
  }),
  component: InboxPage,
});
