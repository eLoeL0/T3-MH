import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { useEffect, useState, type ReactNode } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { type InboxCommandHandlers, installInboxCommands } from "../../shortcuts/inboxCommands";
import { toastManager } from "../ui/toast";
import { InboxCard, type InboxCardModel, type InboxCardOption } from "./InboxCard";
import { InboxList } from "./InboxList";

interface CardUiState {
  readonly key: string | null;
  readonly replyOpen: boolean;
  readonly priorityMenuOpen: boolean;
  readonly laterMenuOpen: boolean;
  /** The option `↑`/`↓` selected. Nothing is selected when a card opens. */
  readonly highlighted: number | null;
}

const CLOSED: Omit<CardUiState, "key"> = {
  replyOpen: false,
  priorityMenuOpen: false,
  laterMenuOpen: false,
  highlighted: null,
};

/**
 * The Inbox main area: the list, or the card of the selected row in its place, and the keys that
 * work on them.
 */
export function InboxTriage(props: {
  readonly rows: ReadonlyArray<InboxRow>;
  readonly selectedKey: string | null;
  /** The selected row's model. The card shows only while `cardOpen`. */
  readonly card: InboxCardModel | null;
  readonly cardOpen: boolean;
  readonly tabLabel: string;
  readonly showUrgentHeading: boolean;
  readonly empty: ReactNode;
  readonly keybindings: ResolvedKeybindingsConfig;
  /** True for a moment after the card moved on by itself, so a number meant for it is ignored. */
  readonly numberGuarded: () => boolean;
  readonly onSelect: (key: string) => void;
  readonly onOpen: (key: string) => void;
  readonly onBack: () => void;
  readonly onUndo: () => void;
  readonly onNewTask: () => void;
  readonly onOpenThread: (row: InboxRow) => void;
}) {
  const { rows, card } = props;
  const cardOpen = props.cardOpen && card !== null;
  const cardKey = card?.row.key ?? null;
  const [storedUi, setStoredUi] = useState<CardUiState>({ key: cardKey, ...CLOSED });
  const ui = storedUi.key === cardKey ? storedUi : { key: cardKey, ...CLOSED };
  const setUi = (patch: Partial<Omit<CardUiState, "key">>) => setStoredUi({ ...ui, ...patch });
  const [detailsHidden, setDetailsHidden] = useState(false);
  const index = rows.findIndex((row) => row.key === props.selectedKey);

  const move = (delta: 1 | -1) => {
    const next = rows[index === -1 ? 0 : index + delta];
    if (next) props.onSelect(next.key);
  };
  const highlight = (delta: 1 | -1) => {
    const count = card?.options.length ?? 0;
    if (count === 0) return;
    const current = ui.highlighted;
    const next =
      current === null ? (delta === 1 ? 1 : count) : Math.min(Math.max(current + delta, 1), count);
    setUi({ highlighted: next });
  };
  const choose = (option: InboxCardOption) => {
    if (option.opensReply) {
      if (card?.reply.disabledReason === null) setUi({ replyOpen: true });
    } else {
      option.run();
    }
  };
  /** In the list, a key that needs the card opens it first, with that part open. */
  const openWith = (patch: Partial<Omit<CardUiState, "key">>) => {
    setUi(patch);
    if (!cardOpen && cardKey !== null) props.onOpen(cardKey);
  };
  const pick = (number: number) => () => {
    if (!cardOpen) return;
    const option = card.options[number - 1];
    if (option === undefined) return;
    if (props.numberGuarded()) {
      toastManager.add({ type: "info", title: "That number was for the thread you just left" });
      return;
    }
    choose(option);
  };
  const handlers: InboxCommandHandlers = {
    "inbox.next": () => move(1),
    "inbox.previous": () => move(-1),
    "inbox.selectNext": () => (cardOpen ? highlight(1) : move(1)),
    "inbox.selectPrevious": () => (cardOpen ? highlight(-1) : move(-1)),
    "inbox.pick1": pick(1),
    "inbox.pick2": pick(2),
    "inbox.pick3": pick(3),
    "inbox.pick4": pick(4),
    "inbox.pick5": pick(5),
    "inbox.pick6": pick(6),
    "inbox.pick7": pick(7),
    "inbox.pick8": pick(8),
    "inbox.pick9": pick(9),
    "inbox.done": () => {
      if (card?.done.disabledReason === null) card.done.run();
    },
    "inbox.reply": () => {
      if (card?.reply.disabledReason === null) openWith({ replyOpen: true });
    },
    "inbox.later": () => {
      if (card?.later.disabledReason === null) openWith({ laterMenuOpen: true });
    },
    "inbox.priority": () => {
      if (card) openWith({ priorityMenuOpen: true });
    },
    "inbox.priority.urgent": () => card?.setPriority("urgent"),
    "inbox.priority.high": () => card?.setPriority("high"),
    "inbox.priority.medium": () => card?.setPriority("medium"),
    "inbox.priority.low": () => card?.setPriority("low"),
    "inbox.priority.none": () => card?.setPriority(null),
    "inbox.startNow": () => card?.startNow?.(),
    "inbox.toggleDetails": () => setDetailsHidden((hidden) => !hidden),
    "inbox.undo": props.onUndo,
    "inbox.newTask": props.onNewTask,
    "inbox.openThread": ({ enter }) => {
      if (card === null) return;
      if (!enter) props.onOpenThread(card.row);
      else if (!cardOpen) props.onOpen(card.row.key);
      else {
        const option = ui.highlighted === null ? undefined : card.options[ui.highlighted - 1];
        if (option) choose(option);
        else card.submit?.();
      }
    },
    // Esc in the list belongs to whatever else listens for it.
    ...(cardOpen ? { "inbox.back": props.onBack } : {}),
  };
  const readHandlers = useStableCallback(() => handlers);
  const readKeybindings = useStableCallback(() => props.keybindings);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the Inbox keys and palette runner with the app-wide shortcut dispatcher while the page is mounted
  useEffect(
    () => installInboxCommands(readHandlers, { keybindings: readKeybindings }),
    [readHandlers, readKeybindings],
  );

  if (rows.length === 0) return <div className="flex min-h-0 flex-1">{props.empty}</div>;

  return (
    <div className="scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto">
      {cardOpen ? (
        <div className="mx-auto w-full max-w-3xl px-6 pt-4 pb-12">
          <InboxCard
            key={card.row.key}
            model={card}
            keybindings={props.keybindings}
            tabLabel={props.tabLabel}
            position={{ index: Math.max(index, 0), count: rows.length }}
            highlighted={ui.highlighted}
            detailsHidden={detailsHidden}
            replyOpen={ui.replyOpen}
            onReplyOpenChange={(open) => setUi({ replyOpen: open })}
            priorityMenuOpen={ui.priorityMenuOpen}
            onPriorityMenuOpenChange={(open) => setUi({ priorityMenuOpen: open })}
            laterMenuOpen={ui.laterMenuOpen}
            onLaterMenuOpenChange={(open) => setUi({ laterMenuOpen: open })}
            onChoose={choose}
            onBack={props.onBack}
            onMove={move}
            onOpenThread={() => props.onOpenThread(card.row)}
          />
        </div>
      ) : (
        <InboxList
          rows={rows}
          selectedKey={props.selectedKey}
          showUrgentHeading={props.showUrgentHeading}
          onOpen={props.onOpen}
        />
      )}
    </div>
  );
}
