// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
/* oxlint-disable shadcn/no-unknown-classes -- the map's own stylesheet is coordinator.css */
import { XIcon } from "lucide-react";
import { type Ref, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BubbleCoordinator } from "./BubbleCoordinator";
import { BubbleQuestion } from "./BubbleQuestion";
import { BubbleSession } from "./BubbleSession";
import { useCoordinatorUi } from "./coordinatorUi";
import { hasQuestion, type MapSession, nextQuestion } from "./mapModel";

/** The bubble beside a box of the map: its question, the session itself, or the coordinator. */
export function CoordinatorBubble(props: {
  readonly ref?: Ref<HTMLDivElement>;
  /** A thread key, or `@coord`. */
  readonly open: string;
  readonly sessions: ReadonlyArray<MapSession>;
  /** The height changed, so the map places it again. */
  readonly onSize: () => void;
}) {
  const { open, sessions, onSize } = props;
  const about = useCoordinatorUi((state) => state.about);
  const later = useCoordinatorUi((state) => state.later);
  const [sentKey, setSentKey] = useState<string | null>(null);
  const isCoordinator = open === "@coord";
  const session = sessions.find((entry) => entry.key === open) ?? null;
  const sent = sentKey === open;
  const [writingKey, setWritingKey] = useState<string | null>(null);
  const isWriting = writingKey === open;
  // Under the hands of a user who writes, the question stays, also when it is answered elsewhere.
  const asks = session !== null && (sent || (!about && (hasQuestion(session) || isWriting)));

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
        {session === null ? (
          <BubbleCoordinator sessions={sessions} onSize={onSize} />
        ) : asks ? (
          <BubbleQuestion
            key={session.key}
            session={session}
            sessions={sessions}
            sent={sent}
            onSent={(value) => setSentKey(value ? session.key : null)}
            onWriting={(value) => setWritingKey(value ? session.key : null)}
            onSize={onSize}
          />
        ) : (
          <BubbleSession key={session.key} session={session} sessions={sessions} onSize={onSize} />
        )}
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
