// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useSyncExternalStore } from "react";

import { anchoredToastManager, toastManager } from "../ui/toast";

const INBOX_SEND_HOLD_MS = 3_000;

/** A longer hold than the usual one, for an answer that nobody can take back once it is out. */
export interface InboxSendHold {
  readonly ms: number;
  /** The time for Undo is over, and the answer goes out now. */
  readonly onSending: () => void;
}

interface HeldSend {
  readonly key: string;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly toastId: string;
  readonly toasts: typeof toastManager | typeof anchoredToastManager;
  readonly onUndo: () => void;
}

// Module scope on purpose: a held send still goes out after the user leaves the Inbox.
const heldSends: HeldSend[] = [];
// A sent row stays hidden until its send settles, so it does not flash back before the
// server moves it out of Needs you.
const sendingKeys = new Map<string, number>();
const listeners = new Set<() => void>();
let heldKeys: ReadonlySet<string> = new Set();

function publish() {
  heldKeys = new Set([...heldSends.map((entry) => entry.key), ...sendingKeys.keys()]);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function release(entry: HeldSend): boolean {
  const index = heldSends.indexOf(entry);
  if (index === -1) return false;
  heldSends.splice(index, 1);
  clearTimeout(entry.timer);
  entry.toasts.close(entry.toastId);
  return true;
}

function cancel(entry: HeldSend): boolean {
  if (!release(entry)) return false;
  publish();
  entry.onUndo();
  return true;
}

function markSending(key: string, sending: boolean) {
  const count = (sendingKeys.get(key) ?? 0) + (sending ? 1 : -1);
  if (count > 0) sendingKeys.set(key, count);
  else sendingKeys.delete(key);
}

/** Keeps the row `key` in `useHeldInboxKeys()` until the server has answered. */
export function whileInboxSends<T>(key: string, sending: Promise<T>): Promise<T> {
  markSending(key, true);
  publish();
  return sending.finally(() => {
    markSending(key, false);
    publish();
  });
}

/** The free corner under the card's side panel, when the deck shows one. */
function inboxToastCorner(): HTMLElement | null {
  const anchor = document.querySelector<HTMLElement>("[data-inbox-toast-corner]");
  return anchor !== null && anchor.getClientRects().length > 0 ? anchor : null;
}

/**
 * Sends after a short hold, so a wrong key can still be taken back with Undo or Z. The row
 * `key` is in `useHeldInboxKeys()` until the send settles or is cancelled.
 */
export function holdInboxSend(input: {
  readonly label: string;
  readonly key: string;
  readonly send: () => Promise<void>;
  readonly onUndo: () => void;
  readonly hold?: InboxSendHold | undefined;
}): void {
  const holdMs = input.hold?.ms ?? INBOX_SEND_HOLD_MS;
  let entry: HeldSend | null = null;
  const toast = {
    type: "info",
    title: input.label,
    timeout: holdMs,
    actionProps: {
      children: "Undo",
      onClick: () => {
        if (entry !== null) cancel(entry);
      },
    },
  } as const;
  const corner = inboxToastCorner();
  const toasts = corner === null ? toastManager : anchoredToastManager;
  const toastId =
    corner === null
      ? toastManager.add(toast)
      : anchoredToastManager.add({
          ...toast,
          data: { fitAnchor: true },
          positionerProps: { anchor: corner, side: "bottom", align: "end", sideOffset: 4 },
        });
  const timer = setTimeout(() => {
    if (entry === null || !release(entry)) return;
    void whileInboxSends(input.key, input.send());
    input.hold?.onSending();
  }, holdMs);
  entry = { key: input.key, timer, toastId, toasts, onUndo: input.onUndo };
  heldSends.push(entry);
  publish();
}

/** Cancels the newest send that is still on hold, and returns its row key. */
export function cancelLatestInboxSend(): string | null {
  const entry = heldSends.at(-1);
  return entry !== undefined && cancel(entry) ? entry.key : null;
}

/** Row keys whose send is on hold or still going out. */
export function useHeldInboxKeys(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => heldKeys);
}
