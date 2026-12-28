import { replyView } from "@t3tools/shared/replyTags";
import { create } from "zustand";

interface ReplyDetailStore {
  /**
   * Replies the reader toggled, by message id, until the window closes. A reply without an entry
   * is plain short Markdown; `false` keeps the marked tree its first toggle mounted.
   */
  readonly openById: Readonly<Record<string, boolean>>;
  readonly setOpen: (messageId: string, open: boolean) => void;
}

export const useReplyDetailStore = create<ReplyDetailStore>((set) => ({
  openById: {},
  setOpen: (messageId, open) =>
    set((state) => ({ openById: { ...state.openById, [messageId]: open } })),
}));

/** What Read Aloud says for a reply: the view on screen, before and after a toggle. */
export function spokenReplyText(text: string, open: boolean | undefined): string {
  return replyView(text, open ? "long" : "short");
}
