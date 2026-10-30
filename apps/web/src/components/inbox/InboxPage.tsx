import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { InboxRow, InboxTab, InboxView } from "@t3tools/client-runtime/state/inbox";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import { useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { undoLatestThreadAction } from "../../hooks/showThreadUndoNotice";
import { isElectron } from "../../env";
import { shortcutLabelForCommand } from "../../keybindings";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useQuietThreadShell } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ThreadVisitWatermark } from "../chat/ThreadVisitWatermark";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Kbd } from "../ui/kbd";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { FileTaskDialog } from "./FileTaskDialog";
import { InboxTriage } from "./InboxTriage";
import { cancelLatestInboxSend } from "./inboxSendHold";
import { useInboxCardModel } from "./useInboxCardModel";
import { useInboxView } from "./useInboxView";

const VISIT_AFTER_MS = 1_000;

const TABS: ReadonlyArray<{
  readonly id: InboxTab;
  readonly label: string;
  readonly rows: (view: InboxView) => ReadonlyArray<InboxRow>;
  readonly counted: boolean;
  readonly empty: string;
}> = [
  {
    id: "needs-you",
    label: "Needs you",
    rows: (view) => view.needsYou,
    counted: true,
    empty: "Inbox zero",
  },
  {
    id: "in-progress",
    label: "In progress",
    rows: (view) => view.inProgress,
    counted: true,
    empty: "Nothing is in progress",
  },
  {
    id: "later",
    label: "Later",
    rows: (view) => view.later,
    counted: true,
    empty: "Nothing is snoozed",
  },
  // The shell keeps only the newest settled threads, so a count would be wrong.
  {
    id: "done",
    label: "Done",
    rows: (view) => view.done,
    counted: false,
    empty: "Nothing is done yet",
  },
];

/**
 * A row that left its tab while it was on screen, kept in place until the user moves on.
 * A row the user acted on is `dismissed`: it leaves as soon as the server says so.
 */
interface HeldRow {
  readonly tab: InboxTab;
  readonly index: number;
  readonly row: InboxRow;
  readonly dismissed: boolean;
}

