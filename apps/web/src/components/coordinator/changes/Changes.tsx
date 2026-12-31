// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { AgentChange, AgentChanges } from "@t3tools/contracts/agentChanges";
import type { CoordinatorCheck } from "@t3tools/contracts/coordinatorNotes";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronRightIcon,
  LockIcon,
  LockOpenIcon,
  ScanSearchIcon,
  ShieldIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { TextMorph } from "torph/react";

import { isCommandPaletteOpen } from "../../../commandPaletteBus";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { useNowMinute } from "../../../hooks/useNowMinute";
import { useSidebarProjectGroups } from "../../../hooks/useSidebarProjectGroups";
import { isEditableFocused } from "../../../lib/editableFocus";
import { cn } from "../../../lib/utils";
import { registerCommands } from "../../../shortcuts/dispatcher";
import { useProject, useThreadShell } from "../../../state/entities";
import { textDirection } from "../../../textDirection";
import { threadColorCss, useThreadColorStore } from "../../../threadColorStore";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { cancelLatestInboxSend } from "../../inbox/inboxSendHold";
import { useAllInboxView } from "../../inbox/useInboxView";
import { ProjectFavicon } from "../../ProjectFavicon";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { countFaults } from "../CheckResult";
import { useCoordinatorUi } from "../coordinatorUi";
import { useIsOnMap } from "../useCoordinatorMap";
import { useCoordinatorNotes } from "../useCoordinatorNotes";
import { ChangeDetails } from "./ChangeDetails";
import { type ChangesBoard, PushButton, PushCell, rowOf, whyNoMessage } from "./changesButtons";
import {
  type Cell,
  cellsOf,
  type ChangeCheck,
  type ChangesLook,
  checkOn,
  countWaiting,
  groupChanges,
  noteOf,
  pushAllOf,
  rememberOrder,
  sortedBy,
} from "./changesModel";
import { useAgentChanges } from "./useAgentChanges";

const TD = "px-3 align-middle";
export const TH =
  "sticky top-0 z-2 h-9 bg-background px-3 text-left text-xs font-medium text-muted-foreground border-b border-border";
const NO_PLACE = { dev: null, production: null };

/** `narrow` has one column: the buttons stand under the title. */
type Room = "wide" | "middle" | "narrow";
const COLUMNS: Record<Room, number> = { wide: 5, middle: 4, narrow: 1 };

const There = ({ children }: { readonly children: ReactNode }) => (
  <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
    <CheckIcon aria-hidden className="size-4 text-success-foreground" />
    {children}
  </span>
);

function CellView(props: {
  readonly cell: Cell;
  readonly change: AgentChange;
  readonly board: ChangesBoard;
  readonly saysWhere: boolean;
}) {
  const { cell } = props;
  switch (cell.kind) {
    case "push":
    case "way":
      return <PushCell {...props} cell={cell} />;
    case "there":
      return <There>{cell.words}</There>;
    case "text":
      return <span className="text-sm text-muted-foreground">{cell.words}</span>;
    case "none":
      return (
        <span role="img" aria-label="Not yet" className="text-muted-foreground/50">
          –
        </span>
      );
  }
}

function CheckLabel({ seen }: { readonly seen: ChangeCheck }) {
  switch (seen.kind) {
    case "checked":
      return <There>Checked</There>;
    case "checking":
      return (
        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <ScanSearchIcon aria-hidden className="size-4" />
          Checking
        </span>
      );
    case "faults":
      return (
        <span className="flex items-center gap-1.5 text-sm text-warning-foreground">
          <TriangleAlertIcon aria-hidden className="size-4" />
          {countFaults(seen.check.faults)}
        </span>
      );
  }
}

/** On the map it opens the card there, else the session itself. */
export function SessionLink(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigate = useNavigate();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const key = scopedThreadKey(ref);
  const title = useThreadShell(ref)?.title ?? null;
  const color = useThreadColorStore((state) => state.colors[key] ?? null);
  const isOnMap = useIsOnMap(key);
  if (title === null) {
    return <span className="pl-2.5 text-sm text-muted-foreground">Closed session</span>;
  }
  return (
    <SharedTooltipTrigger
      label={isOnMap ? `Show ${title} on the map` : `Open ${title}`}
      render={
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            if (isOnMap) useCoordinatorUi.setState({ pane: "map", open: key, about: true });
            else {
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(ref),
              });
            }
          }}
          className="relative flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm pl-2.5 text-left text-sm text-muted-foreground outline-none hover:text-foreground hover:underline hover:decoration-foreground/30 hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
    >
      {color === null ? null : (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0.5 left-0 w-[3px] rounded-full"
          style={{ background: threadColorCss(color) }}
        />
      )}
      <span dir={textDirection(title)} className="truncate">
        {title}
      </span>
    </SharedTooltipTrigger>
  );
}

