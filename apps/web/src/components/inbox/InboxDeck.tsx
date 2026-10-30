import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { cn } from "../../lib/utils";
import { InboxCardNav, type InboxOutcome } from "./InboxCard";
import { COMBO_WINDOW_MS, type InboxCombo } from "./inboxProgress";

/** Motion the page asks of the deck. Each call comes before the top card changes. */
export interface InboxDeckHandle {
  /** The top card was answered: stamp it and send it off the side. The next card grows up. */
  leave: (outcome: InboxOutcome) => void;
  /** J/K or the arrows: a short slide with a crossfade. */
  browse: (delta: 1 | -1) => void;
  /** Undo: the card comes back on top from the side that it left. */
  enter: (outcome: InboxOutcome | null) => void;
}

type Intent =
  | { readonly kind: "promote" }
  | { readonly kind: "browse"; readonly delta: 1 | -1 }
  | { readonly kind: "enter"; readonly side: 1 | -1 };

const SPRING = "cubic-bezier(0.34, 1.45, 0.64, 1)";
const EASE_IN = "cubic-bezier(0.55, 0, 1, 0.45)";
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const STAMP_MS = 120;
const FLY_MS = 260;
const SPRING_MS = 400;
const BROWSE_MS = 180;
const REDUCED_MS = 120;

const STAMPS: Record<InboxOutcome, { readonly label: string; readonly tone: string }> = {
  sent: { label: "Sent", tone: "border-success text-success-foreground" },
  merged: { label: "Merged", tone: "border-success text-success-foreground" },
  done: { label: "Done", tone: "border-success text-success-foreground" },
  approved: { label: "Approved", tone: "border-success text-success-foreground" },
  later: { label: "Later", tone: "border-warning text-warning-foreground" },
  declined: { label: "Declined", tone: "border-destructive text-destructive-foreground" },
};
const STAMP_CLASS =
  "pointer-events-none absolute top-8 right-8 z-10 rotate-[-8deg] rounded-lg border-2 bg-background/85 px-3 py-1 text-lg font-bold tracking-wider uppercase shadow-sm";

const BURST = Array.from({ length: 12 }, (_, index) => index);

