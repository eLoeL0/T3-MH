import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { InboxRow, InboxTab, InboxView } from "@t3tools/client-runtime/state/inbox";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import { useRef, useState } from "react";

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
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { FileTaskDialog } from "./FileTaskDialog";
import { InboxTriage } from "./InboxTriage";
import { cancelLatestInboxSend } from "./inboxSendHold";
import { useInboxCardModel } from "./useInboxCardModel";
import { useInboxView } from "./useInboxView";

const VISIT_AFTER_MS = 1_000;
// A number key this soon after the card moved on by itself was meant for the card that left.
const NUMBER_GUARD_MS = 800;

const TABS: ReadonlyArray<{
  readonly id: InboxTab;
  readonly label: string;
  readonly rows: (view: InboxView) => ReadonlyArray<InboxRow>;
  readonly empty: string;
}> = [
  {
    id: "needs-you",
    label: "Needs you",
    rows: (view) => view.needsYou,
    empty: "Nothing needs you",
  },
  {
    id: "in-progress",
    label: "In progress",
    rows: (view) => view.inProgress,
    empty: "Nothing is running",
  },
  {
    id: "later",
    label: "Later",
    rows: (view) => view.later,
    empty: "Nothing is waiting for later",
  },
  {
    id: "done",
    label: "Done",
    rows: (view) => view.done,
    empty: "Nothing closed yet. A finished thread waits in Needs you until you close it.",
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
  const router = useRouter();
  const view = useInboxView();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const tab = search.tab ?? "needs-you";
  const tabSpec = TABS.find((entry) => entry.id === tab) ?? TABS[0]!;
  const rows = tabSpec.rows(view);

  const [storedHeld, setHeld] = useState<HeldRow | null>(null);
  // The row selected in the list. While a card is open, `?thread=` names its row instead.
  const [listKey, setListKey] = useState<string | null>(null);
  const autoMovedAt = useRef(Number.NEGATIVE_INFINITY);
  const held = storedHeld?.tab === tab ? storedHeld : null;
  const heldShell = useQuietThreadShell(
    held ? scopeThreadRef(held.row.thread.environmentId, held.row.thread.id) : null,
  );
  const cardOpen = search.thread !== undefined;
  const wantedKey = search.thread ?? listKey ?? held?.row.key ?? null;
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

  // `replace`, so browser back leaves the Inbox instead of stepping through cards.
  const showCard = (key: string | null) =>
    void navigate({
      search: (previous) => ({ ...previous, thread: key ?? undefined }),
      replace: true,
    });
  const select = (key: string) => {
    if (cardOpen) showCard(key);
    else setListKey(key);
  };
  const onActed = () => {
    const next = displayRows[selectedIndex + 1] ?? displayRows[selectedIndex - 1] ?? null;
    setHeld(selected ? { tab, index: selectedIndex, row: selected, dismissed: true } : null);
    setListKey(next?.key ?? null);
    if (!cardOpen) return;
    autoMovedAt.current = Date.now();
    showCard(next?.key ?? null);
  };
  const onSendUndone = (key: string) => {
    // A toast's Undo can come after the user left the Inbox; the card reopens only here.
    if (router.state.location.pathname !== "/inbox") return;
    setListKey(key);
    showCard(key);
  };
  const card = useInboxCardModel(selected, { onActed, onSendUndone });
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
              <h1 className="truncate">{tabSpec.label}</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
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
          cardOpen={cardOpen}
          tabLabel={tabSpec.label}
          showUrgentHeading={tab === "needs-you"}
          keybindings={keybindings}
          empty={<InboxEmpty tab={tabSpec} workingCount={workingCount} />}
          numberGuarded={() => Date.now() - autoMovedAt.current < NUMBER_GUARD_MS}
          onSelect={select}
          onOpen={(key) => {
            setListKey(key);
            showCard(key);
          }}
          onBack={() => {
            setListKey(selected?.key ?? null);
            showCard(null);
          }}
          onUndo={() => {
            // A send still on hold reopens its own card through `onSendUndone`.
            if (cancelLatestInboxSend() === null) undoLatestThreadAction();
          }}
          onNewTask={() => setNewTaskOpen(true)}
          onOpenThread={openThread}
        />
        {selected && cardOpen ? (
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
