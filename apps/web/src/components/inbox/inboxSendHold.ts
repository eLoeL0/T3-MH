import { toastManager } from "../ui/toast";

const INBOX_SEND_HOLD_MS = 3_000;

interface HeldSend {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly toastId: string;
}

// Module scope on purpose: a held send still goes out after the user leaves the Inbox.
const heldSends: HeldSend[] = [];

function release(entry: HeldSend): boolean {
  const index = heldSends.indexOf(entry);
  if (index === -1) return false;
  heldSends.splice(index, 1);
  clearTimeout(entry.timer);
  toastManager.close(entry.toastId);
  return true;
}

/** Sends after a short hold, so a wrong key can still be taken back with Undo or Z. */
export function holdInboxSend(input: { readonly label: string; readonly send: () => void }): void {
  let entry: HeldSend | null = null;
  const toastId = toastManager.add({
    type: "info",
    title: `Sending “${input.label}”`,
    timeout: INBOX_SEND_HOLD_MS,
    actionProps: {
      children: "Undo",
      onClick: () => {
        if (entry !== null) release(entry);
      },
    },
  });
  const timer = setTimeout(() => {
    if (entry !== null && release(entry)) input.send();
  }, INBOX_SEND_HOLD_MS);
  entry = { timer, toastId };
  heldSends.push(entry);
}

/** Cancels the newest send that is still on hold. */
export function cancelLatestInboxSend(): boolean {
  const entry = heldSends.at(-1);
  return entry === undefined ? false : release(entry);
}
