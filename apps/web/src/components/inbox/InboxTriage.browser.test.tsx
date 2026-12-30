import type { InboxReason, InboxRow, InboxView } from "@t3tools/client-runtime/state/inbox";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
// The card's height and its scroll area need the real layout.
import "~/index.css";

import { act, fakeTimers, render } from "../../../test/render";
import { Route as InboxRoute } from "../../routes/_chat.inbox";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarProvider } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { InboxPage } from "./InboxPage";
import { cancelLatestInboxSend } from "./inboxSendHold";

const mocks = vi.hoisted(() => ({
  view: { needsYou: [], inProgress: [], later: [], done: [] } as InboxView,
  reports: new Map<string, string>(),
  changed: new Set<string>(),
  sent: [] as Array<{ readonly threadId: string; readonly text: string }>,
  settled: [] as string[],
  ignored: [] as string[],
  unignored: [] as string[],
  supportsIgnore: true,
  undos: 0,
  // Settled rows leave Needs you, and T3's undo puts the newest one back where it was.
  settledRows: [] as Array<{ readonly row: InboxRow; readonly index: number }>,
  listeners: new Set<() => void>(),
}));

function publishView(view: InboxView) {
  mocks.view = view;
  for (const listener of mocks.listeners) listener();
}

/** Resets the shared mock state at the top of each test. */
function setup(
  rows: ReadonlyArray<InboxRow>,
  reports: Record<string, string> = {},
  changed: ReadonlyArray<string> = [],
  tab: keyof InboxView = "needsYou",
) {
  mocks.view = { needsYou: [], inProgress: [], later: [], done: [], [tab]: rows };
  mocks.reports = new Map(Object.entries(reports));
  mocks.changed = new Set(changed);
  mocks.sent = [];
  mocks.settled = [];
  mocks.ignored = [];
  mocks.unignored = [];
  mocks.supportsIgnore = true;
  mocks.undos = 0;
  mocks.settledRows = [];
  mocks.listeners.clear();
  // The cleared-today count lives in localStorage.
  localStorage.clear();
  // A send that an earlier failed test left on hold would hide its row here.
  while (cancelLatestInboxSend() !== null) continue;
}

