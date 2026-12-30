import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { registerInboxCommandRunner } from "../components/inbox/inboxCommandBus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { type CommandHandlers, registerCommands } from "./dispatcher";

const INBOX_PAGE_COMMANDS = [
  "inbox.next",
  "inbox.previous",
  "inbox.selectNext",
  "inbox.selectPrevious",
  "inbox.back",
  "inbox.done",
  "inbox.reply",
  "inbox.later",
  "inbox.ignore",
  "inbox.undo",
  "inbox.newTask",
  "inbox.openThread",
  "inbox.toggleDetails",
  "inbox.priority",
  "inbox.startNow",
  "inbox.priority.urgent",
  "inbox.priority.high",
  "inbox.priority.medium",
  "inbox.priority.low",
  "inbox.priority.none",
  "inbox.pick1",
  "inbox.pick2",
  "inbox.pick3",
  "inbox.pick4",
  "inbox.pick5",
  "inbox.pick6",
  "inbox.pick7",
  "inbox.pick8",
  "inbox.pick9",
] as const satisfies ReadonlyArray<KeybindingCommand>;

export type InboxPageCommand = (typeof INBOX_PAGE_COMMANDS)[number];

export interface InboxCommandInput {
  /** Enter (not O) ran the command: it opens the card, or sends the selected option. */
  readonly enter: boolean;
}

export type InboxCommandHandlers = Partial<
  Record<InboxPageCommand, (input: InboxCommandInput) => void>
>;

const REPEATABLE = new Set<InboxPageCommand>([
  "inbox.next",
  "inbox.previous",
  "inbox.selectNext",
  "inbox.selectPrevious",
]);
// Keys typed into a menu, dialog or popup belong to it, even when it is not a text field.
const POPUP_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot$="popup"]';
const CONTROL_SELECTOR = "button, a[href], [role='button'], [role='menuitem']";

/** Whether a plain key belongs to the page, not to a dialog, a menu or a focused control. */
export function claimsKey(event: KeyboardEvent): boolean {
  if (event.isComposing || isCommandPaletteOpen() || isModelPickerOpen()) return false;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(POPUP_SELECTOR)) return false;
  // Enter on a focused control presses it; Enter on a row opens its card.
  if (
    event.key === "Enter" &&
    target?.closest(CONTROL_SELECTOR) &&
    !target.closest("[data-inbox-row]")
  ) {
    return false;
  }
  return true;
}

/**
 * Inbox keys and palette actions, live while the Inbox page is mounted. Handlers are read when a
 * key is pressed, so the page registers once.
 */
export function installInboxCommands(
  readHandlers: () => InboxCommandHandlers,
  options: { readonly keybindings?: () => ResolvedKeybindingsConfig } = {},
): () => void {
  const commands: CommandHandlers = {};
  for (const command of INBOX_PAGE_COMMANDS) {
    commands[command] = (event) => {
      const handler = readHandlers()[command];
      if (handler === undefined) return false;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat && !REPEATABLE.has(command)) return;
      handler({ enter: event.key === "Enter" });
    };
  }
  const disposeKeys = registerCommands(commands, {
    ...options,
    when: claimsKey,
    context: () => ({ inboxPageOpen: true }),
  });
  const disposeRunner = registerInboxCommandRunner((command) => {
    const handler = readHandlers()[command as InboxPageCommand];
    if (handler === undefined) return false;
    handler({ enter: false });
    return true;
  });
  return () => {
    disposeKeys();
    disposeRunner();
  };
}
