import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { OrchestrationV2InboxPriority, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { INBOX_PRIORITIES, INBOX_PRIORITY_LABELS } from "@t3tools/shared/inbox";
import { GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import type { InboxPageCommand } from "../../shortcuts/inboxCommands";
import ChatMarkdown from "../ChatMarkdown";
import { requestCustomSnooze } from "../CustomSnoozeDialog";
import { RelativeTime } from "../RelativeTime";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { ThreadRowLeadingStatus } from "../ThreadStatusIndicators";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuShortcut, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";

export type InboxCardKind =
  | "approval"
  | "input"
  | "guest"
  | "start-failed"
  | "queued"
  | "working"
  | "report";

export interface InboxCardOption {
  readonly number: number;
  readonly label: string;
  readonly description: string | null;
  readonly recommended: boolean;
  readonly selected: boolean;
  readonly run: () => void;
}

export interface InboxCardAction<Arg = void> {
  /** Why the action is off on this card, shown to the user; null when it works. */
  readonly disabledReason: string | null;
  readonly run: (arg: Arg) => void;
}

export interface InboxCardModel {
  readonly row: InboxRow;
  readonly kind: InboxCardKind;
  readonly projectName: string | null;
  readonly headline: string;
  readonly note: string | null;
  /** Verbatim text such as a command or an error, shown in a code block. */
  readonly detail: string | null;
  /** Markdown body of the agent's report. */
  readonly body: string | null;
  readonly cwd: string | undefined;
  readonly options: ReadonlyArray<InboxCardOption>;
  /** Enter submits a multi-select answer. */
  readonly submit: (() => void) | null;
  readonly done: InboxCardAction & { readonly label: string };
  readonly reply: InboxCardAction<string>;
  readonly later: InboxCardAction<string>;
  readonly startNow: (() => void) | null;
  readonly setPriority: (priority: OrchestrationV2InboxPriority | null) => void;
}

export const PRIORITY_BADGE_VARIANT = {
  urgent: "error",
  high: "warning",
  medium: "info",
  low: "secondary",
} as const satisfies Record<OrchestrationV2InboxPriority, string>;

function keyLabel(keybindings: ResolvedKeybindingsConfig, command: InboxPageCommand) {
  return shortcutLabelForCommand(keybindings, command, { context: { inboxPageOpen: true } });
}

function cardTimestamp(row: InboxRow): string {
  const thread = row.thread;
  if (row.activity === "queued") return thread.inbox?.filedAt ?? thread.createdAt;
  return thread.latestRun?.completedAt ?? thread.latestRun?.startedAt ?? thread.updatedAt;
}

export function InboxCard(props: {
  readonly model: InboxCardModel;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly detailsHidden: boolean;
  readonly replyOpen: boolean;
  readonly onReplyOpenChange: (open: boolean) => void;
  readonly priorityMenuOpen: boolean;
  readonly onPriorityMenuOpenChange: (open: boolean) => void;
  readonly laterMenuOpen: boolean;
  readonly onLaterMenuOpenChange: (open: boolean) => void;
  readonly onOpenThread: () => void;
}) {
  const { model, keybindings } = props;
  const thread = model.row.thread;
  const priority = thread.inbox?.priority ?? null;
  const hint = (command: InboxPageCommand, text: string, when = true) => {
    const label = when ? keyLabel(keybindings, command) : null;
    return label === null ? null : `${label} ${text}`;
  };
  const hints = [
    model.options.length > 0
      ? `${model.options.length === 1 ? "1" : `1–${model.options.length}`} ${model.kind === "input" ? "answer" : "pick"}`
      : null,
    model.submit ? "Enter submit" : null,
    hint("inbox.reply", "reply", model.reply.disabledReason === null),
    hint("inbox.later", "later", model.later.disabledReason === null),
    hint("inbox.done", model.done.label.toLowerCase(), model.done.disabledReason === null),
    hint("inbox.toggleDetails", "details", model.body !== null),
    hint("inbox.priority", "priority"),
    hint("inbox.openThread", "open"),
    hint("inbox.undo", "undo"),
  ].filter((entry) => entry !== null);
  const offReasons = [
    model.done.disabledReason ? `${model.done.label}: ${model.done.disabledReason}` : null,
    model.later.disabledReason ? `Later: ${model.later.disabledReason}` : null,
  ].filter((reason) => reason !== null);

  return (
    <article aria-label={`Card: ${thread.title}`} className="flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {model.projectName ? <span className="truncate">{model.projectName}</span> : null}
        {thread.branch ? (
          <span className="inline-flex min-w-0 items-center gap-1">
            <GitBranchIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{thread.branch}</span>
          </span>
        ) : null}
        <Menu open={props.priorityMenuOpen} onOpenChange={props.onPriorityMenuOpenChange}>
          <MenuTrigger render={<Button size="xs" variant="ghost" aria-label="Set priority" />}>
            {priority ? (
              <Badge size="sm" variant={PRIORITY_BADGE_VARIANT[priority]}>
                {INBOX_PRIORITY_LABELS[priority]}
              </Badge>
            ) : (
              "No priority"
            )}
          </MenuTrigger>
          <MenuPopup align="start">
            {INBOX_PRIORITIES.map((entry) => (
              <MenuItem key={entry} onClick={() => model.setPriority(entry)}>
                {INBOX_PRIORITY_LABELS[entry]}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem onClick={() => model.setPriority(null)}>No priority</MenuItem>
          </MenuPopup>
        </Menu>
        <ThreadRowLeadingStatus thread={thread} />
        <span className="tabular-nums">
          <RelativeTime timestamp={cardTimestamp(model.row)} />
        </span>
        <span className="min-w-0 flex-1" />
        <Button size="xs" variant="outline" onClick={props.onOpenThread}>
          Open thread
          <Kbd>{keyLabel(keybindings, "inbox.openThread")}</Kbd>
        </Button>
      </header>

      <div className="flex min-w-0 flex-col gap-2">
        <h2 className="text-lg font-semibold text-foreground">{model.headline}</h2>
        {model.note ? <p className="text-sm text-muted-foreground">{model.note}</p> : null}
      </div>

      {model.detail ? (
        <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-words">
          {model.detail}
        </pre>
      ) : null}

      {model.body && !props.detailsHidden ? (
        <ChatMarkdown
          text={model.body}
          cwd={model.cwd}
          threadRef={scopeThreadRef(thread.environmentId, thread.id)}
          environmentId={thread.environmentId}
        />
      ) : null}

      {model.options.length > 0 ? (
        <ol aria-label="Options" className="flex flex-col gap-1.5">
          {model.options.map((option) => (
            <li key={option.number}>
              <button
                type="button"
                aria-pressed={option.selected}
                onClick={option.run}
                className="flex w-full items-start gap-3 rounded-lg border px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-primary aria-pressed:bg-accent"
              >
                <Kbd>{option.number}</Kbd>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-foreground">{option.label}</span>
                  {option.description ? (
                    <span className="text-xs text-muted-foreground">{option.description}</span>
                  ) : null}
                </span>
                {option.recommended ? (
                  <Badge size="sm" variant="success">
                    Recommended
                  </Badge>
                ) : null}
              </button>
            </li>
          ))}
        </ol>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {model.submit ? (
          <Button size="sm" onClick={model.submit}>
            Submit
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={model.done.disabledReason !== null}
          title={model.done.disabledReason ?? undefined}
          onClick={() => model.done.run()}
        >
          {model.done.label}
          <Kbd>{keyLabel(keybindings, "inbox.done")}</Kbd>
        </Button>
        <InboxLaterMenu
          environmentId={thread.environmentId}
          open={props.laterMenuOpen}
          onOpenChange={props.onLaterMenuOpenChange}
          disabledReason={model.later.disabledReason}
          shortcut={keyLabel(keybindings, "inbox.later")}
          onSnooze={model.later.run}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={model.reply.disabledReason !== null}
          title={model.reply.disabledReason ?? undefined}
          onClick={() => props.onReplyOpenChange(true)}
        >
          Reply
          <Kbd>{keyLabel(keybindings, "inbox.reply")}</Kbd>
        </Button>
      </div>

      {props.replyOpen && model.reply.disabledReason === null ? (
        <InboxReplyBox
          onSend={(text) => {
            props.onReplyOpenChange(false);
            model.reply.run(text);
          }}
          onCancel={() => props.onReplyOpenChange(false)}
        />
      ) : null}

      <footer className="flex flex-col gap-1 border-t pt-3 text-xs text-muted-foreground">
        <p>{hints.join(" · ")}</p>
        {offReasons.map((reason) => (
          <p key={reason}>{reason}</p>
        ))}
      </footer>
    </article>
  );
}

function InboxLaterMenu(props: {
  readonly environmentId: InboxRow["thread"]["environmentId"];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabledReason: string | null;
  readonly shortcut: string | null;
  readonly onSnooze: (snoozedUntil: string) => void;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const open = props.open && props.disabledReason === null;
  const presets = open
    ? // oxlint-disable-next-line react/purity -- Presets are resolved only while the menu is open, so each opening reads a fresh time.
      resolveSnoozePresets(new Date(), timestampFormat, props.environmentId)
    : [];
  return (
    <Menu open={open} onOpenChange={props.onOpenChange}>
      <MenuTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            disabled={props.disabledReason !== null}
            title={props.disabledReason ?? undefined}
          />
        }
      >
        Later
        <Kbd>{props.shortcut}</Kbd>
      </MenuTrigger>
      <MenuPopup align="start">
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={() => {
              const picked = pickSnoozePreset(
                presets,
                preset.id,
                timestampFormat,
                props.environmentId,
              );
              if (picked) props.onSnooze(picked.snoozedUntil);
            }}
          >
            {preset.label}
            <MenuShortcut>{preset.whenLabel}</MenuShortcut>
          </MenuItem>
        ))}
        {presets.length > 0 ? <MenuSeparator /> : null}
        <MenuItem
          onClick={async () => {
            const choice = await requestCustomSnooze();
            if (choice) props.onSnooze(choice.snoozedUntil);
          }}
        >
          Pick a time…
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function InboxReplyBox(props: {
  readonly onSend: (text: string) => void;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const send = () => {
    if (text.trim().length > 0) props.onSend(text.trim());
  };
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        autoFocus
        aria-label="Reply"
        placeholder="Write a reply to the agent"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            send();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
      />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={text.trim().length === 0} onClick={send}>
          Send
        </Button>
        <Button size="sm" variant="ghost" onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
