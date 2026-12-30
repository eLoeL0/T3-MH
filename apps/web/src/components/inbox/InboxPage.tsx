// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { InboxRow, InboxTab, InboxView } from "@t3tools/client-runtime/state/inbox";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { undoLatestThreadAction } from "../../hooks/showThreadUndoNotice";
import { isElectron } from "../../env";
import { shortcutLabelForCommand } from "../../keybindings";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useQuietThreadShell } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ThreadVisitWatermark } from "../chat/ThreadVisitWatermark";
import { CoordinatorInboxLine } from "../coordinator/CoordinatorInboxLine";
import { useIsOnMap } from "../coordinator/useCoordinatorMap";
import { Button } from "../ui/button";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Kbd } from "../ui/kbd";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { FileTaskDialog } from "./FileTaskDialog";
import type { InboxOutcome } from "./InboxCard";
import { type InboxDeckHandle, InboxZero } from "./InboxDeck";
import {
  type InboxCombo,
  type InboxProgress,
  loadInboxProgress,
  nextCombo,
  recordClear,
  recordInboxZero,
  undoClear,
  undoCombo,
  updateInboxProgress,
} from "./inboxProgress";
import { useInboxSelectionPublisher } from "./inboxSelection";
import { InboxTabs } from "./InboxTabs";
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

/** An answer the user can still take back, and whether it counted as cleared. */
interface ActedRow {
  readonly outcome: InboxOutcome;
  readonly cleared: boolean;
}

function workingNote(workingCount: number): string {
  return workingCount === 0
    ? "No agent is working right now."
    : `${workingCount} ${workingCount === 1 ? "agent is" : "agents are"} working. They come back here when they need you.`;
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
  const deckRef = useRef<InboxDeckHandle>(null);
  const acted = useRef(new Map<string, ActedRow>());
  // The row of the newest Done, Later or Ignore, which T3's own undo restores after the send hold.
  const lastThreadAction = useRef<string | null>(null);
  const [progress, setProgress] = useState(() => loadInboxProgress());
  const [combo, setCombo] = useState<InboxCombo | null>(null);
  // A row that T3's undo is bringing back; its card goes on top once the row is back.
  const [returning, setReturning] = useState<{
    readonly key: string;
    readonly outcome: InboxOutcome;
  } | null>(null);
  const held = storedHeld?.tab === tab ? storedHeld : null;
  const heldShell = useQuietThreadShell(
    held ? scopeThreadRef(held.row.thread.environmentId, held.row.thread.id) : null,
  );
  const heldOnMap = useIsOnMap(held?.row.key ?? "");
  const deck = tab === "needs-you";
  const cardOpen = deck || search.thread !== undefined;
  const wantedKey = search.thread ?? listKey ?? held?.row.key ?? null;
  const liveIndex = wantedKey === null ? -1 : rows.findIndex((row) => row.key === wantedKey);
  const keepHeld =
    liveIndex === -1 &&
    held !== null &&
    !held.dismissed &&
    !heldOnMap &&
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
  // Read, change and write in one go, so an undo after the user left the Inbox still counts.
  const changeProgress = (change: (progress: InboxProgress, now: Date) => InboxProgress) =>
    setProgress(updateInboxProgress(change));
  /** Takes one clear off if the row's answer counted, and returns what the answer was. */
  const takeBack = (key: string): InboxOutcome | null => {
    const entry = acted.current.get(key);
    acted.current.delete(key);
    if (entry?.cleared) {
      changeProgress(undoClear);
      setCombo(undoCombo);
    }
    return entry?.outcome ?? null;
  };
  const onActed = (outcome: InboxOutcome) => {
    const next = displayRows[selectedIndex + 1] ?? displayRows[selectedIndex - 1] ?? null;
    if (selected !== null) {
      const parked = outcome === "later" || outcome === "ignored";
      const cleared = selected.tab === "needs-you" && !parked;
      acted.current.set(selected.key, { outcome, cleared });
      if (outcome === "done" || parked) lastThreadAction.current = selected.key;
      if (cleared) {
        changeProgress(recordClear);
        setCombo(nextCombo(combo));
      }
    }
    if (deck) {
      deckRef.current?.leave(outcome);
      if (next === null) changeProgress(recordInboxZero);
    }
    setHeld(selected ? { tab, index: selectedIndex, row: selected, dismissed: true } : null);
    setListKey(next?.key ?? null);
    if (!cardOpen) return;
    // oxlint-disable-next-line react/purity -- runs in an event handler (oxc#27309)
    autoMovedAt.current = Date.now();
    showCard(next?.key ?? null);
  };
  const onSendUndone = (key: string) => {
    const outcome = takeBack(key);
    // A toast's Undo can come after the user left the Inbox; the card reopens only here.
    if (router.state.location.pathname !== "/inbox") return;
    deckRef.current?.enter(outcome);
    setListKey(key);
    showCard(key);
  };
  const card = useInboxCardModel(selected, { onActed, onSendUndone });
  useInboxSelectionPublisher(
    selected ? scopeThreadRef(selected.thread.environmentId, selected.thread.id) : null,
  );
  const returnedKey =
    returning !== null && rows.some((row) => row.key === returning.key) ? returning.key : null;
  if (returning !== null && returnedKey !== null && search.thread === returnedKey) {
    setReturning(null);
    setListKey(returnedKey);
  }
  const showReturned = useEffectEvent((key: string) => {
    deckRef.current?.enter(returning?.outcome ?? null);
    showCard(key);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- T3's undo restores the thread on the server some time after Z; its card goes on top when the row is back in this tab
  useEffect(() => {
    if (returnedKey !== null) showReturned(returnedKey);
  }, [returnedKey]);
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
          <h1 className="sr-only">{tabSpec.label}</h1>
          <InboxTabs activeTab={tab} />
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
          deckRef={deckRef}
          deck={deck ? { cleared: progress.cleared, combo } : null}
          tabLabel={tabSpec.label}
          showUrgentHeading={tab === "needs-you"}
          keybindings={keybindings}
          empty={
            deck ? (
              <InboxZero
                cleared={progress.cleared}
                streak={progress.lastZeroDay === progress.day ? progress.zeroStreak : 0}
                note={workingNote(workingCount)}
              />
            ) : (
              <InboxEmpty tab={tabSpec} />
            )
          }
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
            if (cancelLatestInboxSend() !== null) return;
            const key = lastThreadAction.current;
            lastThreadAction.current = null;
            if (!undoLatestThreadAction() || key === null) return;
            const outcome = takeBack(key);
            setReturning({ key, outcome: outcome ?? "done" });
          }}
          onNewTask={() => setNewTaskOpen(true)}
          onOpenThread={openThread}
        />
        {deck ? <CoordinatorInboxLine /> : null}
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

function InboxEmpty(props: { readonly tab: (typeof TABS)[number] }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <InboxIcon />
        </EmptyMedia>
        <EmptyTitle>{props.tab.empty}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}
