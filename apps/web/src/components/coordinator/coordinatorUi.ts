import { create } from "zustand";

import type { ReplyDraft } from "../inbox/InboxReplyComposer";
import type { PutOff } from "./mapModel";

export interface CoordinatorCarry {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  /** The pointer is over the sidebar, so letting go takes the session off the map. */
  readonly over: boolean;
}

/** A message to a session that is not sent yet. */
interface MessageDraft extends ReplyDraft {
  /** How often a message came back here unsent, so its box shows the words again. */
  readonly returned: number;
}

interface CoordinatorUiState {
  /** What the page shows: the map, or what the sessions changed. */
  readonly pane: "map" | "changes";
  /** The box whose bubble is open: a thread key, or `@coord`. */
  readonly open: string | null;
  /** The bubble shows the session itself, not its question. */
  readonly about: boolean;
  /** Questions the user put to the end of the line, oldest first. */
  readonly later: ReadonlyArray<PutOff>;
  /**
   * What the user wrote but did not send, by session. A session with an empty text has the focus
   * in its field, so the user is about to write.
   */
  readonly words: Readonly<Record<string, string>>;
  /** What stands in the message box of a session, by session. */
  readonly drafts: Readonly<Record<string, MessageDraft>>;
  /** When the last answer went out, so the map goes on to the next question by itself. */
  readonly answeredAt: number | null;
  /** A card of the map in the hand, outside the map. */
  readonly carry: CoordinatorCarry | null;
}

/** What the map and the sidebar share while the map is open. Nothing here is saved. */
export const useCoordinatorUi = create<CoordinatorUiState>(() => ({
  pane: "map",
  open: null,
  about: false,
  later: [],
  words: {},
  drafts: {},
  answeredAt: null,
  carry: null,
}));

/** Null when there is nothing to keep. */
export const setWords = (key: string, text: string | null) =>
  useCoordinatorUi.setState(({ words: { [key]: _, ...others } }) => ({
    words: text === null ? others : { ...others, [key]: text },
  }));

export const readDraft = (key: string): ReplyDraft | null =>
  useCoordinatorUi.getState().drafts[key] ?? null;

export const setDraft = (key: string, draft: ReplyDraft | null) =>
  useCoordinatorUi.setState(({ open, about, drafts: { [key]: before, ...others } }) => {
    const returned = before?.returned ?? 0;
    if (draft === null && returned === 0) return { drafts: others };
    const next = draft ?? { text: "", images: [] };
    return {
      drafts: { ...others, [key]: { ...next, returned } },
      // A question that comes up must not take the box away from a user who writes.
      about: about || (draft !== null && open === key),
    };
  });

/** The message did not leave, so its words stand in the box again, before newer ones. */
export const returnDraft = (key: string, draft: ReplyDraft) =>
  useCoordinatorUi.setState(({ drafts }) => {
    const newer = drafts[key];
    return {
      drafts: {
        ...drafts,
        [key]: {
          text: [draft.text, newer?.text ?? ""].filter((text) => text.trim() !== "").join("\n\n"),
          images: [...draft.images, ...(newer?.images ?? [])],
          returned: (newer?.returned ?? 0) + 1,
        },
      },
    };
  });