function ChangeRow(props: {
  readonly change: AgentChange;
  readonly look: ChangesLook;
  readonly board: ChangesBoard;
  readonly seen: ChangeCheck | null;
  readonly room: Room;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
}) {
  const { change, look, board, seen, room, isOpen, onToggle } = props;
  // Its pictures load when it opens for the first time, and it keeps what the user wrote.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen && !wasOpen) setWasOpen(true);
  const { dev, production } = cellsOf(change, look);
  const hasPush = dev.kind === "push" || production.kind === "push";
  const note = noteOf(change, look);
  const reason = hasPush ? whyNoMessage(board, change) : null;
  const NoteIcon = note?.kind === "stopped" ? TriangleAlertIcon : ShieldIcon;
  const cell = (value: Cell) => (
    <CellView cell={value} change={change} board={board} saysWhere={room === "narrow"} />
  );
  // One column says only what comes next.
  const next = [dev, production].filter(({ kind }) => kind === "push" || kind === "way");
  const session = <SessionLink environmentId={board.environmentId} threadId={change.threadId} />;
  const open = isOpen && "bg-foreground/[0.035]";
  return (
    <>
      <tr
        onClick={onToggle}
        className={cn(
          "h-12 cursor-pointer transition-colors duration-100 hover:bg-foreground/[0.035]",
          open,
        )}
      >
        <td className={cn(TD, "border-t border-border/60 py-2 pl-3")}>
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={(event) => {
              event.stopPropagation();
              onToggle();
            }}
            className="flex w-full cursor-pointer items-start gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150",
                isOpen && "rotate-90",
              )}
            />
            <span
              dir={textDirection(change.title)}
              className="min-w-0 text-sm font-medium text-pretty break-words text-foreground"
            >
              {change.title}
            </span>
          </button>
          {note === null ? null : (
            <p className="mt-0.5 flex items-start gap-1.5 pl-6 text-xs text-warning-foreground">
              <NoteIcon aria-hidden className="mt-px size-3.5 shrink-0" />
              {note.words}
            </p>
          )}
          {reason === null ? null : (
            <p className="mt-0.5 pl-6 text-xs text-muted-foreground">{reason}</p>
          )}
          {room === "narrow" ? (
            <div
              onClick={(event) => {
                if (hasPush) event.stopPropagation();
              }}
              className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 pl-6"
            >
              {(next.length > 0 ? next : [change.stage === "ready" ? dev : production]).map(
                (value, index) => (
                  <Fragment key={value.kind === "push" ? value.target : index}>
                    {cell(value)}
                  </Fragment>
                ),
              )}
              {seen === null ? null : <CheckLabel seen={seen} />}
            </div>
          ) : null}
        </td>
        {room === "wide" ? (
          <td className={cn(TD, "border-t border-border/60")}>{session}</td>
        ) : null}
        {room === "narrow" ? null : (
          <>
            <td className={cn(TD, "border-t border-border/60 text-sm whitespace-nowrap")}>
              {change.tested.length > 0 ? (
                <There>{change.tested.length} passed</There>
              ) : (
                <span className="text-muted-foreground">Not tested</span>
              )}
              {seen === null ? null : <CheckLabel seen={seen} />}
            </td>
            <td
              className={cn(TD, "border-t border-border/60 whitespace-nowrap")}
              onClick={(event) => {
                if (dev.kind === "push") event.stopPropagation();
              }}
            >
              {cell(dev)}
            </td>
            <td
              className={cn(TD, "border-t border-border/60 pr-3 whitespace-nowrap")}
              onClick={(event) => {
                if (production.kind === "push") event.stopPropagation();
              }}
            >
              {cell(production)}
            </td>
          </>
        )}
      </tr>
      <tr>
        <td colSpan={COLUMNS[room]} className="p-0">
          <div
            inert={!isOpen}
            className={cn(
              "grid transition-[grid-template-rows,opacity] ease-(--in-out)",
              open,
              isOpen
                ? "grid-rows-[1fr] opacity-100 duration-240"
                : "grid-rows-[0fr] opacity-0 duration-180",
            )}
          >
            <div className="min-h-0 overflow-hidden">
              {isOpen || wasOpen ? (
                <ChangeDetails
                  change={change}
                  board={board}
                  check={seen?.check ?? null}
                  madeBy={room === "wide" ? null : session}
                />
              ) : null}
            </div>
          </div>
        </td>
      </tr>
    </>
  );
}