// The real hook builds rows from live shells; this one serves the fixture rows and hides held
// sends the way `buildInboxView({ hiddenKeys })` does.
vi.mock(import("./useInboxView"), async () => {
  const { useHeldInboxKeys } = await import("./inboxSendHold");
  return {
    useInboxView: () => {
      const held = useHeldInboxKeys();
      const view = useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener);
          return () => void mocks.listeners.delete(listener);
        },
        () => mocks.view,
      );
      return { ...view, needsYou: view.needsYou.filter((row) => !held.has(row.key)) };
    },
    useAllInboxView: () => mocks.view,
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProject: () => null,
  useQuietThreadShell: () => null,
  useEnvironmentSupportsThreadIgnore: () => mocks.supportsIgnore,
  // Only the parts of a projection that the card reads.
  useThreadProjection: (ref) =>
    ref === null
      ? null
      : ({
          projection: {
            runtimeRequests: [],
            messages: [],
            turnItems: [{ type: "assistant_message", text: mocks.reports.get(ref.threadId) ?? "" }],
            // The run that wrote the report changed one file, for threads listed in `changed`.
            checkpoints: mocks.changed.has(ref.threadId)
              ? [{ runId: "run-1", status: "ready", files: [{ path: "a.ts" }] }]
              : [],
          },
        } as never),
}));
vi.mock(import("../../state/use-orchestration-command"), () => ({
  useOrchestrationCommand: (() =>
    async (args: {
      readonly input: { readonly threadId: string; readonly message?: { readonly text: string } };
    }) => {
      if (args.input.message) {
        // The answer only; the Inbox brief link that follows it is the brief's own concern.
        const [text = ""] = args.input.message.text.split("\n\n[Inbox reply format]");
        mocks.sent.push({ threadId: args.input.threadId, text });
      }
      return { _tag: "Success", value: undefined };
    }) as never,
}));
vi.mock(import("../../hooks/useThreadActions"), () => ({
  useThreadActions: (() => ({
    settleThread: async (ref: { readonly threadId: string }) => {
      mocks.settled.push(ref.threadId);
      const index = mocks.view.needsYou.findIndex((row) => row.thread.id === ref.threadId);
      const row = mocks.view.needsYou[index];
      if (row) {
        mocks.settledRows.push({ row, index });
        publishView({ ...mocks.view, needsYou: mocks.view.needsYou.filter((r) => r !== row) });
      }
      return { _tag: "Success", value: undefined };
    },
    ignoreThread: async (ref: { readonly threadId: string }) => {
      mocks.ignored.push(ref.threadId);
      publishView({
        ...mocks.view,
        needsYou: mocks.view.needsYou.filter((row) => row.thread.id !== ref.threadId),
      });
      return { _tag: "Success", value: undefined };
    },
    unignoreThread: async (ref: { readonly threadId: string }) => {
      mocks.unignored.push(ref.threadId);
      return { _tag: "Success", value: undefined };
    },
  })) as never,
}));
vi.mock(import("../../hooks/showThreadUndoNotice"), async (original) => ({
  ...(await original()),
  undoLatestThreadAction: () => {
    mocks.undos += 1;
    const restored = mocks.settledRows.pop();
    if (restored) {
      const needsYou = [...mocks.view.needsYou];
      needsYou.splice(restored.index, 0, restored.row);
      publishView({ ...mocks.view, needsYou });
    }
    return true;
  },
}));
// Rendered markdown is not under test; plain text keeps the body visible to the assertions.
vi.mock(import("../ChatMarkdown"), () => ({
  default: ((props: { readonly text: string }) => (
    <div data-testid="markdown">{props.text}</div>
  )) as never,
}));
vi.mock(import("./FileTaskDialog"), () => ({ FileTaskDialog: () => <></> }));
vi.mock(import("../chat/ThreadVisitWatermark"), () => ({ ThreadVisitWatermark: () => null }));

const OPTIONS_REPORT =
  "**Done**\n\nIt works.\n\n## Options\n1. Merge it (recommended)\n2. Leave it";
// The agent wrote the options but recommended none, so nothing is highlighted when the card opens.
const PLAIN_OPTIONS_REPORT = "**Done**\n\nIt works.\n\n## Options\n1. Merge it\n2. Leave it";
// The status word may arrive in a reply tag, against the brief.
const DECIDE_REPORT = [
  "**<info>Decide</info>: drop the old column now?**",
  "",
  "Did: Moved every read to the new column.",
  "Found: No reader uses the old one.",
  "Risk: The drop cannot be undone.",
  "",
  "---",
  "",
  "The migration ran on a copy first.",
  "",
  "## Options",
  "1. Drop the old column — cannot undo (recommended)",
  "2. Keep it for a week",
].join("\n");

function inboxRow(
  id: string,
  title: string,
  extra: {
    readonly reason?: InboxReason;
    readonly branch?: string;
    readonly summary?: string;
    readonly tab?: InboxRow["tab"];
    readonly ignoredAt?: string;
    readonly headline?: string;
    readonly run?: { readonly startedAt: string; readonly completedAt: string };
  } = {},
): InboxRow {
  const thread = makeThreadFixture({
    id: ThreadId.make(id),
    title,
    branch: extra.branch ?? null,
    worktreePath: extra.branch ? `/tmp/${id}` : null,
    ignoredAt: extra.ignoredAt ?? null,
    latestReport: extra.headline
      ? { headline: extra.headline, line: extra.headline, at: "2026-11-03T10:00:00.000Z" }
      : null,
    latestRun: {
      runId: RunId.make("run-1"),
      status: "completed",
      requestedAt: null,
      startedAt: extra.run?.startedAt ?? null,
      completedAt: extra.run?.completedAt ?? null,
      assistantMessageId: null,
    },
  });
  return {
    key: `${thread.environmentId}:${id}`,
    thread,
    tab: extra.tab ?? "needs-you",
    reason: extra.reason ?? "completed",
    activity: null,
    urgent: false,
    score: 5,
    unread: false,
    filed: false,
    queuePosition: null,
    summary: extra.summary ?? extra.headline ?? "",
  };
}