export function InboxPage() {
  const search = useSearch({ from: "/_chat/inbox" });
  const navigate = useNavigate({ from: "/inbox" });
  const view = useInboxView();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const tab = search.tab ?? "needs-you";
  const tabSpec = TABS.find((entry) => entry.id === tab) ?? TABS[0]!;
  const rows = tabSpec.rows(view);

  const [storedHeld, setHeld] = useState<HeldRow | null>(null);
  const held = storedHeld?.tab === tab ? storedHeld : null;
  const heldShell = useQuietThreadShell(
    held ? scopeThreadRef(held.row.thread.environmentId, held.row.thread.id) : null,
  );
  const wantedKey = search.thread ?? held?.row.key ?? null;
  const liveIndex = wantedKey === null ? -1 : rows.findIndex((row) => row.key === wantedKey);
  const keepHeld =
    liveIndex === -1 &&
    held !== null &&
    !held.dismissed &&
    held.row.key === wantedKey &&
    heldShell !== null &&
    heldShell.archivedAt === null &&
    heldShell.deletedAt === null;
  const heldRow: InboxRow | null =
    keepHeld && heldShell ? { ...held.row, thread: heldShell, unread: false } : null;
  const displayRows =
    heldRow && held ? [...rows.slice(0, held.index), heldRow, ...rows.slice(held.index)] : rows;
  const selected = heldRow ?? rows[liveIndex] ?? rows[0] ?? null;
  const selectedIndex = selected === null ? -1 : displayRows.indexOf(selected);
  if (
    selected !== null &&
    heldRow === null &&
    !(held?.dismissed === true && held.row.key === selected.key) &&
    (storedHeld === null ||
      storedHeld.tab !== tab ||
      storedHeld.index !== selectedIndex ||
      storedHeld.row.key !== selected.key ||
      storedHeld.row.reason !== selected.reason ||
      storedHeld.row.activity !== selected.activity)
  ) {
    setHeld({ tab, index: selectedIndex, row: selected, dismissed: false });
  }

  const select = (key: string | null) =>
    void navigate({
      search: (previous) => ({ ...previous, thread: key ?? undefined }),
      replace: true,
    });
  const onActed = () => {
    const next = displayRows[selectedIndex + 1] ?? displayRows[selectedIndex - 1] ?? null;
    setHeld(selected ? { tab, index: selectedIndex, row: selected, dismissed: true } : null);
    select(next?.key ?? null);
  };
  const card = useInboxCardModel(selected, onActed);
  const openThread = (row: InboxRow) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(row.thread.environmentId, row.thread.id)),
    });
  const setNewTaskOpen = (open: boolean) =>
    void navigate({ search: (previous) => ({ ...previous, new: open ? true : undefined }) });
  const workingCount = view.inProgress.filter((row) => row.activity !== "queued").length;
  const newTaskShortcut = shortcutLabelForCommand(keybindings, "inbox.newTask", {
    context: { inboxPageOpen: true },
  });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div
        {...workspaceAreaProps("inbox", 1, "Inbox")}
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        <WorkspacePageHeader electron={isElectron} className="bg-background">
          <WorkspaceBreadcrumb ariaLabel="Inbox breadcrumb">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">Inbox</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
          <div className="min-w-0 overflow-x-auto">
            <ToggleGroup
              aria-label="Inbox tabs"
              variant="segmented"
              value={[tab]}
              onValueChange={(next) => {
                const value = TABS.find((entry) => entry.id === next[0])?.id;
                if (value === undefined) return;
                setHeld(null);
                void navigate({
                  search: (previous) => ({
                    ...previous,
                    tab: value === "needs-you" ? undefined : value,
                    thread: undefined,
                  }),
                });
              }}
            >
              {TABS.map((entry) => (
                <Toggle key={entry.id} value={entry.id}>
                  {entry.label}
                  {entry.counted ? (
                    <span className="text-muted-foreground tabular-nums">
                      {entry.rows(view).length}
                    </span>
                  ) : null}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
          <div className="shrink-0">
            <Button size="xs" onClick={() => setNewTaskOpen(true)}>
              New task
              {newTaskShortcut ? <Kbd>{newTaskShortcut}</Kbd> : null}
            </Button>
          </div>
        </WorkspacePageHeader>
        <InboxTriage
          rows={displayRows}
          selectedKey={selected?.key ?? null}
          card={card}
          showUrgentHeading={tab === "needs-you"}
          keybindings={keybindings}
          empty={<InboxEmpty tab={tabSpec} workingCount={workingCount} />}
          onSelect={select}
          onUndo={() => {
            if (!cancelLatestInboxSend()) undoLatestThreadAction();
          }}
          onNewTask={() => setNewTaskOpen(true)}
          onOpenThread={openThread}
        />
        {selected ? (
          <InboxVisit
            key={selected.key}
            threadRef={scopeThreadRef(selected.thread.environmentId, selected.thread.id)}
          />
        ) : null}
      </div>
      <FileTaskDialog
        open={search.new === true}
        onOpenChange={setNewTaskOpen}
        defaultProject={
          selected
            ? { environmentId: selected.thread.environmentId, projectId: selected.thread.projectId }
            : null
        }
      />
    </SidebarInset>
  );
}

/** Marks the card's thread seen once it has been on screen for a moment. */
function InboxVisit(props: { readonly threadRef: ScopedThreadRef }) {
  const [visitAt] = useState(() => Date.now() + VISIT_AFTER_MS);
  const due = useDeadlinePassed(visitAt);
  return due ? <ThreadVisitWatermark threadRef={props.threadRef} /> : null;
}

function InboxEmpty(props: { readonly tab: (typeof TABS)[number]; readonly workingCount: number }) {
  const { workingCount } = props;
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <InboxIcon />
        </EmptyMedia>
        <EmptyTitle>{props.tab.empty}</EmptyTitle>
        {props.tab.id === "needs-you" ? (
          <EmptyDescription>
            {workingCount === 0
              ? "No agent is working right now."
              : `${workingCount} ${workingCount === 1 ? "agent is" : "agents are"} working. They come back here when they need you.`}
          </EmptyDescription>
        ) : null}
      </EmptyHeader>
    </Empty>
  );
}