function ProjectName(props: {
  readonly board: ChangesBoard;
  readonly projectId: ProjectId;
  readonly name: string;
}) {
  const project = useProject(scopeProjectRef(props.board.environmentId, props.projectId));
  return (
    <span className="flex min-w-0 items-center gap-2">
      {project ? <ProjectFavicon project={project} className="size-4.5 shrink-0" /> : null}
      <span dir="auto" className="truncate">
        {props.name}
      </span>
    </span>
  );
}

function Padlock(props: {
  readonly board: ChangesBoard;
  readonly projectId: ProjectId;
  readonly name: string;
  readonly isLocked: boolean;
}) {
  const { board, projectId, isLocked } = props;
  const Icon = isLocked ? LockIcon : LockOpenIcon;
  return (
    <SharedTooltipTrigger
      label={
        isLocked
          ? "Sessions push to dev and production only when you say so. Click to open."
          : "Sessions can push to dev and production without asking you. Click to lock."
      }
      render={
        <Button
          size="xs"
          variant={isLocked ? "ghost-muted" : "ghost-warning"}
          aria-label={`Lock of ${props.name}`}
          aria-pressed={isLocked}
          disabled={!board.mayEdit}
          onClick={() => board.edit({ type: "lock", projectId, locked: !isLocked })}
        />
      }
    >
      <Icon />
      <TextMorph>{isLocked ? "Locked" : "Open"}</TextMorph>
    </SharedTooltipTrigger>
  );
}

