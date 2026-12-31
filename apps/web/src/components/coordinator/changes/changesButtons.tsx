// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type {
  AgentChange,
  AgentChangesEdit,
  AgentChangeTarget,
} from "@t3tools/contracts/agentChanges";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { pushOrderText } from "@t3tools/shared/pushOrder";
import { XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { TextMorph } from "torph/react";

import { useInboxCardModel } from "../../inbox/useInboxCardModel";
import { Button } from "../../ui/button";
import { type Cell, whyOff } from "./changesModel";

/** What every part of the list needs to send a message and to save. */
export interface ChangesBoard {
  readonly environmentId: EnvironmentId;
  /** The sessions that the Inbox knows, by thread key. */
  readonly rows: ReadonlyMap<string, InboxRow>;
  readonly mayEdit: boolean;
  readonly edit: (edit: AgentChangesEdit) => void;
}

export const threadKeyOf = (board: ChangesBoard, change: AgentChange) =>
  scopedThreadKey(scopeThreadRef(board.environmentId, change.threadId));

export const rowOf = (board: ChangesBoard, change: AgentChange) =>
  board.rows.get(threadKeyOf(board, change)) ?? null;

export const whyNoMessage = (board: ChangesBoard, change: AgentChange) =>
  whyOff(rowOf(board, change), board.mayEdit);

interface SessionMessage {
  readonly text: string;
  readonly onSent?: () => void;
  /** Undo took it back, or the server did not take it. */
  readonly onNotSent?: () => void;
}

function SendOnce(props: {
  readonly row: InboxRow;
  readonly message: SessionMessage;
  readonly onDone: () => void;
}) {
  const { row, message, onDone } = props;
  const card = useInboxCardModel(row, { onActed: () => {}, onSendUndone: () => {} });
  const isSent = useRef(false);
  const send = useEffectEvent(() => {
    if (isSent.current) return;
    isSent.current = true;
    const { onNotSent } = message;
    if (card?.reply.disabledReason === null) {
      card.reply.run({
        text: message.text,
        context: null,
        attachments: [],
        ...(onNotSent ? { onNotSent } : {}),
      });
      message.onSent?.();
    } else onNotSent?.();
    onDone();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Inbox's way to send is a hook that loads the whole thread, so it is mounted for one message and not for each row
  useEffect(() => send(), []);
  return null;
}

/** `sender` must be rendered: it sends what `send` was given. */
export function useSendToSession(row: InboxRow | null) {
  const [message, setMessage] = useState<SessionMessage | null>(null);
  return {
    send: (next: SessionMessage) => setMessage(next),
    sender:
      row === null || message === null ? null : (
        <SendOnce row={row} message={message} onDone={() => setMessage(null)} />
      ),
  };
}

const SURE_MS = 6_000;
const DOUBLE_CLICK_MS = 400;

/** When it was pressed, not when a slow Mac gets to it; see BubbleQuestion. */
function pressedAt(event: { readonly timeStamp: number }): number {
  const now = performance.now();
  return event.timeStamp <= now && now - event.timeStamp < 30_000 ? event.timeStamp : now;
}

/** With `sureLabel` it asks for a second click in the same place. */
export function SureButton(props: {
  readonly label: string;
  /** What a screen reader says, if the label alone is not enough. */
  readonly name?: string;
  readonly sureLabel?: string | undefined;
  readonly variant: "outline" | "ghost";
  readonly disabled: boolean;
  readonly onRun: () => void;
}) {
  const { label, sureLabel, name = label } = props;
  const [isSure, setSure] = useState(false);
  const shown = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a question that nobody answers goes away by itself
  useEffect(() => {
    if (!isSure) return;
    const timer = setTimeout(() => setSure(false), SURE_MS);
    return () => clearTimeout(timer);
  }, [isSure]);

  const press = (event: { readonly timeStamp: number }) => {
    if (sureLabel !== undefined) {
      if (!isSure) {
        shown.current = performance.now();
        setSure(true);
        return;
      }
      if (pressedAt(event) - shown.current < DOUBLE_CLICK_MS) return;
    }
    setSure(false);
    props.onRun();
  };
  return (
    <span className="relative inline-flex items-center gap-0.5">
      <Button
        size="sm"
        variant={isSure ? "default" : props.variant}
        aria-label={isSure ? sureLabel : name}
        disabled={props.disabled}
        onClick={press}
        // A held Enter must not say yes.
        onKeyDown={(event) => {
          if (event.repeat) event.preventDefault();
        }}
      >
        <TextMorph>{(isSure ? sureLabel : undefined) ?? label}</TextMorph>
      </Button>
      {isSure ? (
        <Button size="icon-sm" variant="ghost" aria-label="Cancel" onClick={() => setSure(false)}>
          <XIcon />
        </Button>
      ) : null}
    </span>
  );
}

/** Pushing to customers takes a second click in the same place. Dev takes one. */
export function PushButton(props: {
  readonly items: ReadonlyArray<AgentChange>;
  readonly target: AgentChangeTarget;
  readonly label: string;
  readonly board: ChangesBoard;
}) {
  const { items, target, label, board } = props;
  // One message for all: to the newest session that takes one.
  const recipient = items.find((change) => whyNoMessage(board, change) === null);
  const { send, sender } = useSendToSession(recipient ? rowOf(board, recipient) : null);
  const ids = items.map((change) => change.id);
  const place = ` to ${target}`;
  return (
    <>
      <SureButton
        // Other changes need a new question.
        key={ids.join("\n")}
        label={label}
        name={label.endsWith(place) ? label : `${label}${place}`}
        sureLabel={target === "production" ? "Yes, customers see it" : undefined}
        variant="outline"
        disabled={recipient === undefined}
        onRun={() =>
          send({
            text: pushOrderText(target, items),
            onSent: () => board.edit({ type: "order", ids, target }),
            onNotSent: () => board.edit({ type: "order", ids, target: null }),
          })
        }
      />
      {sender}
    </>
  );
}

/** The part of a cell that is about a push. */
export function PushCell(props: {
  readonly cell: Extract<Cell, { readonly kind: "push" | "way" }>;
  readonly change: AgentChange;
  readonly board: ChangesBoard;
  /** Without a column head, the button says where it goes. */
  readonly saysWhere: boolean;
}) {
  const { cell, change } = props;
  if (cell.kind === "way") return <span className="text-sm text-muted-foreground">On its way</span>;
  return (
    <PushButton
      items={[change]}
      target={cell.target}
      label={props.saysWhere ? `Push to ${cell.target}` : "Push"}
      board={props.board}
    />
  );
}