const sideOf = (outcome: InboxOutcome | null): 1 | -1 => (outcome === "later" ? -1 : 1);
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** An inert copy of the top card, laid over it so it can leave while the next card takes its place. */
function ghostOf(slot: HTMLElement, layer: HTMLElement): HTMLElement {
  const ghost = slot.cloneNode(true) as HTMLElement;
  for (const node of ghost.querySelectorAll("[id]")) node.removeAttribute("id");
  ghost.inert = true;
  const from = slot.getBoundingClientRect();
  const base = layer.getBoundingClientRect();
  Object.assign(ghost.style, {
    position: "absolute",
    left: `${from.left - base.left}px`,
    top: `${from.top - base.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    // The card's own fill is see-through; without a solid backing the next card's text shows through.
    background: "var(--background)",
    borderRadius: "1rem",
  });
  layer.append(ghost);
  // A clone starts scrolled to the top; keep the message where the user left it.
  const sources = slot.querySelectorAll("[data-inbox-scroll]");
  ghost.querySelectorAll("[data-inbox-scroll]").forEach((node, index) => {
    node.scrollTop = sources[index]?.scrollTop ?? 0;
  });
  return ghost;
}

function removeWhenDone(ghost: HTMLElement, animation: Animation) {
  void animation.finished.then(
    () => ghost.remove(),
    () => ghost.remove(),
  );
}

function animateIn(slot: HTMLElement, peeks: HTMLElement | null, intent: Intent) {
  if (reducedMotion()) {
    slot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: REDUCED_MS });
    return;
  }
  switch (intent.kind) {
    case "promote": {
      slot.animate(
        [
          { transform: "translateY(28px) scale(0.96)", transformOrigin: "50% 100%" },
          { transform: "none", transformOrigin: "50% 100%" },
        ],
        { duration: SPRING_MS, easing: SPRING },
      );
      for (const child of slot.firstElementChild?.children ?? []) {
        child.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 220,
          delay: 80,
          easing: EASE_OUT,
          fill: "backwards",
        });
      }
      for (const peek of peeks?.children ?? []) {
        peek.animate([{ transform: "translateY(8px) scale(0.96)" }, { transform: "none" }], {
          duration: SPRING_MS,
          easing: SPRING,
        });
      }
      return;
    }
    case "browse":
      slot.animate(
        [
          { transform: `translateY(${intent.delta * 16}px)`, opacity: 0 },
          { transform: "none", opacity: 1 },
        ],
        { duration: BROWSE_MS, easing: EASE_OUT },
      );
      return;
    case "enter":
      slot.animate(
        [
          {
            transform: `translateX(${intent.side * 110}%) rotate(${intent.side * 5}deg)`,
            opacity: 0,
          },
          { transform: "none", opacity: 1 },
        ],
        { duration: SPRING_MS, easing: SPRING },
      );
  }
}

/**
 * Needs you as a stack of cards: the top card fills the area, the next one peeks out below it
 * with its title, and the one after shows as an edge. `children` is the top card, or the
 * inbox-zero screen when no card is left.
 */
export function InboxDeck({
  ref,
  ...props
}: {
  readonly ref: Ref<InboxDeckHandle>;
  readonly rows: ReadonlyArray<InboxRow>;
  readonly index: number;
  readonly onMove: (delta: 1 | -1) => void;
  readonly cleared: number;
  readonly combo: InboxCombo | null;
  readonly children: ReactNode;
}) {
  const { rows, index } = props;
  const layerRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const peeksRef = useRef<HTMLDivElement>(null);
  const intent = useRef<Intent | null>(null);
  const topKey = rows[index]?.key ?? null;
  // The cards after the top, then the ones before it: the order in which they come up.
  const peeks = [...rows.slice(index + 1), ...rows.slice(0, Math.max(index, 0)).reverse()].slice(
    0,
    2,
  );

  useImperativeHandle(ref, () => ({
    leave: (outcome) => {
      const slot = slotRef.current;
      const layer = layerRef.current;
      intent.current = { kind: "promote" };
      if (slot === null || layer === null) return;
      const ghost = ghostOf(slot, layer);
      const stamp = document.createElement("div");
      stamp.className = cn(STAMP_CLASS, STAMPS[outcome].tone);
      stamp.textContent = STAMPS[outcome].label;
      ghost.append(stamp);
      if (reducedMotion()) {
        removeWhenDone(
          ghost,
          ghost.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: REDUCED_MS,
            delay: STAMP_MS,
            fill: "forwards",
          }),
        );
        return;
      }
      stamp.animate(
        [
          { transform: "scale(1.3)", opacity: 0 },
          { transform: "scale(1)", opacity: 1 },
        ],
        { duration: STAMP_MS, easing: EASE_OUT },
      );
      const side = sideOf(outcome);
      removeWhenDone(
        ghost,
        ghost.animate(
          [
            { transform: "none", opacity: 1 },
            { opacity: 1, offset: 0.7 },
            { transform: `translateX(${side * 115}%) rotate(${side * 5}deg)`, opacity: 0 },
          ],
          { duration: FLY_MS, delay: STAMP_MS, easing: EASE_IN, fill: "forwards" },
        ),
      );
    },
    browse: (delta) => {
      const slot = slotRef.current;
      const layer = layerRef.current;
      intent.current = { kind: "browse", delta };
      if (slot === null || layer === null) return;
      const ghost = ghostOf(slot, layer);
      const shift = reducedMotion() ? 0 : -delta * 16;
      removeWhenDone(
        ghost,
        ghost.animate(
          [
            { transform: "none", opacity: 1 },
            { transform: `translateY(${shift}px)`, opacity: 0 },
          ],
          {
            duration: reducedMotion() ? REDUCED_MS : BROWSE_MS,
            easing: EASE_OUT,
            fill: "forwards",
          },
        ),
      );
    },
    enter: (outcome) => {
      intent.current = { kind: "enter", side: sideOf(outcome) };
    },
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the motion that the page asked for on the card that just came on top, before the browser paints it
  useLayoutEffect(() => {
    const next = intent.current;
    intent.current = null;
    const slot = slotRef.current;
    if (next !== null && slot !== null && topKey !== null) {
      animateIn(slot, peeksRef.current, next);
    }
  }, [topKey]);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {topKey === null ? (
        props.children
      ) : (
        <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col gap-2 px-4 pt-2 pb-3">
          <InboxCardNav
            back={null}
            position={{ index: Math.max(index, 0), count: rows.length }}
            onMove={props.onMove}
          >
            <InboxDeckProgress cleared={props.cleared} left={rows.length} combo={props.combo} />
          </InboxCardNav>
          <div className="flex min-h-0 flex-1 flex-col">
            <div ref={slotRef} className="relative z-20 flex min-h-0 flex-1 flex-col">
              {props.children}
            </div>
            <div ref={peeksRef} className="flex shrink-0 flex-col">
              {peeks[0] ? (
                <div className="relative z-10 -mt-4 flex h-11 origin-top scale-[0.96] items-end truncate rounded-b-2xl border border-t-0 bg-accent/40 px-5 pb-1.5 text-xs text-muted-foreground shadow-sm">
                  <span className="truncate">Next · {peeks[0].thread.title}</span>
                </div>
              ) : null}
              {peeks[1] ? (
                <div
                  aria-hidden
                  className="relative z-0 -mt-4 h-6 origin-top scale-[0.92] rounded-b-2xl border border-t-0 bg-accent/25"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
      <div ref={layerRef} aria-hidden className="pointer-events-none absolute inset-0 z-30" />
    </div>
  );
}

/** Pops `ref`'s element (scale 1.15 → 1) each time `value` goes up. */
function usePopOnRise(value: number) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a one-shot animation when the number rises; no React state changes
  useEffect(() => {
    if (value > last.current && !reducedMotion()) {
      ref.current?.animate([{ transform: "scale(1.15)" }, { transform: "scale(1)" }], {
        duration: 220,
        easing: EASE_OUT,
      });
    }
    last.current = value;
  }, [value]);
  return ref;
}

function InboxDeckProgress(props: {
  readonly cleared: number;
  readonly left: number;
  readonly combo: InboxCombo | null;
}) {
  const { cleared, combo } = props;
  const total = cleared + props.left;
  const percent = total === 0 ? 0 : Math.round((cleared / total) * 100);
  const comboOver = useDeadlinePassed(combo === null ? null : combo.lastAt + COMBO_WINDOW_MS);
  const comboShown = combo !== null && combo.count >= 3;
  const clearedRef = usePopOnRise(cleared);
  const comboRef = usePopOnRise(comboShown ? combo.count : 0);
  return (
    <span className="flex shrink-0 items-center gap-2">
      {comboShown ? (
        <span
          ref={comboRef}
          aria-hidden={comboOver ? true : undefined}
          className={cn(
            "inline-block rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 font-medium text-foreground tabular-nums transition-opacity duration-700",
            comboOver && "opacity-0",
          )}
        >
          Combo ×{combo.count}
        </span>
      ) : null}
      <span ref={clearedRef} className="inline-block tabular-nums">
        {cleared} cleared today
      </span>
      <span
        role="progressbar"
        aria-label="Cleared today"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1 w-20 overflow-hidden rounded-full bg-accent"
      >
        <span
          className="block h-full rounded-full bg-success transition-[width] duration-300 ease-out"
          style={{ width: `${percent}%` }}
        />
      </span>
    </span>
  );
}

/** Needs you with no card left: a check that draws itself and a small burst. */
export function InboxZero(props: {
  readonly cleared: number;
  readonly streak: number;
  readonly note: string | null;
}) {
  const circleRef = useRef<SVGCircleElement>(null);
  const checkRef = useRef<SVGPathElement>(null);
  const burstRef = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the one-time check and burst when the screen mounts; no React state changes
  useEffect(() => {
    if (reducedMotion()) return;
    const draw = [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }];
    circleRef.current?.animate(draw, { duration: 320, easing: EASE_OUT, fill: "backwards" });
    checkRef.current?.animate(draw, {
      duration: 220,
      delay: 280,
      easing: EASE_OUT,
      fill: "backwards",
    });
    const pieces = [...(burstRef.current?.children ?? [])];
    pieces.forEach((piece, index) => {
      const angle = (index / pieces.length) * 2 * Math.PI;
      const distance = 44 + (index % 3) * 8;
      piece.animate(
        [
          { transform: "translate(0, 0) rotate(0deg) scale(1)", opacity: 1 },
          {
            transform: `translate(${Math.cos(angle) * distance}px, ${Math.sin(angle) * distance}px) rotate(${index % 2 === 0 ? 180 : -180}deg) scale(0.4)`,
            opacity: 0,
          },
        ],
        { duration: 600, delay: 420, easing: EASE_OUT },
      );
    });
  }, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <span className="relative mb-2 size-16">
        <svg
          viewBox="0 0 64 64"
          aria-hidden
          className="size-16 text-success"
          fill="none"
          stroke="currentColor"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle ref={circleRef} cx="32" cy="32" r="29" pathLength={1} strokeDasharray="1" />
          <path ref={checkRef} d="M20 33 l8 8 l16 -18" pathLength={1} strokeDasharray="1" />
        </svg>
        <span ref={burstRef} aria-hidden className="pointer-events-none absolute inset-0">
          {BURST.map((piece) => (
            <span
              key={piece}
              className="absolute top-1/2 left-1/2 -mt-[3px] -ml-[3px] size-1.5 rounded-xs bg-primary opacity-0"
            />
          ))}
        </span>
      </span>
      <h2 className="text-xl font-semibold tracking-tight text-foreground">Inbox zero</h2>
      <p className="text-sm text-muted-foreground">You cleared {props.cleared} today</p>
      {props.streak >= 2 ? (
        <p className="text-sm font-medium text-foreground">
          Inbox zero {props.streak} days in a row
        </p>
      ) : null}
      {props.note ? <p className="text-xs text-muted-foreground">{props.note}</p> : null}
    </div>
  );
}
