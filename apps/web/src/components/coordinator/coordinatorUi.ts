import { create } from "zustand";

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
  readonly later: ReadonlyArray<string>;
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
  answeredAt: null,
  carry: null,
}));
