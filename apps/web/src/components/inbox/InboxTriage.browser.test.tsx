import type { InboxReason, InboxRow, InboxView } from "@t3tools/client-runtime/state/inbox";
import { RunId, ThreadId } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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
  undos: 0,
}));

/** Resets the shared mock state at the top of each test. */
function setup(
  rows: ReadonlyArray<InboxRow>,
  reports: Record<string, string> = {},
  changed: ReadonlyArray<string> = [],
) {
  mocks.view = { needsYou: rows, inProgress: [], later: [], done: [] };
  mocks.reports = new Map(Object.entries(reports));
  mocks.changed = new Set(changed);
  mocks.sent = [];
  mocks.settled = [];
  mocks.undos = 0;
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
      return { ...mocks.view, needsYou: mocks.view.needsYou.filter((row) => !held.has(row.key)) };
    },
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProject: () => null,
  useQuietThreadShell: () => null,
  // Only the parts of a projection that the card reads.
  useThreadProjection: (ref) =>
    ref === null
      ? null
      : ({
          projection: {
            runtimeRequests: [],
            turnItems: [{ type: "assistant_message", text: mocks.reports.get(ref.threadId) ?? "" }],
            // The run that wrote the report changed one file, for threads listed in `changed`.
            checkpoints: mocks.changed.has(ref.threadId)
              ? [{ runId: "run-1", files: [{ path: "a.ts" }] }]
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
      return { _tag: "Success", value: undefined };
    },
  })) as never,
}));
vi.mock(import("../../hooks/showThreadUndoNotice"), async (original) => ({
  ...(await original()),
  undoLatestThreadAction: () => {
    mocks.undos += 1;
    return true;
  },
}));
// Rendered markdown is not under test; plain text keeps the clamp visible to the assertions.
vi.mock(import("../ChatMarkdown"), () => ({
  default: ((props: { readonly text: string }) => (
    <div data-testid="markdown">{props.text}</div>
  )) as never,
}));
vi.mock(import("./FileTaskDialog"), () => ({ FileTaskDialog: () => <></> }));
vi.mock(import("../chat/ThreadVisitWatermark"), () => ({ ThreadVisitWatermark: () => null }));

const OPTIONS_REPORT =
  "**Done**\n\nIt works.\n\n## Options\n1. Merge it (recommended)\n2. Leave it";

function inboxRow(
  id: string,
  title: string,
  extra: {
    readonly reason?: InboxReason;
    readonly branch?: string;
    readonly summary?: string;
  } = {},
): InboxRow {
  const thread = makeThreadFixture({
    id: ThreadId.make(id),
    title,
    branch: extra.branch ?? null,
    worktreePath: extra.branch ? `/tmp/${id}` : null,
    latestRun: {
      runId: RunId.make("run-1"),
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: null,
      assistantMessageId: null,
    },
  });
  return {
    key: `${thread.environmentId}:${id}`,
    thread,
    tab: "needs-you",
    reason: extra.reason ?? "completed",
    activity: null,
    urgent: false,
    score: 5,
    unread: false,
    filed: false,
    queuePosition: null,
    summary: extra.summary ?? "",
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
  it("list then card: Enter opens the card in place of the list, Esc goes back", async () => {
    const rows = [
      inboxRow("thread-a", "First", { summary: "Snooze survives a restart now." }),
      inboxRow("thread-b", "Second", { summary: "Found it. Merge it?" }),
    ];
    setup(rows, { "thread-a": OPTIONS_REPORT, "thread-b": OPTIONS_REPORT });
    const { screen, router } = await renderInbox();
    await using _screen = screen;

    await expect.element(page.getByText("Snooze survives a restart now.")).toBeVisible();
    await expect.element(page.getByText("Found it. Merge it?")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^First/ }))
      .toHaveAttribute("aria-current", "true");
    expect(document.querySelector("article")).toBeNull();

    await userEvent.keyboard("j");
    await expect
      .element(page.getByRole("button", { name: /^Second/ }))
      .toHaveAttribute("aria-current", "true");
    await userEvent.keyboard("{Enter}");
    await expect.element(card("Second")).toBeVisible();
    expect(document.querySelector('[aria-label="Inbox threads"]')).toBeNull();
    expect(router.state.location.search).toEqual({ thread: rows[1]!.key });

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("list", { name: "Inbox threads" })).toBeVisible();
    expect(document.querySelector("article")).toBeNull();
    expect(router.state.location.search).toEqual({});
    await expect
      .element(page.getByRole("button", { name: /^Second/ }))
      .toHaveAttribute("aria-current", "true");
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

  it("long body is clamped until the toggle shows the whole message", async () => {
    const rows = [inboxRow("thread-a", "First")];
    setup(rows, {
      "thread-a": "**Fixed the parser**\n\nThe cut was off by one.\n\n```ts\nconst cut = 112;\n```",
    });
    const { screen } = await renderInbox(openSearch(rows[0]!));
    await using _screen = screen;

    const toggle = page.getByRole("button", { name: "Show the whole message" });
    await expect.element(toggle).toBeVisible();
    // The matcher compares the whole text, so this also proves the code block is cut.
    await expect.element(page.getByTestId("markdown")).toHaveTextContent("The cut was off by one.");
    await userEvent.click(toggle);
    await expect
      .element(page.getByTestId("markdown"))
      .toHaveTextContent("The cut was off by one. ```ts const cut = 112; ```");
    await expect.element(toggle).not.toBeInTheDocument();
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
      .element(page.getByText("Done: merged locally, and nothing needs you."))
      .toBeVisible();
    await expect.element(page.getByRole("list", { name: "Options" })).not.toBeInTheDocument();
  });

  it("arrows select an option and Enter sends the selected one", async () => {
    const rows = [inboxRow("thread-a", "First")];
    setup(rows, { "thread-a": OPTIONS_REPORT });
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
    await expect.element(page.getByRole("textbox", { name: "Reply" })).toHaveValue("1");
    expect(_toast).not.toHaveBeenCalled();
  });
});
