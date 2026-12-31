// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
/* oxlint-disable shadcn/no-unknown-classes -- the map's own stylesheet is coordinator.css */
import { XIcon } from "lucide-react";
import { type ReactNode, type Ref, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BubbleCoordinator } from "./BubbleCoordinator";
import { BubbleQuestion } from "./BubbleQuestion";
import { BubbleSession, SessionMessageBox } from "./BubbleSession";
import { useCoordinatorUi } from "./coordinatorUi";
import { type MapSession, nextQuestion } from "./mapModel";

/** Soft edges while there is more to read. */
function updateEdges(body: HTMLElement) {
  const below = body.scrollHeight - body.clientHeight - body.scrollTop;
  body.classList.toggle("more-below", below > 6);
  body.classList.toggle("more-above", body.scrollTop > 6);
}

function BubbleBody(props: {
  readonly onSize: () => void;
  readonly children: ReactNode;
  /** Stays in view below the part that scrolls. */
  readonly foot?: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const reportSize = useEffectEvent(() => props.onSize());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the content's height, for the soft edges and for the map that places the bubble
  useLayoutEffect(() => {
    const node = body.current;
    const content = node?.firstElementChild;
    if (!node || !content) return;
    updateEdges(node);
    const parts = foot.current === null ? [node, content] : [node, content, foot.current];
    return observeResize(parts, () => {
      reportSize();
      updateEdges(node);
    });
  }, []);
  return (
    <div className="flex max-h-(--max) flex-col rounded-[inherit]">
      <div
        ref={body}
        data-body
        onScroll={(event) => updateEdges(event.currentTarget)}
        className="min-h-0 scroll-pt-16 overflow-x-hidden overflow-y-auto overscroll-contain rounded-[inherit] [scrollbar-width:thin]"
      >
        <div className="p-4.5">{props.children}</div>
      </div>
      {props.foot === undefined ? null : (
        <div ref={foot} data-foot className="shrink-0 px-2.5 pb-2.5">
          {props.foot}
        </div>
      )}
    </div>
  );
}

/** The bubble beside a box of the map: its question, the session itself, or the coordinator. */
export function CoordinatorBubble(props: {
  readonly ref?: Ref<HTMLDivElement>;
  /** A thread key, or `@coord`. */
  readonly open: string;
  readonly sessions: ReadonlyArray<MapSession>;
  /** The height changed, so the map places it again. */
  readonly onSize: () => void;
}) {
  const { open, sessions } = props;
  const about = useCoordinatorUi((state) => state.about);
  const later = useCoordinatorUi((state) => state.later);
  const [sentKey, setSentKey] = useState<string | null>(null);
  const isCoordinator = open === "@coord";
  const session = sessions.find((entry) => entry.key === open) ?? null;
  const sent = sentKey === open;
  const isWriting = useCoordinatorUi((state) => state.words[open] !== undefined);
  // Under the hands of a user who writes, the question stays, also when it is answered elsewhere.
  const asks = session !== null && (sent || (!about && (session.mood === "ask" || isWriting)));

  const askedKey = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the question can be answered in another window or on the phone; then the next one opens before this one paints
  useLayoutEffect(() => {
    if (isCoordinator || sent) {
      askedKey.current = null;
      return;
    }
    const wasAsking = askedKey.current === open;
    askedKey.current = asks ? open : null;
    if (asks || (session !== null && (about || !wasAsking))) return;
    useCoordinatorUi.setState({
      // Its session left the map. The next keys are meant for it, not for another question.
      open: wasAsking && !isWriting ? nextQuestion(sessions, later) : null,
      about: false,
    });
  }, [about, asks, isCoordinator, isWriting, later, open, sent, session, sessions]);

  if (session === null && !isCoordinator) return null;
  return (
    <div
      ref={props.ref}
      role="region"
      aria-label={
        session === null
          ? "Coordinator"
          : asks
            ? `${session.permission ? "Permission for" : "Question of"} ${session.title}`
            : session.title
      }
      className={cn(
        "bubble absolute top-0 left-0 z-5",
        isCoordinator
          ? "w-fit max-w-[min(560px,calc(100%-24px))] min-w-[min(400px,calc(100%-24px))]"
          : asks
            ? "w-[min(440px,calc(100%-24px))]"
            : "w-[min(400px,calc(100%-24px))]",
      )}
    >
      <div className="bubble-in relative rounded-2xl border border-foreground/14 bg-popover text-popover-foreground shadow-xl shadow-black/20">
        <BubbleBody
          key={`${open}:${asks}`}
          onSize={props.onSize}
          foot={
            session === null || asks ? undefined : (
              <SessionMessageBox key={session.key} session={session} />
            )
          }
        >
          {session === null ? (
            <BubbleCoordinator sessions={sessions} />
          ) : asks ? (
            <BubbleQuestion
              key={session.key}
              session={session}
              sessions={sessions}
              sent={sent}
              onSent={(value) => setSentKey(value ? session.key : null)}
            />
          ) : (
            <BubbleSession key={session.key} session={session} />
          )}
        </BubbleBody>
        <div className="absolute top-3 right-3 rounded-lg bg-popover">
          <SharedTooltipTrigger
            label="Close (Esc)"
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label="Close"
                onClick={() => useCoordinatorUi.setState({ open: null })}
              />
            }
          >
            <XIcon />
          </SharedTooltipTrigger>
        </div>
      </div>
    </div>
  );
}
