import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { OrchestrationV2InboxPriority } from "@t3tools/contracts/orchestrationV2";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import {
  type AgentReport,
  type AgentReportStatus,
  INBOX_PRIORITIES,
  INBOX_PRIORITY_LABELS,
} from "@t3tools/shared/inbox";
import { formatModelSlugName } from "@t3tools/shared/model";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { stripReplyTags } from "@t3tools/shared/replyTags";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronUpIcon } from "lucide-react";
import { msg, part, plural, T, useGT, useMessages, Var, type M } from "gt-react";
import { type ReactNode, useEffect, useRef } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { observeResize } from "../../lib/observeResize";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import type { InboxPageCommand } from "../../shortcuts/inboxCommands";
import ChatMarkdown from "../ChatMarkdown";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { RelativeTime } from "../RelativeTime";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuShortcut, MenuTrigger } from "../ui/menu";
import type { InboxPromptHistory } from "./inboxPrompts";
import { InboxPromptBox } from "./InboxPromptBox";
import { InboxReplyComposer, type InboxReplyMessage } from "./InboxReplyComposer";

export type InboxCardKind =
  | "approval"
  | "input"
  | "guest"
  | "start-failed"
  | "queued"
  | "working"
  | "report";

/** What the user did to a card that took it out of its tab. The deck stamps it on the card. */
export type InboxOutcome =
  | "sent"
  | "merged"
  | "done"
  | "later"
  | "ignored"
  | "approved"
  | "declined";

export interface InboxCardOption {
  readonly number: number;
  readonly label: string;
  readonly description: string | null;
  readonly recommended: boolean;
  /** Highlighted when the card opens, so Enter sends it. Only an option the agent recommended. */
  readonly preselect: boolean;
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
  readonly project: ProjectFaviconProject | null;
  /** The user's prompts in this thread; null while the thread loads. */
  readonly prompts: InboxPromptHistory | null;
  /** The report's status word; a failed run shows as blocked. */
  readonly status: AgentReportStatus | null;
  readonly headline: string;
  /** Raw `<sure …>` pill markup that ended the agent's line one. */
  readonly headlineReliability: string | null;
  /** What the app knows about the latest run; null when it does not know. */
  readonly facts: { readonly filesChanged: number | null; readonly runMs: number | null };
  readonly fields: AgentReport["fields"];
  readonly note: string | null;
  /** Verbatim text such as a command or an error, shown in a code block. */
  readonly detail: string | null;
  /** Markdown body of the agent's report. */
  readonly body: string | null;
  /** Markdown below the report's `---` line, folded. */
  readonly details: string | null;
  /** The choices the agent made without asking, shown folded and read-only. */
  readonly decided: ReadonlyArray<string>;
  readonly cwd: string | undefined;
  readonly options: ReadonlyArray<InboxCardOption>;
  /** Enter submits a multi-select answer. */
  readonly submit: (() => void) | null;
  readonly done: InboxCardAction & { readonly label: string };
  readonly reply: InboxCardAction<InboxReplyMessage>;
  readonly later: InboxCardAction<string>;
  /** Null outside Needs you and In progress. */
  readonly ignore: InboxCardAction | null;
  readonly startNow: (() => void) | null;
  readonly setPriority: (priority: OrchestrationV2InboxPriority | null) => void;
}

const PRIORITY_BADGE_VARIANT = {
  urgent: "error",
  high: "warning",
  medium: "info",
  low: "secondary",
} as const satisfies Record<OrchestrationV2InboxPriority, string>;

const REPORT_STATUS_BADGE = {
  decide: { label: msg("Decide"), variant: "default" },
  blocked: { label: msg("Blocked"), variant: "error" },
  done: { label: msg("Done"), variant: "success" },
  fyi: { label: msg("FYI"), variant: "secondary" },
} as const satisfies Record<
  AgentReportStatus,
  { readonly label: string; readonly variant: string }
