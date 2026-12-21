import { flushSync } from "react-dom";

const SHELF_MOTION = { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" } as const;

type Shelf = "snoozed" | "settled";

const shelfRows = (list: HTMLElement, shelf: Shelf) =>
  Array.from(list.querySelectorAll<HTMLElement>(`:scope > li[data-sidebar-section="${shelf}"]`));

const reducesMotion = (list: HTMLElement) =>
  list.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches ?? true;

const grow = (height: number) => [
  { height: "0px", opacity: 0, overflow: "hidden" },
  { height: `${height}px`, opacity: 1, overflow: "hidden" },
];

const closing = new WeakMap<HTMLElement, Animation[]>();

/**
 * Opens or closes a shelf with its rows growing from, or shrinking to, nothing. Rows grow
 * together, so the header and everything above slide as one block. Closing keeps the rows
 * mounted until they have shrunk, then hides them.
 */
export function toggleShelfWithMotion(input: {
  list: HTMLElement | null;
  shelf: Shelf;
  expanded: boolean;
  toggle: () => void;
}) {
  const { list, shelf, expanded, toggle } = input;
  if (!list || reducesMotion(list)) {
    toggle();
    return;
  }
  const pending = closing.get(list);
  if (pending) {
    // A second click while closing reopens the rows from where they are.
    closing.delete(list);
    for (const animation of pending) animation.reverse();
    return;
  }
  if (!expanded) {
    flushSync(toggle);
    for (const row of shelfRows(list, shelf)) {
      row.animate(grow(row.getBoundingClientRect().height), SHELF_MOTION);
    }
    return;
  }
  const rows = shelfRows(list, shelf);
  if (rows.length === 0) {
    toggle();
    return;
  }
  const animations = rows.map((row) =>
    row.animate(grow(row.getBoundingClientRect().height).reverse(), {
      ...SHELF_MOTION,
      fill: "forwards",
    }),
  );
  closing.set(list, animations);
  void Promise.all(animations.map((animation) => animation.finished)).then(
    () => {
      // A close reversed by a second click ends back open: only its animations need clearing.
      if (closing.get(list) === animations) {
        closing.delete(list);
        flushSync(toggle);
      }
      for (const animation of animations) animation.cancel();
    },
    // A cancelled close leaves the shelf open.
    () => undefined,
  );
}
