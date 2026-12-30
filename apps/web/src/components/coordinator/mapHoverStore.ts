import type { PointerEvent } from "react";
import { create } from "zustand";

/** Which box or line of the map the pointer rests on. */
export interface MapHover {
  /** A card, or the lower end of a line: a session key, or `${sessionKey}/${sub or site key}`. */
  readonly id: string;
  /** `words` are the last words that went over a line. */
  readonly kind: "card" | "words" | "site";
  readonly rect: DOMRect;
}

const OPEN_MS = 480;
const CLOSE_MS = 160;
/** After a drop the pointer lies on the card. That is not a wish to read about it. */
const QUIET_MS = 400;

export const useMapHover = create<{ readonly card: MapHover | null }>(() => ({ card: null }));

let timer = 0;
let quietUntil = 0;

function later(card: MapHover | null, delay: number) {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => useMapHover.setState({ card }), delay);
}

export function closeHover() {
  window.clearTimeout(timer);
  if (useMapHover.getState().card !== null) useMapHover.setState({ card: null });
}

export function quietHover() {
  closeHover();
  quietUntil = performance.now() + QUIET_MS;
}

const isResting = (event: PointerEvent) =>
  event.pointerType === "mouse" && event.buttons === 0 && performance.now() > quietUntil;

export const leaveHover = () => later(null, CLOSE_MS);

export function hoverBox(event: PointerEvent, kind: MapHover["kind"], id: string) {
  if (!isResting(event)) return;
  later({ id, kind, rect: event.currentTarget.getBoundingClientRect() }, OPEN_MS);
}

/** On a line the card stands at the pointer. */
export function hoverLine(event: PointerEvent, id: string) {
  if (!isResting(event)) return;
  const rect = new DOMRect(event.clientX - 12, event.clientY - 8, 0, 20);
  later({ id, kind: "words", rect }, OPEN_MS);
}