>;

/** A failed or limited run shows as Blocked on the card and in the list, whatever the report says. */
export function inboxRowFailed(row: InboxRow): boolean {
  return row.reason === "failed" || row.reason === "limited";
}

export function ReportStatusBadge(props: { readonly status: AgentReportStatus }) {
  const m = useMessages();
  const { label, variant } = REPORT_STATUS_BADGE[props.status];
  return (
    <Badge size="sm" variant={variant}>
      {m(label)}
    </Badge>
  );
}

function filesChangedLabel(count: number, resolve: M): string {
  if (count === 0) return resolve(msg("No files changed"));
  return resolve(
    msg`${plural({ count }, { "=1": "1 file changed", other: part`${{ count }} files changed` })}`,
  );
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
  readonly onOpenThread: () => void;
}) {
  const { model, keybindings } = props;
  const gt = useGT();
  const m = useMessages();
  const thread = model.row.thread;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const facts = [
    model.facts.filesChanged === null ? null : filesChangedLabel(model.facts.filesChanged, m),
    model.facts.runMs === null ? null : formatDuration(model.facts.runMs),
  ].filter((fact) => fact !== null);
  const priority = thread.inbox?.priority ?? null;
  const modelName = formatModelSlugName(thread.modelSelection.model);
  const asksQuestion = model.headline !== thread.title;
  const hint = (command: InboxPageCommand, text: string, when = true) => {
    const label = when ? keyLabel(keybindings, command) : null;
    return label === null ? null : `${label} ${text}`;
  };
  const nextKeys = [keyLabel(keybindings, "inbox.next"), keyLabel(keybindings, "inbox.previous")]
    .filter((label) => label !== null)
    .join("/");
  const optionRange = model.options.length === 1 ? "1" : `1–${model.options.length}`;
  const decidedCount = model.decided.length;
  const hints = [
    model.options.length > 0
      ? model.kind === "input"
        ? gt`${{ optionRange }} answer`
        : gt`${{ optionRange }} pick`
      : null,
    model.submit ? gt`↵ submit` : null,
    hint("inbox.reply", gt`reply`, model.reply.disabledReason === null),
    hint("inbox.done", model.done.label.toLowerCase(), model.done.disabledReason === null),
    hint("inbox.later", gt`later`, model.later.disabledReason === null),
    hint("inbox.ignore", gt`ignore`, model.ignore?.disabledReason === null),
    hint("inbox.undo", gt`undo`),
    nextKeys ? gt`${{ nextKeys }} next` : null,
  ].filter((entry) => entry !== null);
  const offReasons = [
    model.done.disabledReason
      ? gt`${{ label: model.done.label }}: ${{ reason: model.done.disabledReason }}`
      : null,
    model.later.disabledReason ? gt`Later: ${{ reason: model.later.disabledReason }}` : null,
    model.ignore?.disabledReason ? gt`Ignore: ${{ reason: model.ignore.disabledReason }}` : null,
    model.reply.disabledReason ? gt`Reply: ${{ reason: model.reply.disabledReason }}` : null,
  ].filter((reason) => reason !== null);

  return (
    <article
      aria-label={gt`Card: ${{ title: thread.title }}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 @4xl:flex-row"
    >
      <section
        data-inbox-card
        className="relative z-0 flex min-h-0 min-w-0 flex-1 flex-col gap-4 rounded-2xl border border-foreground/10 isolate bg-background before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-2xl before:bg-accent/60 p-5 shadow-xl shadow-black/15 inset-shadow-2xs inset-shadow-white/5 dark:shadow-black/50"
      >
        <div className="flex min-w-0 shrink-0 flex-col gap-1.5">
          <div className="flex min-w-0 items-start gap-2.5">
            {model.project ? (
              <ProjectFavicon project={model.project} className="mt-1 size-6 shrink-0" />
            ) : null}
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
              <h2 className="line-clamp-3 min-w-0 text-2xl font-semibold tracking-tight text-foreground">
                {model.headline}
              </h2>
              {model.headlineReliability ? (
                <ChatMarkdown
                  inline
                  className="w-auto"
                  text={model.headlineReliability}
                  cwd={model.cwd}
                  threadRef={threadRef}
                  environmentId={thread.environmentId}
                  replyStyle
                />
              ) : null}
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            {[
              asksQuestion ? thread.title : null,
              model.project?.title ?? null,
              thread.branch,
              modelName,
            ]
              .filter((part) => part !== null && part.length > 0)
              .map((part) => (
                <span key={part} className="truncate after:ms-1.5 after:content-['·']">
                  {part}
                </span>
              ))}
            <span className="tabular-nums">
              {model.row.tab === "needs-you" ? (
                <>
                  <T>came back</T>{" "}
                </>
              ) : null}
              <RelativeTime timestamp={cardTimestamp(model.row)} />
            </span>
            <Menu open={props.priorityMenuOpen} onOpenChange={props.onPriorityMenuOpenChange}>
              <MenuTrigger
                render={<Button size="xs" variant="ghost-muted" aria-label={gt`Set priority`} />}
              >
                {priority ? (
                  <Badge size="sm" variant={PRIORITY_BADGE_VARIANT[priority]}>
                    {INBOX_PRIORITY_LABELS[priority]}
                  </Badge>
                ) : (
                  gt`No priority`
                )}
              </MenuTrigger>
              <MenuPopup align="start">
                {INBOX_PRIORITIES.map((entry) => (
                  <MenuItem key={entry} onClick={() => model.setPriority(entry)}>
                    {INBOX_PRIORITY_LABELS[entry]}
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem onClick={() => model.setPriority(null)}>
                  <T>No priority</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        </div>

        {model.prompts && model.prompts.prompts.length > 0 ? (
          <InboxPromptBox history={model.prompts} />
        ) : null}

        {model.note || facts.length > 0 ? (
          <div className="flex min-w-0 shrink-0 flex-col gap-1.5">
            {facts.length > 0 ? (
              <ul aria-label={gt`Run facts`} className="flex flex-wrap gap-1.5">
                {facts.map((fact) => (
                  <li
                    key={fact}
                    className="rounded-md border px-2 py-0.5 text-xs text-foreground tabular-nums"
                  >
                    {fact}
                  </li>
                ))}
              </ul>
            ) : null}
            {model.note ? <p className="text-sm text-muted-foreground">{model.note}</p> : null}
          </div>
        ) : null}

        <InboxCardScroll>
          {model.detail ? (
            <pre className="rounded-md border bg-background/60 p-3 font-mono text-xs whitespace-pre-wrap break-words">
              {model.detail}
            </pre>
          ) : null}
          {model.fields.length > 0 ? (
            <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm leading-relaxed">
              {model.fields.map((field) => (
                <div key={field.label} className="contents">
                  <dt className="pt-0.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {field.label}
                  </dt>
                  <dd
                    className={
                      field.label === "Risk" ? "min-w-0 text-warning-foreground" : "min-w-0"
                    }
                  >
                    <ChatMarkdown
                      inline
                      text={field.text}
                      cwd={model.cwd}
                      threadRef={threadRef}
                      environmentId={thread.environmentId}
                      replyStyle
                    />
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {model.body && !props.detailsHidden ? (
            <div className="min-w-0 text-sm leading-relaxed">
              <ChatMarkdown
                text={model.body}
                cwd={model.cwd}
                threadRef={threadRef}
                environmentId={thread.environmentId}
                replyStyle
              />
            </div>
          ) : null}
          {model.decided.length > 0 && !props.detailsHidden ? (
            <Collapsible>
              <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground">
                <CollapsibleTrigger className="flex items-center gap-1 font-semibold hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&[data-panel-open]>svg]:rotate-90">
                  <ChevronRightIcon aria-hidden className="size-3.5" />
                  {gt`${plural(
                    { count: decidedCount },
                    {
                      "=1": "I decided 1 thing myself",
                      other: part`I decided ${{ count: decidedCount }} things myself`,
                    },
                  )}`}
                </CollapsibleTrigger>
                <span>{gt`· reply "undo …" to reverse`}</span>
              </div>
              <CollapsiblePanel>
                <div className="min-w-0 pt-2 text-sm leading-relaxed">
                  <ChatMarkdown
                    text={model.decided.map((item) => `- ${item}`).join("\n")}
                    cwd={model.cwd}
                    threadRef={threadRef}
                    environmentId={thread.environmentId}
                    replyStyle
                  />
                </div>
              </CollapsiblePanel>
            </Collapsible>
          ) : null}
          {model.details && !props.detailsHidden ? (
            <div className="border-t pt-2">
              <Collapsible>
                <CollapsibleTrigger className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&[data-panel-open]>svg]:rotate-90">
                  <ChevronRightIcon aria-hidden className="size-3.5" />
                  <T>Details</T>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <div className="min-w-0 pt-2 text-sm leading-relaxed">
                    <ChatMarkdown
                      text={model.details}
                      cwd={model.cwd}
                      threadRef={threadRef}
                      environmentId={thread.environmentId}
                      replyStyle
                    />
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            </div>
          ) : null}
        </InboxCardScroll>

        <div className="shrink-0">
          <Button size="xs" variant="link" onClick={props.onOpenThread}>
            <T>Show what the agent did</T>
            <Kbd>{keyLabel(keybindings, "inbox.openThread")}</Kbd>
          </Button>
        </div>
      </section>

      <aside
        aria-label={gt`Decision`}
        data-inbox-aside
        className="relative z-20 flex max-h-[45%] min-h-0 shrink-0 flex-col gap-3 rounded-2xl border bg-background p-3 shadow-sm @4xl:max-h-none @4xl:w-(--inbox-aside)"
      >
        {model.options.length > 0 ? (
          <ol
            aria-label={gt`Options`}
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
          >
            {model.options.map((option) => {
              const highlighted = props.highlighted === option.number;
              return (
                <li key={option.number}>
                  <button
                    type="button"
                    aria-pressed={option.selected}
                    data-highlighted={highlighted ? "" : undefined}
                    onClick={() => props.onChoose(option)}
                    className={cn(
                      "flex w-full items-start gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent data-highlighted:bg-accent",
                      option.recommended &&
                        "bg-success/10 ring-1 ring-success/40 ring-inset hover:bg-success/20 aria-pressed:bg-success/20 data-highlighted:bg-success/20",
                    )}
                  >
                    <Kbd>{option.number}</Kbd>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-foreground">{stripReplyTags(option.label)}</span>
                      {option.description ? (
                        <span className="text-xs text-muted-foreground">
                          {stripReplyTags(option.description)}
                        </span>
                      ) : null}
                    </span>
                    {highlighted ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        <T>↵ send</T>
                      </span>
                    ) : option.recommended ? (
                      <Badge size="sm" variant="success">
                        <T>Recommended</T>
                      </Badge>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ol>
        ) : null}

        {props.replyOpen && model.reply.disabledReason === null ? (
          <div className="max-h-[50%] min-h-0 shrink-0 overflow-y-auto">
            <InboxReplyComposer
              thread={thread}
              onSend={(message) => {
                props.onReplyOpenChange(false);
                model.reply.run(message);
              }}
              onCancel={() => props.onReplyOpenChange(false)}
            />
          </div>
        ) : (
          <button
            type="button"
            disabled={model.reply.disabledReason !== null}
            onClick={() => props.onReplyOpenChange(true)}
            className="flex h-9 w-full min-w-0 shrink-0 items-center gap-2 rounded-lg border bg-background px-3 text-left text-sm text-muted-foreground hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-64"
          >
            <span className="min-w-0 flex-1 truncate">
              <T>Reply…</T>
            </span>
            <span className="shrink-0 truncate text-xs">{modelName}</span>
            <Kbd>{keyLabel(keybindings, "inbox.reply")}</Kbd>
          </button>
        )}

        <footer className="mt-auto flex shrink-0 flex-col gap-2 border-t pt-3 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            {model.submit ? (
              <Button size="sm" onClick={model.submit}>
                <T>Submit</T>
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
            {model.ignore ? (
              <Button
                size="sm"
                variant="outline"
                disabled={model.ignore.disabledReason !== null}
                title={model.ignore.disabledReason ?? gt`Hide until the agent replies`}
                onClick={() => model.ignore?.run()}
              >
                <T>Ignore</T>
                <Kbd>{keyLabel(keybindings, "inbox.ignore")}</Kbd>
              </Button>
            ) : null}
          </div>
          <p>{hints.join(" · ")}</p>
          {offReasons.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
        </footer>
      </aside>
    </article>
  );
}

/** Sets `data-fade-top` and `data-fade-bottom` while content is hidden above or below. */
function updateScrollFades(node: HTMLElement) {
  node.toggleAttribute("data-fade-top", node.scrollTop > 1);
  node.toggleAttribute(
    "data-fade-bottom",
    node.scrollTop + node.clientHeight < node.scrollHeight - 1,
  );
}

const SCROLL_FADE_MASK =
  "linear-gradient(to bottom, transparent, #000 var(--fade-top), #000 calc(100% - var(--fade-bottom)), transparent)";

/** The agent's message: the only part of the card that scrolls, with a fade where it continues. */
function InboxCardScroll(props: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the area and its content for size changes, to keep the fade attributes right outside React
  useEffect(() => {
    const node = ref.current;
    if (node === null) return;
    updateScrollFades(node);
    const content = node.firstElementChild;
    return observeResize(content ? [node, content] : node, () => updateScrollFades(node));
  }, []);
  return (
    <div
      ref={ref}
      data-inbox-scroll
      onScroll={(event) => updateScrollFades(event.currentTarget)}
      style={{ maskImage: SCROLL_FADE_MASK }}
      className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 [--fade-bottom:0px] [--fade-top:0px] data-fade-bottom:[--fade-bottom:28px] data-fade-top:[--fade-top:28px]"
    >
      <div className="flex min-w-0 flex-col gap-4">{props.children}</div>
    </div>
  );
}

/**
 * The line above a card: the way back to the list (outside the deck), the card's place, the
 * buttons that browse, and anything the deck adds.
 */
export function InboxCardNav(props: {
  readonly back: { readonly label: string; readonly onBack: () => void } | null;
  /** 0-based place of the card in its tab, and the number of cards. */
  readonly position: { readonly index: number; readonly count: number };
  readonly onMove: (delta: 1 | -1) => void;
  readonly children?: ReactNode;
}) {
  const { position } = props;
  const gt = useGT();
  return (
    <header className="flex min-w-0 shrink-0 items-center gap-1 text-xs text-muted-foreground">
      {props.back ? (
        <Button size="xs" variant="ghost-muted" onClick={props.back.onBack}>
          <ChevronLeftIcon aria-hidden />
          {props.back.label}
        </Button>
      ) : null}
      <span className="tabular-nums">
        <T>
          <Var>{position.index + 1}</Var> of <Var>{position.count}</Var>
        </T>
      </span>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Previous card`}
        disabled={position.index <= 0}
        onClick={() => props.onMove(-1)}
      >
        <ChevronUpIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Next card`}
        disabled={position.index >= position.count - 1}
        onClick={() => props.onMove(1)}
      >
        <ChevronDownIcon />
      </Button>
      <span className="min-w-0 flex-1" />
      {props.children}
    </header>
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
        <T>Later</T>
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
          <T>Pick a time…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
