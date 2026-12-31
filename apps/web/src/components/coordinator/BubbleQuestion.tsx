// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { stripReplyTags } from "@t3tools/shared/replyTags";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CornerDownLeftIcon,
  CrownIcon,
  FileTextIcon,
  ListChecksIcon,
  ListEndIcon,
  ShieldIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { isEditableFocused } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import { claimsKey } from "../../shortcuts/inboxCommands";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import type { InboxCardModel, InboxCardOption } from "../inbox/InboxCard";
import type { ReplyDraft } from "../inbox/InboxReplyComposer";
import { useInboxCardModel } from "../inbox/useInboxCardModel";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BubbleBody } from "./BubbleBody";
import { bubbleText, optionText } from "./bubbleLines";
import { SnoozeButton } from "./coordinatorButtons";
import { readDraft, returnDraft, setDraft, useCoordinatorUi } from "./coordinatorUi";
import { type MapSession, nextQuestion, questionLine } from "./mapModel";
import { SessionComposer } from "./SessionComposer";

const KEY_GUARD_MS = 600;
const CLICK_GUARD_MS = 400;
const CHECK_SHOWS_MS = 220;
const COMMAND_LINES = 6;
/** Fewer than fit in a line, so a long command is never cut without a way to see the rest. */
const COMMAND_LINE_CHARS = 36;

/** Outside React: Undo can come before the bubble has closed, and after it. */
let closing: ReturnType<typeof setTimeout> | undefined;

/**
 * When it was pressed, not when a slow Mac gets to it. WebKit can give mouse events another
 * clock, so a time that cannot be true counts as now.
 */
function pressedAt(event: { readonly timeStamp: number }): number {
  const now = performance.now();
  return event.timeStamp <= now && now - event.timeStamp < 30_000 ? event.timeStamp : now;
}

function isLongCommand(text: string): boolean {
  const lines = text
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / COMMAND_LINE_CHARS)), 0);
  return lines > COMMAND_LINES;
}

/** What just opened must be in view, also in a low window. */
function scrollToMore(extra: HTMLElement | null) {
  const body = extra?.closest("[data-body]");
  if (!extra || !body) return;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  body.scrollTo({ top: extra.offsetTop - 64, behavior: reduced ? "auto" : "smooth" });
}

/** The whole message, with line one when the box shows other words as the question. */
function messageOf(card: InboxCardModel, title: string): string {
  return [
    title === card.headline ? null : `**${card.headline}**`,
    card.body,
    card.decided.length > 0
      ? `**Decided myself**\n\n${card.decided.map((item) => `- ${item}`).join("\n")}`
      : null,
    card.details,
  ]
    .filter((part) => part !== null)
    .join("\n\n");
}

function OptionButton(props: {
  readonly option: InboxCardOption;
  readonly at: boolean;
  /** Enter sends this one. */
  readonly armed: boolean;
  readonly chosen: boolean;
  /** Another option was chosen. */
  readonly out: boolean;
  readonly onPress: (event: { readonly timeStamp: number; readonly detail: number }) => void;
  readonly onHover: () => void;
}) {
  const { option, at, armed, chosen, out } = props;
  const { label, description } = optionText(option);
  return (
    <button
      type="button"
      disabled={out}
      aria-pressed={option.selected || undefined}
      onClick={props.onPress}
      onPointerEnter={props.onHover}
      className={cn(
        "flex w-full cursor-pointer items-start gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none transition-[background-color,opacity,scale] duration-140 active:scale-[0.985] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        option.preselect
          ? "bg-success/10 ring-1 ring-success/40 ring-inset"
          : at || option.selected
            ? "bg-accent"
            : "",
        chosen && "bg-success/20",
        out && "opacity-40",
      )}
    >
      <span
        className={cn(
          "pointer-events-none mt-px inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded px-1 text-xs font-medium",
          armed ? "bg-foreground text-background" : "bg-foreground/7 text-muted-foreground",
        )}
      >
        {chosen || option.selected ? <CheckIcon className="size-3" /> : option.number}
      </span>
      <span className="min-w-0 flex-1 break-words">
        <span className="flex items-baseline justify-between gap-2 font-medium text-foreground">
          <span className="min-w-0">{stripReplyTags(label)}</span>
          {option.preselect ? (
            <span className="shrink-0 text-xs text-success-foreground">Recommended</span>
          ) : null}
        </span>
        {description ? (
          <span className="block text-pretty text-muted-foreground">
            {stripReplyTags(description)}
          </span>
        ) : null}
      </span>
    </button>
  );
}

