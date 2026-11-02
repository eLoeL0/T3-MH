import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { OrchestrationV2InboxPriority, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { INBOX_PRIORITIES, INBOX_PRIORITY_LABELS } from "@t3tools/shared/inbox";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { formatModelSlugName } from "@t3tools/shared/model";
import { ChevronDownIcon, ChevronLeftIcon, ChevronUpIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import type { InboxPageCommand } from "../../shortcuts/inboxCommands";
import ChatMarkdown from "../ChatMarkdown";
import { requestCustomSnooze } from "../CustomSnoozeDialog";
import { RelativeTime } from "../RelativeTime";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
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
  /** Picking it opens the reply box and sends nothing. */
  readonly opensReply?: boolean;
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

const PRIORITY_BADGE_VARIANT = {
  urgent: "error",
  high: "warning",
  medium: "info",
  low: "secondary",
} as const satisfies Record<OrchestrationV2InboxPriority, string>;

const CLAMP_WORDS = 200;
const CLAMP_LINES = 8;
const BLOCK_LINE = /^\s*(?:```|~~~|\|)/;

/**
 * The opening lines of a long report, cut before its first code block or table, or null when
 * the whole body fits. Long means over 200 words, or holding a code block or a table.
 */
function clampedReportBody(body: string): string | null {
  const lines = body.split("\n");
  const blockAt = lines.findIndex((line) => BLOCK_LINE.test(line));
  const words = body.split(/\s+/).filter((word) => word.length > 0).length;
  if (blockAt === -1 && words <= CLAMP_WORDS) return null;
  const end = Math.min(blockAt === -1 ? lines.length : blockAt, CLAMP_LINES);
  return lines.slice(0, end).join("\n").trimEnd();
}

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
  readonly tabLabel: string;
  /** 0-based place of this card in its tab, and the number of cards. */
  readonly position: { readonly index: number; readonly count: number };
  /** The option `↑`/`↓` selected; Enter sends it. */
  readonly highlighted: number | null;
  readonly detailsHidden: boolean;
  readonly replyOpen: boolean;
  readonly onReplyOpenChange: (open: boolean) => void;
  readonly priorityMenuOpen: boolean;
  readonly onPriorityMenuOpenChange: (open: boolean) => void;
  readonly laterMenuOpen: boolean;
  readonly onLaterMenuOpenChange: (open: boolean) => void;
  readonly onChoose: (option: InboxCardOption) => void;
  readonly onBack: () => void;
  readonly onMove: (delta: 1 | -1) => void;
  readonly onOpenThread: () => void;
}) {
  const { model, keybindings, position } = props;
  const thread = model.row.thread;
  const priority = thread.inbox?.priority ?? null;
  const modelName = formatModelSlugName(thread.modelSelection.model);
  const hint = (command: InboxPageCommand, text: string, when = true) => {
    const label = when ? keyLabel(keybindings, command) : null;
    return label === null ? null : `${label} ${text}`;
  };
  const nextKeys = [keyLabel(keybindings, "inbox.next"), keyLabel(keybindings, "inbox.previous")]
    .filter((label) => label !== null)
    .join("/");
  const hints = [
    model.options.length > 0
      ? `${model.options.length === 1 ? "1" : `1–${model.options.length}`} ${model.kind === "input" ? "answer" : "pick"}`
      : null,
    model.submit ? "↵ submit" : null,
    hint("inbox.reply", "reply", model.reply.disabledReason === null),
    hint("inbox.done", model.done.label.toLowerCase(), model.done.disabledReason === null),
    hint("inbox.later", "later", model.later.disabledReason === null),
    hint("inbox.undo", "undo"),
    nextKeys ? `${nextKeys} next` : null,
  ].filter((entry) => entry !== null);
  const offReasons = [
    model.done.disabledReason ? `${model.done.label}: ${model.done.disabledReason}` : null,
    model.later.disabledReason ? `Later: ${model.later.disabledReason}` : null,
    model.reply.disabledReason ? `Reply: ${model.reply.disabledReason}` : null,
  ].filter((reason) => reason !== null);

  return (
    <article aria-label={`Card: ${thread.title}`} className="flex min-w-0 flex-col gap-5">
      <header className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
        <Button size="xs" variant="ghost-muted" onClick={props.onBack}>
          <ChevronLeftIcon aria-hidden />
          {props.tabLabel}
        </Button>
        <span className="min-w-0 flex-1" />
        <span className="tabular-nums">
          {position.index + 1} of {position.count}
        </span>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Previous card"
          disabled={position.index <= 0}
          onClick={() => props.onMove(-1)}
        >
          <ChevronUpIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Next card"
          disabled={position.index >= position.count - 1}
          onClick={() => props.onMove(1)}
        >
          <ChevronDownIcon />
        </Button>
      </header>

      <div className="flex min-w-0 flex-col gap-1.5">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground">{thread.title}</h2>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          {[model.projectName, thread.branch, modelName]
            .filter((part) => part !== null && part.length > 0)
            .map((part) => (
              <span key={part} className="truncate after:ms-1.5 after:content-['·']">
                {part}
              </span>
            ))}
          <span className="tabular-nums">
            {model.row.tab === "needs-you" ? "came back " : null}
            <RelativeTime timestamp={cardTimestamp(model.row)} />
          </span>
          <Menu open={props.priorityMenuOpen} onOpenChange={props.onPriorityMenuOpenChange}>
            <MenuTrigger
              render={<Button size="xs" variant="ghost-muted" aria-label="Set priority" />}
            >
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
        </div>
      </div>

      {model.headline !== thread.title || model.note ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          {model.headline !== thread.title ? (
            <p className="text-base font-semibold text-foreground">{model.headline}</p>
          ) : null}
          {model.note ? <p className="text-sm text-muted-foreground">{model.note}</p> : null}
        </div>
      ) : null}

      {model.detail ? (
        <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-words">
          {model.detail}
        </pre>
      ) : null}

      {model.body && !props.detailsHidden ? (
        <InboxCardBody body={model.body} cwd={model.cwd} thread={thread} />
      ) : null}

      <div>
        <Button size="xs" variant="link" onClick={props.onOpenThread}>
          Show what the agent did
          <Kbd>{keyLabel(keybindings, "inbox.openThread")}</Kbd>
        </Button>
      </div>

      {model.options.length > 0 ? (
        <ol aria-label="Options" className="flex flex-col gap-0.5 rounded-lg border p-1">
          {model.options.map((option) => {
            const highlighted = props.highlighted === option.number;
            return (
              <li key={option.number}>
                <button
                  type="button"
                  aria-pressed={option.selected}
                  data-highlighted={highlighted ? "" : undefined}
                  onClick={() => props.onChoose(option)}
                  className="flex w-full items-start gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent data-highlighted:bg-accent"
                >
                  <Kbd>{option.number}</Kbd>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-foreground">{option.label}</span>
                    {option.description ? (
                      <span className="text-xs text-muted-foreground">{option.description}</span>
                    ) : null}
                  </span>
                  {highlighted ? (
                    <span className="shrink-0 text-xs text-muted-foreground">↵ send</span>
                  ) : option.recommended ? (
                    <Badge size="sm" variant="success">
                      Recommended
                    </Badge>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ol>
      ) : null}

      {props.replyOpen && model.reply.disabledReason === null ? (
        <InboxReplyBox
          onSend={(text) => {
            props.onReplyOpenChange(false);
            model.reply.run(text);
          }}
          onCancel={() => props.onReplyOpenChange(false)}
        />
      ) : (
        <button
          type="button"
          disabled={model.reply.disabledReason !== null}
          onClick={() => props.onReplyOpenChange(true)}
          className="flex h-9 w-full min-w-0 items-center gap-2 rounded-lg border bg-background px-3 text-left text-sm text-muted-foreground hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-64"
        >
          <span className="min-w-0 flex-1 truncate">Reply…</span>
          <span className="shrink-0 truncate text-xs">{modelName}</span>
          <Kbd>{keyLabel(keybindings, "inbox.reply")}</Kbd>
        </button>
      )}

      <footer className="flex flex-col gap-2 border-t pt-3 text-xs text-muted-foreground">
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
          <p className="min-w-0 flex-1 text-end">{hints.join(" · ")}</p>
        </div>
        {offReasons.map((reason) => (
          <p key={reason}>{reason}</p>
        ))}
      </footer>
    </article>
  );
}

function InboxCardBody(props: {
  readonly body: string;
  readonly cwd: string | undefined;
  readonly thread: InboxRow["thread"];
}) {
  const [expanded, setExpanded] = useState(false);
  const clamped = expanded ? null : clampedReportBody(props.body);
  const { thread } = props;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div
        className={
          clamped === null ? undefined : "max-h-[8lh] overflow-hidden text-sm leading-relaxed"
        }
      >
        <ChatMarkdown
          text={clamped ?? props.body}
          cwd={props.cwd}
          threadRef={scopeThreadRef(thread.environmentId, thread.id)}
          environmentId={thread.environmentId}
          replyStyle
        />
      </div>
      {clamped === null ? null : (
        <div>
          <Button size="xs" variant="link" onClick={() => setExpanded(true)}>
            Show the whole message
          </Button>
        </div>
      )}
    </div>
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
        placeholder="Reply…"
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
          <Kbd>{isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵"}</Kbd>
        </Button>
        <Button size="sm" variant="ghost" onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
