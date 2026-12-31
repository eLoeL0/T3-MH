import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, type MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { create } from "zustand";

import type { ComposerImageAttachment } from "../../composerDraftStore";
import type { ReplyDraft } from "../inbox/InboxReplyComposer";
import type { PutOff } from "./mapModel";

export interface CoordinatorCarry {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  /** The pointer is over the sidebar, so letting go takes the session off the map. */
  readonly over: boolean;
}

/** What the coordinator said about an answer that it could not pass on. */
interface CoordinatorNote {
  /** The question that it is about: when that one came up. */
  readonly since: string | null;
  readonly text: string;
}

/** A message to a session that is not sent yet. */
interface MessageDraft extends ReplyDraft {
  /** How often a message came back here unsent, so its box shows the words again. */
  readonly returned: number;
}

/** What the user sent to the coordinator. */
interface ChatMessage extends ReplyDraft {
  readonly messageId: MessageId;
}

interface CoordinatorUiState {
  /** What the page shows: the map, what the sessions changed, or what was decided alone. */
  readonly pane: "map" | "changes" | "decided";
  /** The box whose bubble is open: a thread key, or `@coord`. */
  readonly open: string | null;
  /** The bubble shows the session itself, not its question. */
  readonly about: boolean;
  /** Questions the user put to the end of the line, oldest first. */
  readonly later: ReadonlyArray<PutOff>;
  /** What the user wrote to a session but did not send, by session. */
  readonly drafts: Readonly<Record<string, MessageDraft>>;
  /** By session. */
  readonly notes: Readonly<Record<string, CoordinatorNote>>;
  /** The chat with the coordinator is open. */
  readonly chat: boolean;
  /** What the user wrote to the coordinator but did not send. */
  readonly chatText: string;
  readonly chatImages: ReadonlyArray<ComposerImageAttachment>;
  /** What the user sent last, until the coordinator's own chat shows it. */
  readonly chatSends: ChatMessage | null;
  /** The model that the user chose before the coordinator got its first message. */
  readonly model: ModelSelection | null;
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
  drafts: {},
  notes: {},
  chat: false,
  chatText: "",
  chatImages: [],
  chatSends: null,
  model: null,
  answeredAt: null,
  carry: null,
}));

// A bubble takes the place of the chat.
useCoordinatorUi.subscribe((state, before) => {
  if (state.chat && state.open !== null && before.open === null) {
    useCoordinatorUi.setState({ chat: false });
  }
});

/** Stands for the coordinator's box where a thread is needed: its own may not exist yet. */
export const coordinatorBoxTarget = (environmentId: EnvironmentId) =>
  scopeThreadRef(environmentId, ThreadId.make("coordinator-box"));

export const readDraft = (key: string): ReplyDraft | null =>
  useCoordinatorUi.getState().drafts[key] ?? null;

export const setDraft = (key: string, draft: ReplyDraft | null) =>
  useCoordinatorUi.setState(({ drafts: { [key]: before, ...others } }) => {
    const returned = before?.returned ?? 0;
    if (draft === null && returned === 0) return { drafts: others };
    return { drafts: { ...others, [key]: { ...(draft ?? { text: "", images: [] }), returned } } };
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
