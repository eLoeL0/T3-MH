// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatShortTimestamp } from "../../timestampFormat";
import type { CoordinatorCarry } from "./coordinatorUi";
import { useMapHover, type MapHover } from "./mapHoverStore";
import type { MapSession } from "./mapModel";
import { SessionProjectIcon } from "./mapNodes";

function Said(props: {
  readonly from: string;
  readonly to: string;
  readonly text: string;
  readonly at?: string | undefined;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <div>
      <p className="flex justify-between gap-3 text-muted-foreground">
        <span className="min-w-0 truncate">
          <bdi>{props.from}</bdi> → <bdi>{props.to}</bdi>
        </span>
        {props.at === undefined ? null : (
          <span className="tabular-nums">{formatShortTimestamp(props.at, timestampFormat)}</span>
        )}
      </p>
      <p dir="auto" className="mt-0.5 text-pretty text-foreground">
        {props.text}
      </p>
    </div>
  );
}

/** What the pointer rests on, or null if there is nothing to tell that the map does not show. */
function wordsOf({ id, kind }: MapHover, sessions: ReadonlyArray<MapSession>): ReactNode {
  const session = sessions.find(({ key }) => id === key || id.startsWith(`${key}/`));
  if (!session) return null;
  if (kind === "card") {
    const { summary, wakeMessage } = session;
    return summary === "" && wakeMessage === null ? null : (
      <div className="grid gap-2 text-muted-foreground">
        {summary === "" ? null : (
          <p>
            <span className="text-foreground/75">Now: </span>
            <bdi>{summary}</bdi>
          </p>
        )}
        {wakeMessage === null ? null : (
          <p className="line-clamp-3">
            <span className="text-foreground/75">Sends when it wakes: </span>
            <bdi>{wakeMessage}</bdi>
          </p>
        )}
      </div>
    );
  }
  if (kind === "site") {
    const site = session.sites.find((other) => id === `${session.key}/${other.key}`);
    return site ? (
      <p className="text-muted-foreground">
        <span className="text-foreground">{site.processName ?? "A local site"}</span> runs at{" "}
        <bdi>{site.url}</bdi>
      </p>
    ) : null;
  }
  if (id === session.key) {
    const report = session.thread.latestReport;
    return report ? (
      <Said from="Session" to="Coordinator" text={report.line} at={report.at} />
    ) : null;
  }
  const sub = session.subs.find((other) => id === `${session.key}/${other.key}`);
  if (!sub) return null;
  const report = sub.over ? sub.thread.latestReport : undefined;
  return (
    <div className="grid gap-2">
      <Said from="Session" to={sub.name} text={sub.thread.title} />
      {report ? <Said from={sub.name} to="Session" text={report.line} at={report.at} /> : null}
    </div>
  );
}

function placeBelow(element: HTMLDivElement | null, rect: DOMRect) {
  if (!element) return;
  const { offsetWidth: width, offsetHeight: height } = element;
  const below = rect.bottom + 6;
  const isAbove = below + height > window.innerHeight - 8;
  element.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  element.style.top = `${isAbove ? Math.max(8, rect.top - height - 6) : below}px`;
}

/** A small card under the box or the line that the pointer rests on. */
export function MapHoverCard({ sessions }: { readonly sessions: ReadonlyArray<MapSession> }) {
  const card = useMapHover((state) => state.card);
  if (card === null) return null;
  const words = wordsOf(card, sessions);
  if (words === null) return null;
  return createPortal(
    <div
      key={card.id}
      ref={(element) => placeBelow(element, card.rect)}
      className={cn(
        "pointer-events-none fixed z-60 max-w-[calc(100vw-16px)] rounded-lg border border-border bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-xl shadow-black/25 transition-opacity duration-125 starting:opacity-0",
        card.kind === "words" ? "w-72" : "w-64",
      )}
    >
      {words}
    </div>,
    document.body,
  );
}

/** A card of the map in the hand, on its way to the list. */
export function CarryGhost({
  carry,
  session,
}: {
  readonly carry: CoordinatorCarry;
  readonly session: MapSession;
}) {
  return createPortal(
    <div
      className="pointer-events-none fixed top-0 left-0 z-70 flex h-10 w-55 items-center gap-2 rounded-lg border border-foreground/16 bg-popover px-2.5 text-sm font-medium text-foreground shadow-xl shadow-black/40"
      style={{ transform: `translate(${carry.x - 40}px, ${carry.y - 20}px)` }}
    >
      <SessionProjectIcon session={session} className="size-4 shrink-0" />
      <span dir="auto" className="truncate">
        {session.title}
      </span>
    </div>,
    document.body,
  );
}
