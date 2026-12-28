// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { ChevronDownIcon } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";

import { RelativeTime } from "../RelativeTime";
import type { InboxPromptHistory } from "./inboxPrompts";

const SPRING = "cubic-bezier(0.34, 1.45, 0.64, 1)";
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_IN = "cubic-bezier(0.55, 0, 1, 0.45)";
const OPEN_MS = 420;
const ITEM_MS = 320;
const ITEM_STAGGER_MS = 35;
const CLOSE_MS = 150;
const REDUCED_MS = 120;

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The user's last prompt in a gray box. A click opens a panel over the card with the first
 * prompt and the most recent ones in full; nothing below the box moves.
 */
export function InboxPromptBox(props: { readonly history: InboxPromptHistory }) {
  const { prompts, skipped } = props.history;
  const latest = prompts.at(-1);
  const [shown, setShown] = useState(false);
  const closing = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = () => {
    const panel = panelRef.current;
    if (panel === null || closing.current) return;
    closing.current = true;
    const animation = panel.animate(
      reducedMotion()
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { opacity: 1, transform: "none" },
            { opacity: 0, transform: "translateY(-4px) scale(0.98)" },
          ],
      { duration: reducedMotion() ? REDUCED_MS : CLOSE_MS, easing: EASE_IN, fill: "forwards" },
    );
    const finish = () => {
      closing.current = false;
      setShown(false);
    };
    void animation.finished.then(finish, finish);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the opening spring on the panel before the browser paints it
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!shown || panel === null) return;
    if (reducedMotion()) {
      panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: REDUCED_MS });
      return;
    }
    panel.animate(
      [
        { opacity: 0, transform: "translateY(-8px) scale(0.97)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: OPEN_MS, easing: SPRING },
    );
    [...panel.querySelectorAll("[data-prompt-item]")].forEach((item, index) => {
      item.animate(
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: ITEM_MS,
          delay: 60 + index * ITEM_STAGGER_MS,
          easing: EASE_OUT,
          fill: "backwards",
        },
      );
    });
  }, [shown]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Esc and clicks outside while the panel is open, which happen outside React
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  });

  if (latest === undefined) return null;
  return (
    <div ref={rootRef} className="relative z-30 shrink-0">
      <button
        type="button"
        aria-expanded={shown}
        aria-label="Your prompts"
        onClick={() => (shown ? close() : setShown(true))}
        className="group flex w-full min-w-0 items-start gap-2 rounded-lg bg-muted/70 px-3 py-2 text-left text-sm text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="line-clamp-2 min-w-0 flex-1 break-words whitespace-pre-wrap">
          {latest.text}
        </span>
        <ChevronDownIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 transition-transform duration-200 group-aria-expanded:rotate-180"
        />
      </button>
      {shown ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Your prompts in this thread"
          className="absolute inset-x-0 top-full mt-2 flex max-h-96 origin-top flex-col overflow-y-auto rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-xl shadow-black/20"
        >
          {prompts.map((prompt, index) => (
            <Fragment key={prompt.id}>
              {index === 1 && skipped > 0 ? (
                <p
                  data-prompt-item
                  className="px-3 py-1.5 text-center text-xs text-muted-foreground"
                >
                  {skipped === 1
                    ? "1 earlier prompt not shown"
                    : `${skipped} earlier prompts not shown`}
                </p>
              ) : index > 0 ? (
                <div aria-hidden className="mx-3 border-t" />
              ) : null}
              <section data-prompt-item className="flex flex-col gap-1 rounded-lg px-3 py-2.5">
                <header className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{prompt.label}</span>
                  <span className="tabular-nums">
                    <RelativeTime timestamp={prompt.createdAt} />
                  </span>
                </header>
                <p className="text-sm break-words whitespace-pre-wrap">{prompt.text}</p>
              </section>
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
}
