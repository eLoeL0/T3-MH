// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { INBOX_PRIORITIES, INBOX_PRIORITY_LABELS } from "@t3tools/shared/inbox";
import {
  CheckIcon,
  ClockIcon,
  EyeOffIcon,
  FlagIcon,
  FlagOffIcon,
  PlayIcon,
  ReplyIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { ITEM_ICON_CLASS } from "./CommandPalette.logic";

interface InboxPaletteAction {
  readonly command: KeybindingCommand;
  readonly title: string;
  readonly searchTerms: ReadonlyArray<string>;
  readonly icon: ReactNode;
}

/** Row actions on the open Inbox card; the page runs them through its command bus. */
export const INBOX_PALETTE_ACTIONS: ReadonlyArray<InboxPaletteAction> = [
  {
    command: "inbox.done",
    title: "Inbox: Mark done",
    searchTerms: ["done", "settle", "archive"],
    icon: <CheckIcon className={ITEM_ICON_CLASS} />,
  },
  {
    command: "inbox.reply",
    title: "Inbox: Reply",
    searchTerms: ["reply", "answer", "respond"],
    icon: <ReplyIcon className={ITEM_ICON_CLASS} />,
  },
  {
    command: "inbox.later",
    title: "Inbox: Later",
    searchTerms: ["later", "snooze"],
    icon: <ClockIcon className={ITEM_ICON_CLASS} />,
  },
  {
    command: "inbox.ignore",
    title: "Inbox: Ignore until the next reply",
    searchTerms: ["ignore", "hide", "mute"],
    icon: <EyeOffIcon className={ITEM_ICON_CLASS} />,
  },
  {
    command: "inbox.startNow",
    title: "Inbox: Start now",
    searchTerms: ["start", "run", "now", "queue"],
    icon: <PlayIcon className={ITEM_ICON_CLASS} />,
  },
  ...INBOX_PRIORITIES.map((priority) => ({
    command: `inbox.priority.${priority}` as const,
    title: `Inbox: Priority: ${INBOX_PRIORITY_LABELS[priority]}`,
    searchTerms: ["priority", priority],
    icon: <FlagIcon className={ITEM_ICON_CLASS} />,
  })),
  {
    command: "inbox.priority.none",
    title: "Inbox: Priority: None",
    searchTerms: ["priority", "none", "clear"],
    icon: <FlagOffIcon className={ITEM_ICON_CLASS} />,
  },
];