export function BubbleQuestion(props: {
  readonly session: MapSession;
  readonly sessions: ReadonlyArray<MapSession>;
  /** This bubble has answered, so the question may leave the line now. */
  readonly sent: boolean;
  readonly onSent: (sent: boolean) => void;
  /** The question must not go away under the hands of the user. */
  readonly onWriting: (writing: boolean) => void;
  readonly onSize: () => void;
}) {
  const { session, sessions, sent } = props;
  const { key, ref } = session;
  const navigate = useNavigate();
  const later = useCoordinatorUi((state) => state.later);
  const said = useCoordinatorUi((state) => state.notes[key]);
  const [more, setMore] = useState(false);
  const [snoozing, setSnoozing] = useState(false);
  const editor = useRef<ComposerPromptEditorHandle>(null);
  const dropped = useRef<ReplyDraft | null>(null);
  const shown = useRef({ questionId: "", at: 0 });

  const closeSoon = () => {
    props.onSent(true);
    clearTimeout(closing);
    closing = setTimeout(() => {
      // The user can have opened something else in the meantime.
      const isOpen = useCoordinatorUi.getState().open === key;
      useCoordinatorUi.setState({ answeredAt: Date.now(), ...(isOpen ? { open: null } : {}) });
    }, CHECK_SHOWS_MS);
  };
  const comeBack = () => {
    clearTimeout(closing);
    props.onSent(false);
    useCoordinatorUi.setState({ open: key, about: false, answeredAt: null });
  };
  const model = useInboxCardModel(session.row, {
    onActed: closeSoon,
    onSendUndone: () => {
      if (dropped.current !== null) returnDraft(key, dropped.current);
      dropped.current = null;
      comeBack();
    },
  });
  const line = questionLine(sessions, later);
  const live = {
    card: model,
    index: line.indexOf(key),
    count: line.length,
    /** It was answered elsewhere, or the session went on, while the user wrote. */
    over: session.mood !== "ask",
  };
  // The answer changes the session at once. The question stands still until the bubble closes.
  const [pressed, setPressed] = useState<(typeof live & { number: number | null }) | null>(null);
  const {
    card,
    index,
    count,
    over,
    number: chosen,
  } = sent && pressed ? pressed : { ...live, number: null };

  const options = over ? [] : (card?.options ?? []);
  // Every permission of a session has the same headline and options, so its command counts too.
  const questionId = [
    over,
    card?.headline,
    card?.note,
    card?.detail,
    card?.body,
    ...options.map((option) => option.label),
  ].join("\n");
  const [cursor, setCursor] = useState({ questionId, at: -1, armed: false });
  const isCurrent = cursor.questionId === questionId && cursor.at !== -1;
  const at = isCurrent
    ? cursor.at
    : Math.max(
        0,
        options.findIndex((option) => option.preselect),
      );
  const armed = isCurrent && cursor.armed;

  // A key pressed for the question before must never answer this one unread.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stamps when this question came on the screen, which only the commit knows
  useLayoutEffect(() => {
    shown.current = { questionId, at: performance.now() };
  }, [questionId]);

  const choose = (option: InboxCardOption | undefined) => {
    if (sent || option === undefined) return;
    if (option.opensReply) {
      editor.current?.focusAtEnd();
      return;
    }
    setPressed({ ...live, number: option.number });
    // The option is the answer now, so half a sentence must not wait for the next question.
    dropped.current = readDraft(key);
    setDraft(key, null);
    option.run();
  };
  const leave = () => {
    setPressed({ ...live, number: null });
    closeSoon();
  };
  const snooze = (snoozedUntil: string) => {
    if (sent || card === null) return;
    setPressed({ ...live, number: null });
    card.later.run(snoozedUntil);
  };
  const move = (step: 1 | -1) => {
    const next = line[(index + step + line.length) % line.length];
    if (next !== undefined && next !== key) {
      useCoordinatorUi.setState({ open: next, about: false });
    }
  };
  const isLast = count < 2 && nextQuestion(sessions, later) === null;
  const putOff = () => {
    if (sent || isLast) return;
    const nextLater = [
      ...later.filter((entry) => entry.key !== key),
      { key, since: session.since },
    ];
    useCoordinatorUi.setState({
      later: nextLater,
      open: nextQuestion(sessions, nextLater, key),
      about: false,
    });
  };

  const words = card === null ? { title: "", lines: [] } : bubbleText(card);
  const message = card === null ? "" : messageOf(card, words.title);
  const longCommand = card?.detail != null && isLongCommand(card.detail);
  const hasMore = message !== "" || longCommand;
  const writable = card !== null && card.reply.disabledReason === null;
  // A sub-agent's request, a guest message or a written form is answered in the thread itself.
  const answeredInThread =
    card !== null &&
    card.prompts !== null &&
    options.length === 0 &&
    (card.kind === "guest" || !writable);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableFocused(event.target) || !claimsKey(event)) return;
    // The menu of the times takes the focus a moment after it opens.
    if (document.querySelector('[role="menu"]')) return;
    const pressedKey = event.key.toLowerCase();
    if (over && pressedKey !== "r") return;
    const number = /^[1-9]$/.test(pressedKey) ? Number(pressedKey) : null;
    if (pressedKey === "arrowdown" || pressedKey === "arrowup") {
      if (options.length === 0) return;
      event.preventDefault();
      const step = pressedKey === "arrowdown" ? 1 : -1;
      setCursor({ questionId, at: (at + step + options.length) % options.length, armed: true });
      return;
    }
    if (event.repeat) return;
    if (number !== null || pressedKey === "enter") {
      if (pressedAt(event) - shown.current.at < KEY_GUARD_MS) return;
      if (number !== null) {
        setCursor({ questionId, at: options[number - 1] ? number - 1 : at, armed: false });
        choose(options[number - 1]);
      } else if (armed) choose(options[at]);
      else if (!sent) card?.submit?.();
      return;
    }
    switch (pressedKey) {
      case "l":
        return putOff();
      case "s":
        event.preventDefault();
        return setSnoozing(!sent && card?.later.disabledReason === null);
      case "o":
        return setMore((open) => !open);
      case "r":
        event.preventDefault();
        return editor.current?.focusAtEnd();
      case "j":
        return move(1);
      case "k":
        return move(-1);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the window's keys while the question is open
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  if (card === null) return null;
  const note = over
    ? "This session does not wait for an answer any more. You can still send it your words."
    : card.note;
  const answer = over || said?.since !== session.since ? null : said.text;
  const markdown = {
    cwd: card.cwd,
    threadRef: ref,
    environmentId: ref.environmentId,
    replyStyle: true,
  };

  const foot = answeredInThread ? null : (
    <div
      onFocus={() => props.onWriting(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && readDraft(key) === null) {
          props.onWriting(false);
        }
      }}
      onKeyDownCapture={(event) => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
        // Meant for the question before, or a key that is still held down.
        if (event.repeat || pressedAt(event) - shown.current.at < KEY_GUARD_MS) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <SessionComposer
        session={session}
        sessions={sessions}
        card={card}
        label="Answer in your own words"
        placeholder="Answer in your own words (R)"
        question={[words.title, card.detail, ...options.map(({ label }) => `- ${label}`), message]
          .filter(Boolean)
          .join("\n")}
        autoFocus={false}
        editorRef={editor}
        onCancel={() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }}
        onSent={leave}
        onUndone={comeBack}
        onArmed={leave}
      />
    </div>
  );

  return (
    <BubbleBody onSize={props.onSize} foot={foot}>
      <article className="flex flex-col gap-3">
        <h2 className="flex gap-2 pr-8 text-xl leading-tight font-semibold tracking-tight text-balance text-foreground">
          {session.permission || card.kind === "approval" ? (
            <ShieldIcon
              role="img"
              aria-label="Permission"
              className="mt-0.5 size-5 shrink-0 text-warning-foreground"
            />
          ) : null}
          <span className="min-w-0 break-words">{words.title}</span>
        </h2>
        {note || card.fields.length > 0 || words.lines.length > 0 ? (
          <div className="flex flex-col gap-0.5 text-sm text-foreground/85">
            {note ? <p className="text-pretty break-words">{note}</p> : null}
            {card.fields.length > 0 && card.ask === null
              ? card.fields.map((entry) => (
                  <div
                    key={entry.label}
                    className={cn(
                      "line-clamp-3 text-pretty",
                      entry.label === "Risk" && "font-medium text-warning-foreground",
                    )}
                  >
                    <ChatMarkdown inline text={entry.text} {...markdown} />
                  </div>
                ))
              : words.lines.map((text) => (
                  <div key={text} className="line-clamp-3 text-pretty">
                    <ChatMarkdown inline text={text} {...markdown} />
                  </div>
                ))}
          </div>
        ) : null}
        {answer === null ? null : (
          <p className="flex gap-2 rounded-lg bg-foreground/5 px-2.5 py-2 text-sm text-pretty break-words">
            <CrownIcon
              role="img"
              aria-label="The coordinator says"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0">
              <ChatMarkdown inline text={answer} {...markdown} />
            </span>
          </p>
        )}
        {card.detail ? (
          <pre className="rounded-md bg-foreground/5 px-2 py-1.5 font-mono text-xs text-foreground/85 select-text">
            <code
              className={cn(
                "block break-words whitespace-pre-wrap",
                longCommand && !more && "line-clamp-6",
              )}
            >
              {card.detail}
            </code>
          </pre>
        ) : null}
        {options.length > 0 ? (
          <div role="group" aria-label="Answers" className="-mx-1.5 flex flex-col gap-0.5">
            {options.map((option, place) => (
              <OptionButton
                key={option.number}
                option={option}
                at={at === place}
                armed={armed && at === place}
                chosen={chosen === option.number}
                out={sent && chosen !== option.number}
                onHover={() => {
                  if (!sent) setCursor({ questionId, at: place, armed });
                }}
                onPress={(event) => {
                  // A key on the focused option comes as a click too.
                  const guard = event.detail === 0 ? KEY_GUARD_MS : CLICK_GUARD_MS;
                  if (pressedAt(event) - shown.current.at >= guard) choose(option);
                }}
              />
            ))}
            {card.submit ? (
              <div className="px-2.5 py-1">
                <Button size="xs" variant="default" disabled={sent} onClick={card.submit}>
                  Send
                  <CornerDownLeftIcon />
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {answeredInThread ? (
          <div>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(ref),
                })
              }
            >
              Open session
            </Button>
          </div>
        ) : null}
        {more && message !== "" ? (
          <div
            ref={scrollToMore}
            className="min-w-0 border-t border-border pt-3 transition-opacity duration-200 starting:opacity-0"
          >
            <ChatMarkdown className="text-xs text-muted-foreground" text={message} {...markdown} />
          </div>
        ) : null}
        {over ? null : (
          <div className="-mx-1.5 -mb-1.5 flex flex-wrap items-center gap-0.5">
            <Button size="xs" variant="ghost-muted" disabled={isLast} onClick={putOff}>
              <ListEndIcon />
              Later
              <Kbd className="max-sm:hidden">L</Kbd>
            </Button>
            <SnoozeButton
              environmentId={ref.environmentId}
              disabledReason={card.later.disabledReason}
              open={snoozing}
              onOpenChange={setSnoozing}
              onSnooze={snooze}
            />
            {hasMore ? (
              <Button
                size="xs"
                variant="ghost-muted"
                aria-expanded={more}
                data-pressed={more || undefined}
                onClick={() => setMore(!more)}
              >
                <FileTextIcon />
                More
                <Kbd className="max-sm:hidden">O</Kbd>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => useCoordinatorUi.setState({ about: true })}
            >
              <ListChecksIcon />
              Its work
            </Button>
            {count > 1 ? (
              <span className="ml-auto flex items-center text-xs text-muted-foreground tabular-nums">
                <SharedTooltipTrigger
                  label="Question before (K)"
                  render={
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      aria-label="Question before"
                      onClick={() => move(-1)}
                    />
                  }
                >
                  <ChevronLeftIcon />
                </SharedTooltipTrigger>
                {index + 1} of {count}
                <SharedTooltipTrigger
                  label="Next question (J)"
                  render={
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      aria-label="Next question"
                      onClick={() => move(1)}
                    />
                  }
                >
                  <ChevronRightIcon />
                </SharedTooltipTrigger>
              </span>
            ) : null}
          </div>
        )}
      </article>
    </BubbleBody>
  );
}
