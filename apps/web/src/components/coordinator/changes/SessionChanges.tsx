// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { toServerClock } from "@t3tools/client-runtime/clock";
import type { AgentChanges } from "@t3tools/contracts/agentChanges";

import { useNowMinute } from "../../../hooks/useNowMinute";
import { textDirection } from "../../../textDirection";
import { Button } from "../../ui/button";
import { useCoordinatorUi } from "../coordinatorUi";
import type { MapSession } from "../mapModel";
import { type ChangesBoard, PushCell, rowOf } from "./changesButtons";
import { cellsOf } from "./changesModel";
import { useAgentChanges } from "./useAgentChanges";

const MOST = 2;

function ReadyChanges(props: {
  readonly session: MapSession;
  readonly list: AgentChanges;
  readonly board: ChangesBoard;
}) {
  const { session, list, board } = props;
  const now = toServerClock(board.environmentId, Date.parse(`${useNowMinute()}Z`));
  const ready = list.changes.filter(
    (change) => change.threadId === session.ref.threadId && change.stage === "ready",
  );
  if (ready.length === 0) return null;
  const rest = ready.length - MOST;
  return (
    <ul aria-label="Changes of this session" className="mb-2 grid grid-cols-1 gap-1 px-2">
      {ready.slice(0, MOST).map((change) => {
        const { dev, production } = cellsOf(change, {
          place: list.projects[change.projectId] ?? { dev: null, production: null },
          changes: list.changes.filter((other) => other.projectId === change.projectId),
          isStill: (other) => rowOf(board, other)?.activity == null,
          now,
        });
        return (
          <li key={change.id} className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              dir={textDirection(change.title)}
              className="min-w-32 flex-1 truncate text-sm text-foreground"
            >
              {change.title}
            </span>
            {[dev, production].map((cell, index) =>
              cell.kind === "push" || cell.kind === "way" ? (
                <PushCell
                  key={index === 0 ? "dev" : "production"}
                  cell={cell}
                  change={change}
                  board={board}
                  saysWhere
                />
              ) : null,
            )}
          </li>
        );
      })}
      {rest > 0 ? (
        <li className="-ml-2">
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => useCoordinatorUi.setState({ pane: "changes" })}
          >
            {rest} more
          </Button>
        </li>
      ) : null}
    </ul>
  );
}

/** What this session finished and nobody has pushed yet. */
export function SessionChanges({ session }: { readonly session: MapSession }) {
  const { environmentId, list, mayEdit, edit } = useAgentChanges();
  if (list === null || environmentId !== session.ref.environmentId) return null;
  const rows = new Map([[session.key, session.row]]);
  return (
    <ReadyChanges session={session} list={list} board={{ environmentId, rows, mayEdit, edit }} />
  );
}
