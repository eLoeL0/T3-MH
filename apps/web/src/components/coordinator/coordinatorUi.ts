import { create } from "zustand";

import type { PutOff } from "./mapModel";

export interface CoordinatorCarry {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  /** The pointer is over the sidebar, so letting go takes the session off the map. */
  readonly over: boolean;
}

interface CoordinatorUiState {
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
  /** When the last answer went out, so the map goes on to the next question by itself. */
  readonly answeredAt: number | null;
  /** A card of the map in the hand, outside the map. */
  readonly carry: CoordinatorCarry | null;
}

/** What the map and the sidebar share while the map is open. Nothing here is saved. */
export const useCoordinatorUi = create<CoordinatorUiState>(() => ({
  open: null,
  about: false,
  later: [],
  words: {},
  answeredAt: null,
  carry: null,
}));

/** Null when there is nothing to keep. */
export const setWords = (key: string, text: string | null) =>
  useCoordinatorUi.setState(({ words: { [key]: _, ...others } }) => ({
    words: text === null ? others : { ...others, [key]: text },
  }));
