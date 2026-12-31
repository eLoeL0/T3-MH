// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorDecision } from "@t3tools/contracts/coordinatorNotes";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { useAllInboxView } from "../inbox/useInboxView";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SessionLink, TH } from "./changes/Changes";
import { whyOff } from "./changes/changesModel";
import { takeDecisionBack } from "./coordinatorChat";
import { countUnseen, decidedLately, insteadText } from "./decidedModel";
import { useCoordinatorNotes } from "./useCoordinatorNotes";

const TD = "border-t border-border/60 px-3 py-2.5 align-top text-sm text-pretty break-words";
const LONGEST_WORDS = 4_000;

const useSeenAt = () => useLocalStorage("t3code:coordinator:decided-seen:v1", "", Schema.String);

/** How many things the coordinator decided since the user last looked at the list. */
export function useUnseenDecisions(): number {
  const { open } = useCoordinatorNotes();
  const [seenAt] = useSeenAt();
  return countUnseen(open?.notes.decisions ?? [], seenAt);
}

/** One line under a decision: what the session should do instead. */
function Instead(props: {
  readonly decision: CoordinatorDecision;
  readonly row: InboxRow;
  readonly onClose: () => void;
}) {
  const { decision, row, onClose } = props;
  const [text, setText] = useState("");
  const [isSending, setSending] = useState(false);
  const send = async (words: string, to: string) => {
    if (isSending) return;
    setSending(true);
    const isSent = await takeDecisionBack(row, decision, { text: words, to });
    setSending(false);
    if (isSent) onClose();
  };
  const own = text.trim();
  return (
    <form
      aria-label={`Take back: ${decision.what}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (own !== "") void send(own, own);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
      className="flex flex-wrap items-center gap-1.5 px-3 pb-3"
    >
      {decision.others.map(({ label, happens }) => (
        <Button
          key={label}
          size="sm"
          variant="outline"
          title={happens}
          disabled={isSending}
          onClick={() => void send(insteadText(label), label)}
        >
          {label}
        </Button>
      ))}
      <span className="min-w-56 flex-1">
        <Input
          autoFocus
          size="sm"
          value={text}
          maxLength={LONGEST_WORDS}
          disabled={isSending}
          onChange={(event) => setText(event.target.value)}
          placeholder="What should it do instead?"
          aria-label="What should it do instead?"
        />
      </span>
      <Button size="sm" variant="outline" type="submit" disabled={isSending || own === ""}>
        Send
      </Button>
      <Button size="sm" variant="ghost" onClick={onClose}>
        Cancel
      </Button>
    </form>
  );
}

function DecisionRow(props: {
  readonly decision: CoordinatorDecision;
  readonly environmentId: EnvironmentId;
  readonly row: InboxRow | null;
  readonly mayEdit: boolean;
  readonly time: string;
  readonly room: "wide" | "middle" | "narrow";
}) {
  const { decision, environmentId, row, time, room } = props;
  const { changed } = decision;
  const [isOpen, setOpen] = useState(false);
  const reason = changed === null ? whyOff(row, props.mayEdit) : null;
  const why = changed === null ? decision.why : `Taken back. You decided: ${changed.to.trim()}`;
  const button =
    changed === null ? (
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Take back: ${decision.what}`}
        aria-expanded={isOpen}
        disabled={reason !== null}
        onClick={() => setOpen(!isOpen)}
      >
        Take back
      </Button>
    ) : null;
  const note =
    reason === null ? null : <p className="text-xs text-pretty text-muted-foreground">{reason}</p>;
  return (
    <tbody>
      <tr>
        {room === "narrow" ? null : (
          <td className={cn(TD, "whitespace-nowrap text-muted-foreground tabular-nums")}>{time}</td>
        )}
        <td className={TD}>
          <p
            className={cn(
              "font-medium",
              changed === null ? "text-foreground" : "text-muted-foreground line-through",
            )}
          >
            {decision.what}
          </p>
          <p className="text-muted-foreground">{decision.asked}</p>
          {room === "wide" ? null : (
            <div className="-ml-2.5">
              <SessionLink environmentId={environmentId} threadId={decision.threadId} />
            </div>
          )}
          {room === "narrow" ? (
            <>
              <p className="mt-1.5">{why}</p>
              <div className="mt-1 flex min-h-8 items-center justify-between gap-3">
                <span className="text-xs text-muted-foreground tabular-nums">{time}</span>
                {button}
              </div>
              {note}
            </>
          ) : null}
        </td>
        {room === "narrow" ? null : <td className={cn(TD, "text-muted-foreground")}>{why}</td>}
        {room === "wide" ? (
          <td className={TD}>
            <SessionLink environmentId={environmentId} threadId={decision.threadId} />
          </td>
        ) : null}
        {room === "narrow" ? null : (
          <td className={TD}>
            <div className="-my-1 flex justify-end">{button}</div>
            {note === null ? null : <div className="mt-1.5 text-right">{note}</div>}
          </td>
        )}
      </tr>
      {isOpen && row !== null && changed === null && reason === null ? (
        <tr>
          <td colSpan={room === "wide" ? 5 : room === "middle" ? 4 : 1} className="p-0">
            <Instead decision={decision} row={row} onClose={() => setOpen(false)} />
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}

/** What the coordinator answered without the user, with a way back. */
export function Decided() {
  const { open, mayEdit } = useCoordinatorNotes();
  const view = useAllInboxView();
  const isWide = useMediaQuery("xl");
  const hasColumns = useMediaQuery("lg");
  const room = isWide ? "wide" : hasColumns ? "middle" : "narrow";
  const nowMs = Date.parse(`${useNowMinute()}Z`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const newestAt = open?.notes.decisions.find(({ by }) => by === "coordinator")?.at;
  const [, setSeenAt] = useSeenAt();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser remembers what the user had on the screen, also what came while the list was open
  useEffect(() => {
    if (newestAt !== undefined) setSeenAt(newestAt);
  }, [newestAt, setSeenAt]);
  if (open === null) return null;

  const { environmentId, notes } = open;
  const decisions = decidedLately(notes.decisions, toServerClock(environmentId, nowMs));
  const rows = new Map(
    [...view.needsYou, ...view.inProgress, ...view.later, ...view.done].map((row) => [
      row.key,
      row,
    ]),
  );
  return (
    <div className="absolute inset-x-0 top-(--workspace-topbar-height) bottom-0 scrollbar-gutter-both overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_top,transparent,#000_20px)] [scrollbar-width:thin]">
      <div className="mx-auto max-w-[1200px] px-4 pt-4 pb-28 sm:px-6">
        <h2 className="text-xl font-semibold tracking-tight text-balance">
          {decisions.length === 1
            ? "1 thing decided without you"
            : `${decisions.length === 0 ? "Nothing" : `${decisions.length} things`} decided without you`}
        </h2>
        {decisions.length === 0 ? (
          <p className="mt-1 max-w-prose text-sm text-pretty text-muted-foreground">
            {newestAt === undefined
              ? "Nothing yet. When a small thing inside your task can be undone, the coordinator decides it and writes it here."
              : "Nothing in the last 7 days."}
          </p>
        ) : (
          <>
            <p className="mt-1 mb-5 text-sm text-pretty text-muted-foreground">
              You can take back each one. Then you decide.
            </p>
            <table className="w-full table-fixed border-separate border-spacing-0">
              {room === "narrow" ? null : (
                <>
                  <colgroup>
                    <col className="w-[116px]" />
                    <col />
                    <col />
                    {isWide ? <col className="w-[272px]" /> : null}
                    <col className="w-[144px]" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col" className={TH}>
                        Time
                      </th>
                      <th scope="col" className={TH}>
                        Decision
                      </th>
                      <th scope="col" className={TH}>
                        Why
                      </th>
                      {isWide ? (
                        <th scope="col" className={cn(TH, "pl-5.5")}>
                          Session
                        </th>
                      ) : null}
                      <th scope="col" className={TH}>
                        <span className="sr-only">Take it back</span>
                      </th>
                    </tr>
                  </thead>
                </>
              )}
              {decisions.map((decision) => (
                <DecisionRow
                  key={decision.id}
                  decision={decision}
                  environmentId={environmentId}
                  row={
                    rows.get(scopedThreadKey(scopeThreadRef(environmentId, decision.threadId))) ??
                    null
                  }
                  mayEdit={mayEdit}
                  time={formatDayAwareTimestamp(decision.at, timestampFormat, nowMs)}
                  room={room}
                />
              ))}
            </table>
          </>
        )}
      </div>
    </div>
  );
}
