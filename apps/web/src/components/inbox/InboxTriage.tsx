import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { useEffect, useState, type ReactNode } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { type InboxCommandHandlers, installInboxCommands } from "../../shortcuts/inboxCommands";
import { InboxCard, type InboxCardModel } from "./InboxCard";
import { InboxList } from "./InboxList";

interface CardUiState {
  readonly key: string | null;
  readonly replyOpen: boolean;
  readonly priorityMenuOpen: boolean;
  readonly laterMenuOpen: boolean;
}

const CLOSED: Omit<CardUiState, "key"> = {
  replyOpen: false,
  priorityMenuOpen: false,
  laterMenuOpen: false,
};

/** The list, the focused card, and the keys that work on it. */
export function InboxTriage(props: {
  readonly rows: ReadonlyArray<InboxRow>;
  readonly selectedKey: string | null;
  readonly card: InboxCardModel | null;
  readonly showUrgentHeading: boolean;
  readonly empty: ReactNode;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onSelect: (key: string) => void;
  readonly onUndo: () => void;
  readonly onNewTask: () => void;
  readonly onOpenThread: (row: InboxRow) => void;
}) {
  const { rows, card } = props;
  const cardKey = card?.row.key ?? null;
  const [storedUi, setStoredUi] = useState<CardUiState>({ key: cardKey, ...CLOSED });
  const ui = storedUi.key === cardKey ? storedUi : { key: cardKey, ...CLOSED };
  const setUi = (patch: Partial<Omit<CardUiState, "key">>) => setStoredUi({ ...ui, ...patch });
  const [detailsHidden, setDetailsHidden] = useState(false);

  const move = (delta: 1 | -1) => {
    const index = rows.findIndex((row) => row.key === props.selectedKey);
    const next = rows[index === -1 ? 0 : index + delta];
    if (next) props.onSelect(next.key);
  };
  const pick = (number: number) => () => card?.options[number - 1]?.run();
  const handlers: InboxCommandHandlers = {
    "inbox.next": () => move(1),
    "inbox.previous": () => move(-1),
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
      if (card?.reply.disabledReason === null) setUi({ replyOpen: true });
    },
    "inbox.later": () => {
      if (card?.later.disabledReason === null) setUi({ laterMenuOpen: true });
    },
    "inbox.priority": () => {
      if (card) setUi({ priorityMenuOpen: true });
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
      if (enter && card?.submit) card.submit();
      else if (card) props.onOpenThread(card.row);
    },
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
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="max-h-[40%] min-h-0 shrink-0 overflow-y-auto border-b md:max-h-none md:w-80 md:border-r md:border-b-0 lg:w-96">
        <InboxList
          rows={rows}
          selectedKey={props.selectedKey}
          showUrgentHeading={props.showUrgentHeading}
          onSelect={props.onSelect}
        />
      </div>
      <div className="scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-6 pt-6 pb-12">
          {card ? (
            <InboxCard
              model={card}
              keybindings={props.keybindings}
              detailsHidden={detailsHidden}
              replyOpen={ui.replyOpen}
              onReplyOpenChange={(open) => setUi({ replyOpen: open })}
              priorityMenuOpen={ui.priorityMenuOpen}
              onPriorityMenuOpenChange={(open) => setUi({ priorityMenuOpen: open })}
              laterMenuOpen={ui.laterMenuOpen}
              onLaterMenuOpenChange={(open) => setUi({ laterMenuOpen: open })}
              onOpenThread={() => props.onOpenThread(card.row)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
