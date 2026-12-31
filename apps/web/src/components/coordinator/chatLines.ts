import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { readCoordinatorMessage } from "@t3tools/shared/coordinator";

const MOST_MESSAGES = 10;

export interface ChatLine {
  /** Of the message, for what the user said. */
  readonly id: string;
  /** The user said it. */
  readonly mine: boolean;
  readonly text: string;
  /** The session that the user's words were for. */
  readonly to: string | null;
  readonly pictures: ReadonlyArray<ChatAttachment>;
}

/** The newest messages, each with the last thing that the coordinator said to it. */
export function chatLines(items: ReadonlyArray<OrchestrationV2TurnItem>): ReadonlyArray<ChatLine> {
  const lines: ChatLine[] = [];
  for (const item of items) {
    if (item.type === "user_message" && item.createdBy === "user") {
      const { text, about } = readCoordinatorMessage(item);
      lines.push({
        id: item.messageId,
        mine: true,
        text,
        to: about?.title ?? null,
        pictures: item.attachments.filter(({ type }) => type === "image"),
      });
    } else if (item.type === "assistant_message" && item.text.trim() !== "") {
      if (lines.at(-1)?.mine === false) lines.pop();
      lines.push({ id: item.id, mine: false, text: item.text, to: null, pictures: [] });
    }
  }
  const from = lines.findLastIndex(
    (_, index) => lines.slice(index).filter((line) => line.mine).length === MOST_MESSAGES,
  );
  return lines.slice(Math.max(0, from));
}
