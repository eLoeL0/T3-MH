import type { MessageId } from "@t3tools/contracts/baseSchemas";
import { ChevronDownIcon } from "lucide-react";
import { useGT } from "gt-react";
import { flushSync } from "react-dom";

import { cn } from "~/lib/utils";
import { usePanelAnimationSettings } from "../../panelAnimations";
import { Button } from "../ui/button";
import { playReplyDetail } from "./replyDetailAnimation";
import { useReplyDetailStore } from "./replyDetailStore";

/** Turns a reply with hidden detail into its full version in place, and back. */
export function ReplyDetailButton({
  messageId,
  onToggle,
}: {
  messageId: MessageId;
  /** Runs before the reply changes size, with the list row that holds it. */
  onToggle: (rowId: string) => void;
}) {
  const gt = useGT();
  const open = useReplyDetailStore((state) => state.openById[messageId] === true);
  const reduced = !usePanelAnimationSettings().active;

  const toggle = (ownerDocument: Document) => {
    const { openById, setOpen } = useReplyDetailStore.getState();
    const opening = openById[messageId] !== true;
    // The button can sit in another row than the reply, which may be scrolled out of the list.
    const root = [
      ...ownerDocument.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ]
      .find((element) => element.dataset.assistantCitationSource === messageId)
      ?.querySelector<HTMLElement>(".chat-markdown");
    const rowId = root?.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
    if (!root || rowId === undefined) {
      setOpen(messageId, opening);
      return;
    }
    // The tree with both views looks like the plain short reply until it opens.
    if (openById[messageId] === undefined) flushSync(() => setOpen(messageId, false));
    onToggle(rowId);
    playReplyDetail({
      root,
      scroller: root.closest<HTMLElement>(".messages-timeline-scroll") ?? ownerDocument.body,
      opening,
      reduced,
      flip: () => flushSync(() => setOpen(messageId, opening)),
    });
  };

  return (
    <Button
      type="button"
      size="xs-pill"
      variant="info-outline"
      aria-expanded={open}
      onClick={(event) => toggle(event.currentTarget.ownerDocument)}
    >
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "transition-transform duration-300 ease-out motion-reduce:transition-none",
          open && "rotate-180",
        )}
      />
      {open ? gt`Show less` : gt`Show more context`}
    </Button>
  );
}