async function renderInbox(search = "") {
  // The page reads `/_chat/inbox` search, so it needs that route, not the bare test router.
  const root = createRootRoute();
  const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
  const inbox = createRoute({
    getParentRoute: () => chat,
    path: "inbox",
    validateSearch: InboxRoute.options.validateSearch,
    component: InboxPage,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren([inbox])]),
    history: createMemoryHistory({ initialEntries: [`/inbox${search}`] }),
    disableGlobalCatchBoundary: true,
  });
  await router.load();
  const screen = await render(
    <SidebarProvider>
      <RouterProvider router={router} />
    </SidebarProvider>,
    { router: false },
  );
  return { screen, router };
}

const openSearch = (row: InboxRow) => `?thread=${encodeURIComponent(row.key)}`;
const card = (title: string) => page.getByRole("article", { name: `Card: ${title}` });
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("Inbox page", () => {
  it("Needs you is a deck: the top card shows with no list, the next title peeks, Esc stays", async () => {
    const rows = [inboxRow("thread-a", "First"), inboxRow("thread-b", "Second")];
    setup(rows, { "thread-a": OPTIONS_REPORT, "thread-b": OPTIONS_REPORT });
    const { screen, router } = await renderInbox();
    await using _screen = screen;

    await expect.element(card("First")).toBeVisible();
    await expect.element(page.getByText("Next · Second")).toBeVisible();
    await expect.element(page.getByText("1 of 2")).toBeVisible();
    expect(document.querySelector('[aria-label="Inbox threads"]')).toBeNull();

    await userEvent.keyboard("{Escape}");
    await expect.element(card("First")).toBeVisible();
    expect(document.querySelector('[aria-label="Inbox threads"]')).toBeNull();

    await userEvent.keyboard("j");
    await expect.element(card("Second")).toBeVisible();
    expect(router.state.location.search).toEqual({ thread: rows[1]!.key });
    // The last card peeks at the one before it, which comes up next.
    await expect.element(page.getByText("Next · First")).toBeVisible();
  });

  it("?thread= chooses the top card", async () => {
    const rows = [inboxRow("thread-a", "First"), inboxRow("thread-b", "Second")];
    setup(rows, { "thread-a": OPTIONS_REPORT, "thread-b": OPTIONS_REPORT });
    const { screen } = await renderInbox(openSearch(rows[1]!));
    await using _screen = screen;
    await expect.element(card("Second")).toBeVisible();
    await expect.element(page.getByText("2 of 2")).toBeVisible();
  });

  it("other tabs: Enter opens one card in place of the list, Esc goes back", async () => {
    const rows = [
      inboxRow("thread-a", "First", { summary: "Snooze survives a restart now.", tab: "done" }),
      inboxRow("thread-b", "Second", { summary: "Found it. Merge it?", tab: "done" }),
    ];
    setup(rows, { "thread-a": OPTIONS_REPORT, "thread-b": OPTIONS_REPORT }, [], "done");
    const { screen, router } = await renderInbox("?tab=done");
    await using _screen = screen;

    await expect.element(page.getByText("Snooze survives a restart now.")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^First/ }))
      .toHaveAttribute("aria-current", "true");
    expect(document.querySelector("article")).toBeNull();

    await userEvent.keyboard("j");
    await userEvent.keyboard("{Enter}");
    await expect.element(card("Second")).toBeVisible();
    expect(document.querySelector('[aria-label="Inbox threads"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Next ·");
    expect(router.state.location.search).toEqual({ tab: "done", thread: rows[1]!.key });

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("list", { name: "Inbox threads" })).toBeVisible();
    expect(router.state.location.search).toEqual({ tab: "done" });
  });

  it("pick advances at once and sends after the 3 s hold", async () => {
    const rows = [inboxRow("thread-a", "First"), inboxRow("thread-b", "Second")];
    setup(rows, { "thread-a": OPTIONS_REPORT, "thread-b": OPTIONS_REPORT });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();
    using _timers = fakeTimers();

    await userEvent.keyboard("1");
    await expect.element(card("Second")).toBeVisible();
    expect(_toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Option 1 sent → First · Z undo" }),
    );
    await advance(2_900);
    expect(mocks.sent).toEqual([]);
    await advance(100);
    expect(mocks.sent).toEqual([{ threadId: "thread-a", text: "Option 1: Merge it" }]);
  });

  it("undo inside the hold sends nothing and shows the card again", async () => {
    const rows = [inboxRow("thread-a", "First"), inboxRow("thread-b", "Second")];
    setup(rows, { "thread-a": OPTIONS_REPORT, "thread-b": OPTIONS_REPORT });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();
    using _timers = fakeTimers();

    await userEvent.keyboard("1");
    await expect.element(card("Second")).toBeVisible();
    await advance(1_000);
    await userEvent.keyboard("z");
    await expect.element(card("First")).toBeVisible();
    await advance(5_000);
    expect(mocks.sent).toEqual([]);
    expect(mocks.undos).toBe(0);
  });

  it("Done, then Z after the hold: T3's undo brings the thread back on top and takes the clear off", async () => {
    const rows = [inboxRow("thread-a", "First"), inboxRow("thread-b", "Second")];
    setup(rows, { "thread-a": OPTIONS_REPORT, "thread-b": OPTIONS_REPORT });
    const { screen, router } = await renderInbox();
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();
    using _timers = fakeTimers();

    await userEvent.keyboard("e");
    expect(mocks.settled).toEqual(["thread-a"]);
    await expect.element(card("Second")).toBeVisible();
    await expect.element(page.getByText("1 cleared today")).toBeVisible();
    await advance(3_500);

    await userEvent.keyboard("z");
    expect(mocks.undos).toBe(1);
    await expect.element(card("First")).toBeVisible();
    expect(router.state.location.search).toEqual({ thread: rows[0]!.key });
    await expect.element(page.getByText("Next · Second")).toBeVisible();
    await expect.element(page.getByText("0 cleared today")).toBeVisible();
  });

  it("undo after the hold uses T3's undo and does not reopen the sent card", async () => {
    const rows = [inboxRow("thread-a", "First"), inboxRow("thread-b", "Second")];
    setup(rows, { "thread-a": OPTIONS_REPORT, "thread-b": OPTIONS_REPORT });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();
    using _timers = fakeTimers();

    await userEvent.keyboard("1");
    await advance(3_500);
    expect(mocks.sent).toHaveLength(1);
    await userEvent.keyboard("z");
    expect(mocks.undos).toBe(1);
    await expect.element(card("Second")).toBeVisible();
  });

  it("number guard: a number within 800 ms of the move is ignored, a later one counts", async () => {
    const rows = [
      inboxRow("thread-a", "First"),
      inboxRow("thread-b", "Second"),
      inboxRow("thread-c", "Third"),
    ];
    setup(rows, {
      "thread-a": OPTIONS_REPORT,
      "thread-b": OPTIONS_REPORT,
      "thread-c": OPTIONS_REPORT,
    });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();
    using _timers = fakeTimers();

    await userEvent.keyboard("1");
    await expect.element(card("Second")).toBeVisible();
    await advance(300);
    await userEvent.keyboard("1");
    expect(_toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "That number was for the thread you just left" }),
    );
    await expect.element(card("Second")).toBeVisible();
    await advance(3_000);
    expect(mocks.sent).toEqual([{ threadId: "thread-a", text: "Option 1: Merge it" }]);

    await userEvent.keyboard("2");
    await expect.element(card("Third")).toBeVisible();
    await advance(3_000);
    expect(mocks.sent.at(-1)).toEqual({ threadId: "thread-b", text: "Option 2: Leave it" });
  });

  it("a long message scrolls inside the card, with fades that follow the overflow", async () => {
    const rows = [inboxRow("thread-a", "First")];
    setup(rows, {
      "thread-a": `**Fixed the parser**\n\n${"The cut was off by one. ".repeat(600)}`,
    });
    const { screen } = await renderInbox();
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();

    const area = document.querySelector<HTMLElement>("[data-inbox-scroll]")!;
    await expect.element(area).toHaveAttribute("data-fade-bottom");
    await expect.element(area).not.toHaveAttribute("data-fade-top");
    expect(document.body.textContent).not.toContain("Show the whole message");

    area.scrollTop = area.scrollHeight;
    await expect.element(area).toHaveAttribute("data-fade-top");
    await expect.element(area).not.toHaveAttribute("data-fade-bottom");
  });

  it("merge offer: a worktree report with no options offers Merge it, and 2 opens the reply", async () => {
    const rows = [inboxRow("thread-a", "First", { branch: "feat/snooze" })];
    setup(
      rows,
      { "thread-a": "**Snooze survives a restart now**\n\nMoved snooze into the store." },
      ["thread-a"],
    );
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    const options = page.getByRole("list", { name: "Options" });
    await expect.element(options).toHaveTextContent("1Merge itRecommended2Change something first");
    await expect.element(page.getByText("1 file changed")).toBeVisible();
    // An app-built offer is never highlighted, so Enter cannot merge a branch.
    expect(document.querySelector("[data-highlighted]")).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(_toast).not.toHaveBeenCalled();
    await userEvent.keyboard("2");
    await expect.element(page.getByRole("textbox", { name: "Reply" })).toHaveFocus();
    expect(mocks.sent).toEqual([]);

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("textbox", { name: "Reply" })).not.toBeInTheDocument();
    using _timers = fakeTimers();
    await userEvent.keyboard("1");
    await advance(3_000);
    expect(mocks.sent).toEqual([
      {
        threadId: "thread-a",
        text: "Option 1: Merge it\nMerge `feat/snooze` into the branch it was made from, on this machine. Do not push.",
      },
    ]);
  });

  it("merge offer: none after a run that changed no files, such as the merge run itself", async () => {
    const rows = [inboxRow("thread-a", "First", { branch: "feat/snooze" })];
    setup(rows, { "thread-a": "**Done: merged locally, and nothing needs you.**\n\nMerged it." });
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    await expect
      .element(page.getByText("Merged locally, and nothing needs you.", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByRole("list", { name: "Options" })).not.toBeInTheDocument();
    // A short message fits, so the scroll area shows no fade.
    const area = document.querySelector<HTMLElement>("[data-inbox-scroll]")!;
    expect(area.hasAttribute("data-fade-top") || area.hasAttribute("data-fade-bottom")).toBe(false);
  });

  it("arrows select an option and Enter sends the selected one", async () => {
    const rows = [inboxRow("thread-a", "First")];
    setup(rows, { "thread-a": PLAIN_OPTIONS_REPORT });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();

    await userEvent.keyboard("{Enter}");
    expect(_toast).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect
      .element(page.getByRole("button", { name: /Leave it/ }))
      .toHaveTextContent("2Leave it↵ send");
    using _timers = fakeTimers();
    await userEvent.keyboard("{Enter}");
    await advance(3_000);
    expect(mocks.sent).toEqual([{ threadId: "thread-a", text: "Option 2: Leave it" }]);
  });

  it("the agent's recommended option is highlighted on open, and Enter sends it after the hold", async () => {
    const rows = [inboxRow("thread-a", "First"), inboxRow("thread-b", "Second")];
    setup(rows, { "thread-a": DECIDE_REPORT, "thread-b": DECIDE_REPORT });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    const drop = page.getByRole("button", { name: /Drop the old column/ });
    await expect.element(drop).toHaveAttribute("data-highlighted", "");
    await expect.element(drop).toHaveTextContent("1Drop the old columncannot undo↵ send");
    using _timers = fakeTimers();
    await userEvent.keyboard("{Enter}");
    await expect.element(card("Second")).toBeVisible();
    await advance(2_900);
    expect(mocks.sent).toEqual([]);
    await advance(100);
    expect(mocks.sent).toEqual([{ threadId: "thread-a", text: "Option 1: Drop the old column" }]);
  });

  it("a held Enter that repeats sends nothing", async () => {
    const rows = [inboxRow("thread-a", "First")];
    setup(rows, { "thread-a": DECIDE_REPORT });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect
      .element(page.getByRole("button", { name: /Drop the old column/ }))
      .toHaveAttribute("data-highlighted", "");

    using _timers = fakeTimers();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", repeat: true, bubbles: true }),
    );
    await advance(3_000);
    expect(mocks.sent).toEqual([]);
    await expect.element(card("First")).toBeVisible();
  });

  it("Enter right after the card moved on sends nothing and says why", async () => {
    const rows = [inboxRow("thread-a", "First"), inboxRow("thread-b", "Second")];
    setup(rows, { "thread-a": DECIDE_REPORT, "thread-b": DECIDE_REPORT });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();
    using _timers = fakeTimers();

    await userEvent.keyboard("1");
    await expect.element(card("Second")).toBeVisible();
    await advance(300);
    await userEvent.keyboard("{Enter}");
    expect(_toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "That number was for the thread you just left" }),
    );
    await expect.element(card("Second")).toBeVisible();
    await advance(3_000);
    expect(mocks.sent).toEqual([{ threadId: "thread-a", text: "Option 1: Drop the old column" }]);
  });

  it("I ignores a report card, but is off on approval and input cards", async () => {
    const rows = [
      inboxRow("thread-a", "First", { reason: "approval" }),
      inboxRow("thread-b", "Second", { reason: "input" }),
      inboxRow("thread-c", "Third"),
      inboxRow("thread-d", "Fourth"),
    ];
    setup(rows, { "thread-c": OPTIONS_REPORT, "thread-d": OPTIONS_REPORT }, [
      "thread-a",
      "thread-c",
    ]);
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    for (const title of ["First", "Second"]) {
      await expect.element(card(title)).toBeVisible();
      // The run facts belong to a report; a request card shows none.
      await expect.element(page.getByRole("list", { name: "Run facts" })).not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: /^Ignore/ })).toBeDisabled();
      await userEvent.keyboard("i");
      expect(mocks.ignored).toEqual([]);
      await userEvent.keyboard("j");
    }
    await expect.element(card("Third")).toBeVisible();
    await expect.element(page.getByText("1 file changed")).toBeVisible();
    await expect.element(page.getByText(/I ignore/)).toBeVisible();
    await userEvent.keyboard("i");
    expect(mocks.ignored).toEqual(["thread-c"]);
    await expect.element(card("Fourth")).toBeVisible();
  });

  it("offers no Ignore when the server cannot ignore threads", async () => {
    const rows = [inboxRow("thread-a", "First")];
    setup(rows, { "thread-a": OPTIONS_REPORT });
    mocks.supportsIgnore = false;
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    await expect.element(card("First")).toBeVisible();
    await expect.element(page.getByRole("button", { name: /^Ignore/ })).not.toBeInTheDocument();
    await userEvent.keyboard("i");
    expect(mocks.ignored).toEqual([]);
    await expect.element(card("First")).toBeVisible();
  });

  it("Later lists an ignored thread until the next reply, and Back to inbox clears it", async () => {
    const rows = [
      inboxRow("thread-a", "First", { tab: "later", ignoredAt: "2026-11-03T10:00:00.000Z" }),
    ];
    setup(rows, { "thread-a": OPTIONS_REPORT }, [], "later");
    const { screen } = await renderInbox("?tab=later");
    await using _screen = screen;

    await expect.element(page.getByText("Until next reply")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(card("First")).toBeVisible();
    await expect.element(page.getByRole("button", { name: /^Ignore/ })).not.toBeInTheDocument();
    await userEvent.keyboard("e");
    expect(mocks.unignored).toEqual(["thread-a"]);
  });

  it("list rows show the status chip without the word, and a failed run as Blocked", async () => {
    const rows = [
      inboxRow("thread-a", "First", { tab: "done", headline: "Decide: push it?" }),
      inboxRow("thread-b", "Second", {
        tab: "done",
        reason: "failed",
        headline: "Done: all green.",
        summary: "Failed: the provider exited.",
      }),
      inboxRow("thread-c", "Third", { tab: "done", headline: "Tests pass." }),
    ];
    setup(rows, {}, [], "done");
    const { screen } = await renderInbox("?tab=done");
    await using _screen = screen;

    const row = (title: string) => page.getByRole("button", { name: new RegExp(`^${title}`) });
    const shows = (title: string, text: string) =>
      expect.element(row(title).getByText(text, { exact: true })).toBeVisible();
    await shows("First", "Decide");
    await shows("First", "Push it?");
    await shows("Second", "Blocked");
    await shows("Second", "Failed: the provider exited.");
    await shows("Third", "Tests pass.");
    const third = document.querySelectorAll("[data-inbox-row]")[2];
    expect(third?.querySelector("[data-slot='badge']")).toBeNull();
  });

  it("a new-format report shows run facts and fields with Details folded, and no status chip on the card", async () => {
    const rows = [
      inboxRow("thread-a", "First", {
        run: { startedAt: "2026-11-03T10:00:00.000Z", completedAt: "2026-11-03T10:02:05.000Z" },
      }),
    ];
    setup(rows, { "thread-a": DECIDE_REPORT });
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    await expect
      .element(page.getByRole("article").getByText("Decide", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Drop the old column now?", { exact: true })).toBeVisible();
    await expect.element(page.getByText("2m 5s")).toBeVisible();
    await expect.element(page.getByText("Moved every read to the new column.")).toBeVisible();
    await expect.element(page.getByText("The drop cannot be undone.")).toBeVisible();
    const details = page.getByText("The migration ran on a copy first.");
    await expect.element(details).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Details" }));
    await expect.element(details).toBeVisible();
  });

  it("an old-format report keeps its whole body, with no status, fields or Details", async () => {
    const rows = [inboxRow("thread-a", "First")];
    setup(rows, {
      "thread-a": "**Fixed the parser**\n\nDid: moved the cut.\n\n---\n\nMore below the rule.",
    });
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    await expect.element(page.getByText("Fixed the parser")).toBeVisible();
    await expect
      .element(page.getByTestId("markdown"))
      .toHaveTextContent("Did: moved the cut. --- More below the rule.");
    expect(document.querySelector("[data-inbox-card] [data-slot='badge']")).toBeNull();
    expect(document.querySelector("[data-inbox-card] dl")).toBeNull();
    await expect.element(page.getByRole("button", { name: "Details" })).not.toBeInTheDocument();
  });

  it("the question is the title, with its pill, the thread title below, and a folded decided row", async () => {
    const rows = [inboxRow("thread-a", "API errors on sync")];
    setup(rows, {
      "thread-a": [
        "**Decide: add a 2-second wait between API retries?** <sure proven>3 of 3 runs</sure>",
        "- **Cause:** retries are too fast",
        "## Decided myself\n- Added logging for failed requests",
        "## Options\n1. Add the wait everywhere — about 10 min (recommended)\n2. Stop here — <sure untested>logging</sure> only",
      ].join("\n\n"),
    });
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    await expect
      .element(
        page.getByRole("heading", { level: 2, name: "Add a 2-second wait between API retries?" }),
      )
      .toBeVisible();
    await expect.element(page.getByText("API errors on sync", { exact: true })).toBeVisible();
    await expect.element(page.getByText("<sure proven>3 of 3 runs</sure>")).toBeVisible();
    await expect.element(page.getByText("about 10 min", { exact: true })).toBeVisible();
    await expect.element(page.getByText("[untested: logging] only", { exact: true })).toBeVisible();

    const decided = page.getByRole("button", { name: "I decided 1 thing myself" });
    await expect.element(decided).toBeVisible();
    await expect.element(page.getByText('· reply "undo …" to reverse')).toBeVisible();
    const item = page.getByText("- Added logging for failed requests");
    await expect.element(item).not.toBeInTheDocument();
    await userEvent.click(decided);
    await expect.element(item).toBeVisible();
  });

  it("E marks the thread done and moves on, but never on an approval card", async () => {
    const rows = [
      inboxRow("thread-a", "First", { reason: "approval" }),
      inboxRow("thread-b", "Second"),
      inboxRow("thread-c", "Third"),
    ];
    setup(rows, { "thread-b": OPTIONS_REPORT, "thread-c": OPTIONS_REPORT });
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();

    await userEvent.keyboard("e");
    expect(mocks.settled).toEqual([]);
    await userEvent.keyboard("j");
    await expect.element(card("Second")).toBeVisible();
    await userEvent.keyboard("e");
    expect(mocks.settled).toEqual(["thread-b"]);
    await expect.element(card("Third")).toBeVisible();
  });

  it("number keys go to the reply box while it has focus", async () => {
    const rows = [inboxRow("thread-a", "First")];
    setup(rows, { "thread-a": OPTIONS_REPORT });
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();

    await userEvent.keyboard("r");
    await expect.element(page.getByRole("textbox", { name: "Reply" })).toHaveFocus();
    await userEvent.keyboard("1");
    await expect.element(page.getByRole("textbox", { name: "Reply" })).toHaveTextContent("1");
    expect(_toast).not.toHaveBeenCalled();
  });

  it("clears count up with a combo, and the last card leaves inbox zero with the count", async () => {
    const rows = [
      inboxRow("thread-a", "First"),
      inboxRow("thread-b", "Second"),
      inboxRow("thread-c", "Third"),
      inboxRow("thread-d", "Fourth"),
    ];
    setup(rows, Object.fromEntries(rows.map((row) => [row.thread.id, OPTIONS_REPORT])));
    const { screen } = await renderInbox();
    await using _screen = screen;
    await expect.element(card("First")).toBeVisible();
    await expect.element(page.getByText("0 cleared today")).toBeVisible();

    for (const title of ["Second", "Third", "Fourth"]) {
      await userEvent.keyboard("e");
      await expect.element(card(title)).toBeVisible();
    }
    await expect.element(page.getByText("3 cleared today")).toBeVisible();
    await expect.element(page.getByText("Combo ×3")).toBeVisible();
    await expect
      .element(page.getByRole("progressbar", { name: "Cleared today" }))
      .toHaveAttribute("aria-valuenow", "75");

    await userEvent.keyboard("e");
    await expect.element(page.getByRole("heading", { name: "Inbox zero" })).toBeVisible();
    await expect.element(page.getByText("You cleared 4 today")).toBeVisible();
    expect(document.querySelector("article:not([inert] article)")).toBeNull();
  });
});