/** The list itself, from the state that `Changes` reads. */
export function ChangesTable(props: {
  readonly list: AgentChanges;
  readonly board: ChangesBoard;
  /** The newest check of each session. */
  readonly checks: ReadonlyArray<CoordinatorCheck>;
  /** Work that ended before this was never checked. */
  readonly checkedFrom: string | null;
  /** In the order of the sidebar. */
  readonly projects: ReadonlyMap<ProjectId, string>;
}) {
  const { list, board, checks, checkedFrom, projects } = props;
  const isWide = useMediaQuery("xl");
  const hasColumns = useMediaQuery("lg");
  const room: Room = isWide ? "wide" : hasColumns ? "middle" : "narrow";
  const now = toServerClock(board.environmentId, Date.parse(`${useNowMinute()}Z`));
  const [openId, setOpenId] = useState<string | null>(null);
  const [kept, setOrder] = useState(() => rememberOrder(null, list.changes));
  const order = rememberOrder(kept, list.changes);
  if (order !== kept) setOrder(order);

  const waiting = countWaiting(list.changes);
  const groups = groupChanges(sortedBy(order, list.changes), [...projects.keys()]);
  const quiet = [...projects].filter(
    ([projectId]) =>
      list.projects[projectId] !== undefined &&
      !groups.some((group) => group.projectId === projectId),
  );
  const nameOf = (projectId: ProjectId) => projects.get(projectId) ?? "Removed project";
  const padlock = (projectId: ProjectId) => {
    const place = list.projects[projectId];
    return place === undefined ? null : (
      <Padlock
        board={board}
        projectId={projectId}
        name={nameOf(projectId)}
        isLocked={place.locked}
      />
    );
  };
  return (
    <div className="mx-auto max-w-[1200px] px-4 pt-4 pb-28 sm:px-6">
      <h2 className="text-xl font-semibold tracking-tight text-balance">
        {waiting === 0
          ? "Nothing waits for a push"
          : waiting === 1
            ? "1 change waits for you"
            : `${waiting} changes wait for you`}
      </h2>
      <p className="mt-1 mb-5 text-sm text-pretty text-muted-foreground">
        {list.lockWorks
          ? "Nothing goes out of a locked project until you press the button, or tell the session yourself."
          : "The lock needs Git 2.54 or newer on this computer."}
      </p>
      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          What a session finishes stands here, with a button to push it.
        </p>
      ) : (
        <table className="w-full table-fixed border-separate border-spacing-0">
          {room === "narrow" ? null : (
            <>
              <colgroup>
                <col />
                {isWide ? <col className="w-[272px]" /> : null}
                <col className="w-[128px]" />
                <col className="w-[104px]" />
                <col className="w-[204px]" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className={cn(TH, "pl-9")}>
                    Change
                  </th>
                  {isWide ? (
                    <th scope="col" className={cn(TH, "pl-5.5")}>
                      Session
                    </th>
                  ) : null}
                  <th scope="col" className={TH}>
                    Checks
                  </th>
                  <th scope="col" className={TH}>
                    Dev
                  </th>
                  <th scope="col" className={TH}>
                    Production
                  </th>
                </tr>
              </thead>
            </>
          )}
          {groups.map(({ projectId, changes }) => {
            const look: ChangesLook = {
              place: list.projects[projectId] ?? NO_PLACE,
              // The newest first, whatever the order of the rows is.
              changes: list.changes.filter((change) => change.projectId === projectId),
              isStill: (change) => rowOf(board, change)?.activity == null,
              now,
            };
            const all = pushAllOf(look);
            const pushAll = (target: "dev" | "production") => {
              const items = all[target];
              return items === null ? null : (
                <PushButton
                  items={items}
                  target={target}
                  label={`Push all ${items.length}${room === "narrow" ? ` to ${target}` : ""}`}
                  board={board}
                />
              );
            };
            return (
              <tbody key={projectId} aria-label={nameOf(projectId)}>
                <tr className="h-14">
                  <th
                    scope="rowgroup"
                    colSpan={COLUMNS[room] - (room === "narrow" ? 0 : 2)}
                    className="px-3 pt-4 pb-1 text-left"
                  >
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm font-semibold">
                      <ProjectName board={board} projectId={projectId} name={nameOf(projectId)} />
                      {padlock(projectId)}
                      {room === "narrow" ? (
                        <span className="flex flex-wrap gap-1.5">
                          {pushAll("dev")}
                          {pushAll("production")}
                        </span>
                      ) : null}
                    </span>
                  </th>
                  {room === "narrow" ? null : (
                    <>
                      <td className="px-3 pt-4 pb-1">{pushAll("dev")}</td>
                      <td className="px-3 pt-4 pb-1">{pushAll("production")}</td>
                    </>
                  )}
                </tr>
                {changes.map((change) => (
                  <ChangeRow
                    key={change.id}
                    change={change}
                    look={look}
                    board={board}
                    seen={checkOn(change, checks, checkedFrom)}
                    room={room}
                    isOpen={openId === change.id}
                    onToggle={() => setOpenId(openId === change.id ? null : change.id)}
                  />
                ))}
              </tbody>
            );
          })}
        </table>
      )}
      {quiet.length > 0 ? (
        <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-1.5 px-3 text-sm text-muted-foreground">
          <span>No changes:</span>
          {quiet.map(([projectId, name]) => (
            <span key={projectId} className="flex min-w-0 items-center gap-1">
              <ProjectName board={board} projectId={projectId} name={name} />
              {padlock(projectId)}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The message that says "Z undo" stands on this page too. */
const undoWithZ = (event: KeyboardEvent) => {
  if (event.key !== "z" || event.metaKey || event.ctrlKey || event.altKey) return false;
  if (cancelLatestInboxSend() === null) return false;
  event.preventDefault();
  return true;
};

export function Changes() {
  const { environmentId, list, mayEdit, edit } = useAgentChanges();
  const { open } = useCoordinatorNotes();
  const notes = open?.environmentId === environmentId ? open.notes : null;
  const view = useAllInboxView();
  const groups = useSidebarProjectGroups();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the key of this page while it is on the screen
  useEffect(
    () =>
      registerCommands(
        {},
        {
          onKeyDown: undoWithZ,
          when: (event) =>
            !event.isComposing && !isCommandPaletteOpen() && !isEditableFocused(event.target),
        },
      ),
    [],
  );
  if (environmentId === null || list === null) return null;
  const rows = [...view.needsYou, ...view.inProgress, ...view.later, ...view.done];
  return (
    <div className="absolute inset-x-0 top-(--workspace-topbar-height) bottom-0 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_top,transparent,#000_20px)] [scrollbar-width:thin]">
      <ChangesTable
        list={list}
        checks={notes?.checking.on ? notes.checks : []}
        checkedFrom={notes?.checking.from ?? null}
        board={{
          environmentId,
          rows: new Map(rows.map((row) => [row.key, row])),
          mayEdit,
          edit,
        }}
        projects={
          new Map(
            groups.flatMap((group) =>
              group.memberProjectRefs
                .filter((ref) => ref.environmentId === environmentId)
                .map((ref) => [ref.projectId, group.displayName] as const),
            ),
          )
        }
      />
    </div>
  );
}
