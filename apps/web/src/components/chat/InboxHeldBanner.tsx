// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";

import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { ThreadShell } from "../../types";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/**
 * A task filed through the Inbox that has not started: its first message waits in the queue, so
 * the composer must not start a run here. The banner offers to start it or to open the Inbox.
 */
export function useInboxHeldBanner(thread: ThreadShell | null) {
  const navigate = useNavigate();
  const startNow = useOrchestrationCommand(threadEnvironment.startInboxTaskNow, {
    reportFailure: false,
  });
  const retry = useOrchestrationCommand(threadEnvironment.retryInboxTask, {
    reportFailure: false,
  });
  const inbox = thread?.inbox;
  if (!thread || !inbox?.held) {
    return { inboxHeldBannerItem: null, inboxHeldSendBlockReason: null };
  }
  const { environmentId, id: threadId } = thread;
  const failed = inbox.holdError !== null;
  const start = async () => {
    const input = { environmentId, input: { threadId } };
    const result = await (failed ? retry(input) : startNow(input));
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failed ? "Could not retry the task" : "Could not start the task",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    }
  };
  const item: ComposerBannerStackItem = {
    id: `inbox-held:${environmentId}:${threadId}`,
    variant: failed ? "error" : "info",
    icon: <InboxIcon />,
    title: failed ? "This Inbox task could not start" : "Queued in the Inbox",
    description: failed
      ? inbox.holdError
      : inbox.startNow
        ? "Starting now."
        : "It starts when a slot is free.",
    actions: (
      <>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            void navigate({ to: "/inbox", search: { thread: `${environmentId}:${threadId}` } })
          }
        >
          Open Inbox
        </Button>
        {failed || !inbox.startNow ? (
          <Button size="xs" variant="ghost" onClick={() => void start()}>
            {failed ? "Try again" : "Start now"}
          </Button>
        ) : null}
      </>
    ),
  };
  return { inboxHeldBannerItem: item, inboxHeldSendBlockReason: "Queued in the Inbox" };
}
