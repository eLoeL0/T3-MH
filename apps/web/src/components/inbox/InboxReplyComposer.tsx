import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type { ChatAttachment, OrchestrationMessageContext } from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Textarea } from "../ui/textarea";

/**
 * What a reply sends: the text, and the context records and attachments the composer added.
 * The card adds the Inbox brief to the context, then holds the send for its undo window.
 */
export interface InboxReplyMessage {
  readonly text: string;
  readonly context: OrchestrationMessageContext | null;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}

/** The reply box of an Inbox card. `Enter` sends, `Shift+Enter` starts a new line, `Esc` cancels. */
export function InboxReplyComposer(props: {
  readonly thread: InboxRow["thread"];
  readonly onSend: (message: InboxReplyMessage) => void;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const send = () => {
    if (text.trim().length > 0) props.onSend({ text: text.trim(), context: null, attachments: [] });
  };
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        autoFocus
        aria-label="Reply"
        placeholder="Reply…"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            send();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
      />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={text.trim().length === 0} onClick={send}>
          Send
          <Kbd>↵</Kbd>
        </Button>
        <Button size="sm" variant="ghost" onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
