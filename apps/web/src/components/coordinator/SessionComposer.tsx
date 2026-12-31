// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { orderedTargets } from "@t3tools/shared/pushOrder";
import * as Schema from "effect/Schema";
import { CrownIcon } from "lucide-react";
import type { RefObject } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { newMessageId } from "../../lib/utils";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import type { InboxCardModel } from "../inbox/InboxCard";
import { InboxReplyComposer, type InboxReplyMessage } from "../inbox/InboxReplyComposer";
import { holdInboxSend } from "../inbox/inboxSendHold";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { handToCoordinator, useCoordinator } from "./coordinatorChat";
import { readDraft, returnDraft, setDraft, useCoordinatorUi } from "./coordinatorUi";
import type { MapSession } from "./mapModel";
import { claimAsk, isStillMine } from "./useCoordinatorNotes";

const Target = Schema.Literals(["coordinator", "direct"]);

/**
 * Writes to a session: through the coordinator, who makes a clear message of the words, or
 * straight to it. Some words must arrive as the user wrote them, so they always go straight.
 */
export function SessionComposer(props: {
  readonly session: MapSession;
  readonly sessions: ReadonlyArray<MapSession>;
  readonly card: InboxCardModel;
  readonly label: string;
  readonly placeholder?: string;
  /** What the user reads while they write, for the coordinator. */
  readonly question: string;
  readonly autoFocus?: boolean;
  readonly editorRef?: RefObject<ComposerPromptEditorHandle | null>;
  /** The box is not empty. */
  readonly onWords?: () => void;
  readonly onCancel: () => void;
  /** The words are on their way. Undo is still possible. */
  readonly onSent?: () => void;
  /** After a message to the coordinator; `card` reports the other one. */
  readonly onUndone?: () => void;
  readonly onArmed?: () => void;
}) {
  const { session, card } = props;
  const { key, thread } = session;
  const { reply, later } = card;
  const { environmentId } = useCoordinator();
  const [picked, pick] = useLocalStorage(
    "t3code:coordinator:write-to:v1",
    "coordinator" as const,
    Target,
  );
  const draft = useCoordinatorUi((state) => state.drafts[key]);

  const onlyDirect =
    environmentId !== session.ref.environmentId
      ? "This session runs on another computer, so your words go straight to it."
      : orderedTargets(draft?.text ?? "") !== null
        ? "An order to push goes straight to the session."
        : null;
  const target = onlyDirect === null ? picked : "direct";

  const send = (message: InboxReplyMessage) => {
    if (target === "direct") reply.run(message);
    else {
      const claimed = claimAsk(session.row);
      holdInboxSend({
        label: `Sent to the coordinator → ${session.title} · Z undo`,
        key,
        send: async () => {
          const isSent =
            (await isStillMine(claimed)) &&
            (await handToCoordinator({
              messageId: newMessageId(),
              text: message.text,
              attachments: message.attachments,
              context: message.context,
              sessions: props.sessions,
              about: { session, question: props.question },
            }));
          if (!isSent) message.onNotSent?.();
        },
        onUndo: () => {
          message.onNotSent?.();
          props.onUndone?.();
        },
      });
    }
    props.onSent?.();
  };

  const blockedReason = target === "direct" ? reply.disabledReason : null;
  if (environmentId === null && blockedReason !== null) {
    return <p className="px-2 pb-2 text-xs text-muted-foreground">{blockedReason}</p>;
  }
  const placeholder = blockedReason ?? props.placeholder;
  return (
    <InboxReplyComposer
      key={draft?.returned ?? 0}
      label={props.label}
      thread={thread}
      draft={{
        initial: () => readDraft(key),
        onChange: (next) => {
          setDraft(key, next);
          if (next !== null) props.onWords?.();
        },
        onReturn: (returned) => returnDraft(key, returned),
      }}
      onSend={send}
      onCancel={props.onCancel}
      alarm={{
        disabledReason: later.disabledReason,
        ...(props.onArmed ? { onArmed: props.onArmed } : {}),
      }}
      blockedReason={blockedReason}
      {...(placeholder === undefined ? {} : { placeholder })}
      {...(props.autoFocus === undefined ? {} : { autoFocus: props.autoFocus })}
      {...(props.editorRef ? { editorRef: props.editorRef } : {})}
      controls={
        environmentId === null ? null : (
          <SharedTooltipTrigger
            label={
              onlyDirect ??
              (target === "coordinator"
                ? "The coordinator makes a clear message of your words and sends it."
                : "The session gets exactly your words.")
            }
            render={
              <ToggleGroup
                aria-label="Who gets your words"
                value={[target]}
                onValueChange={([next]) => {
                  if (next === "coordinator" || next === "direct") pick(next);
                }}
              />
            }
          >
            <Toggle value="coordinator" disabled={onlyDirect !== null}>
              <CrownIcon />
              Coordinator
            </Toggle>
            <Toggle value="direct">Direct</Toggle>
          </SharedTooltipTrigger>
        )
      }
    />
  );
}
