import {
  EventId,
  NodeId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type CoordinatorAsk,
  type CoordinatorCard,
  CoordinatorNotesError,
  type CoordinatorNotesChange,
  type CoordinatorOption,
  type CoordinatorStrictNote,
} from "@t3tools/contracts/coordinatorNotes";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { emptyCoordinatorNotes } from "@t3tools/shared/coordinatorNotes";
import { orderedTargets } from "@t3tools/shared/pushOrder";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import {
  answerRpc,
  CLAUDE_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  PROJECT_ID,
  pushThreadEvent,
  putThread,
  rejectPendingCommand,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { makeThreadFixture } from "../../test-fixtures";
import { cancelLatestInboxSend, useHeldInboxKeys } from "../inbox/inboxSendHold";
import { toastManager } from "../ui/toast";
import { CoordinatorBubble } from "./CoordinatorBubble";
import { setDraft, useCoordinatorUi } from "./coordinatorUi";
import { type MapMood, type MapSession, nextQuestion } from "./mapModel";
import { checkOfRun, NOTES_NOW, serveNotes, withNotes } from "./notes.testkit";
import { serveUploads, uploadedPicture } from "./pictures.testkit";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer, as in the app tests
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const keyOf = (thread: FakeThread) => `${ENVIRONMENT_ID}:${thread.id}`;

/** A thread whose last message is this report. */
function reporting(name: string, text: string): FakeThread {
  const thread = threadWithHistory(name, 1);
  return {
    ...thread,
    items: thread.items.map((item) =>
      item.type === "assistant_message" ? { ...item, text } : item,
    ),
  };
}

const asking = (name: string, question: string) =>
  reporting(
    name,
    `**${question}**\n\nEvery night we copy data.\n\n## Options\n1. Yes, rent it (recommended)\n2. Leave it out`,
  );

/** A thread that waits for a permission to run `command`. */
function permissionThread(name: string, command: string): FakeThread {
  const thread = threadWithHistory(name, 1);
  const requestId = RuntimeRequestId.make(`${name}-request`);
  const nodeId = NodeId.make(`${name}-node`);
  const last = thread.items.at(-1)!;
  return {
    ...thread,
    items: [
      ...thread.items,
      {
        ...last,
        id: `${name}-approval`,
        nodeId,
        ordinal: last.ordinal + 1,
        type: "approval_request",
        requestId,
        requestKind: "command",
        prompt: command,
      } as unknown as OrchestrationV2TurnItem,
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: ProviderSessionId.make("provider-session"),
        },
        createdAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
        resolvedAt: null,
      },
    ],
  };
}

function session(fake: FakeThread, mood: MapMood = "ask"): MapSession {
  const permission = fake.runtimeRequests !== undefined;
  const isAsking = mood === "ask" || mood === "reading";
  const request = fake.runtimeRequests?.[0];
  const bare = makeThreadFixture({ environmentId: ENVIRONMENT_ID, id: ThreadId.make(fake.id) });
  const thread: MapSession["thread"] = {
    ...bare,
    title: fake.title,
    hasPendingApprovals: permission,
    ...(isAsking ? { awaitsUser: true as const } : {}),
    latestRun: {
      runId: fake.runs.at(-1)!.id,
      status: "completed" as const,
      requestedAt: null,
      startedAt: null,
      completedAt: null,
      assistantMessageId: null,
    },
    source: { ...bare.source, pendingRuntimeRequest: request ?? null },
  };
  const key = keyOf(fake);
  return {
    key,
    ref: { environmentId: ENVIRONMENT_ID, threadId: thread.id },
    projectKey: "project",
    projectTitle: "render",
    title: thread.title,
    mood,
    permission: isAsking && permission,
    label: isAsking ? "Needs you" : "Working",
    since: null,
    offers: false,
    isChecked: false,
    checkerId: null,
    woke: false,
    progress: null,
    summary: "",
    row: {
      key,
      thread,
      tab: isAsking ? "needs-you" : "in-progress",
      reason: isAsking ? (permission ? "approval" : "completed") : null,
      activity: isAsking ? null : "working",
      urgent: false,
      score: 0,
      unread: false,
      filed: false,
      queuePosition: null,
      summary: "",
    },
    thread,
    subs: [],
    sites: [],
  };
}

function Map(props: { readonly sessions: ReadonlyArray<MapSession> }) {
  const open = useCoordinatorUi((state) => state.open);
  return (
    <AppAtomRegistryProvider>
      <div className="relative h-150">
        {open === null ? (
          <p>No bubble</p>
        ) : (
          <CoordinatorBubble
            key={open}
            open={open}
            sessions={props.sessions}
            onSize={() => undefined}
          />
        )}
      </div>
    </AppAtomRegistryProvider>
  );
}

/** The answers that the server does not have yet. Their questions stay out of the line. */
function OnTheWay() {
  return <p>On the way: {useHeldInboxKeys().size}</p>;
}

const show = (key: string | null) => act(() => useCoordinatorUi.setState({ open: key }));
const question = (name: string | RegExp) => page.getByRole("heading", { name });
const sentTexts = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "message.dispatch" ? [command.text.split("\n\n[")[0]] : [],
  );

/** Resets the shared store. The clock stands still until the test moves it. */
function setup(open: FakeThread) {
  localStorage.clear();
  useCoordinatorUi.setState({
    open: keyOf(open),
    about: false,
    later: [],
    drafts: {},
    notes: {},
    chat: false,
    chatText: "",
    model: null,
    answeredAt: null,
    carry: null,
  });
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  let at = 0;
  return {
    /** The time in which a question can be read. */
    read: () => void now.mockReturnValue((at += 700)),
    [Symbol.dispose]: () => now.mockRestore(),
  };
}

describe("the bubble of a question", () => {
  it("sends the pressed option once, and a fast second key does not answer the next question", async () => {
    const first = asking("pick-a", "Rent a server?");
    const second = asking("pick-b", "Delete the files?");
    using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
    using _clock = setup(first);
    await using _screen = await render(<Map sessions={[session(first), session(second)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();
    await expect.element(page.getByText("Every night we copy data.")).toBeVisible();
    await expect.element(page.getByText("1 of 2")).toBeVisible();

    // Pressed before anybody could read it.
    await userEvent.keyboard("2");
    expect(cancelLatestInboxSend()).toBeNull();

    // Its clock starts at 0 too.
    using _timers = fakeTimers();
    vi.advanceTimersByTime(700);
    await userEvent.keyboard("22");
    await act(() => vi.advanceTimersByTimeAsync(220));
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(useCoordinatorUi.getState().answeredAt).not.toBeNull();

    await show(keyOf(second));
    await expect.element(question("Delete the files?")).toBeVisible();
    await userEvent.keyboard("1");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(sentTexts()).toEqual(["Option 2: Leave it out"]));
    expect(cancelLatestInboxSend()).toBeNull();
  });

  it("sends own words, and Undo opens the question again with them", async () => {
    const thread = asking("words-a", "Rent a server?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();
    clock.read();

    await userEvent.keyboard("r");
    // A number in the field is a word, and Esc leaves the field but not the words.
    await userEvent.keyboard("2 servers{Escape}");
    const field = page.getByRole("textbox", { name: "Answer in your own words" });
    await expect.element(field).toHaveTextContent("2 servers");
    await expect.element(field).not.toHaveFocus();
    await userEvent.keyboard("r{Enter}");
    await expect.element(page.getByText("No bubble")).toBeVisible();

    await act(() => cancelLatestInboxSend());
    await expect.element(question("Rent a server?")).toBeVisible();
    await expect.element(field).toHaveTextContent("2 servers");
    expect(dispatchedCommands()).toEqual([]);
  });

  it("sends the decision on a permission, and says so when it did not arrive", async () => {
    const thread = permissionThread("allow-a", "rm -rf ./old-test-files");
    using _environment = installFakeEnvironment([thread]);
    using clock = setup(thread);
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await using _screen = await render(
      <>
        <Map sessions={[session(thread)]} />
        <OnTheWay />
      </>,
    );
    await expect.element(page.getByText("rm -rf ./old-test-files")).toBeVisible();
    await expect.element(page.getByText("Recommended")).not.toBeInTheDocument();
    clock.read();

    await userEvent.keyboard("3");
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(dispatchedCommands()).toMatchObject([
      { type: "runtime-request.respond", requestId: "allow-a-request", decision: "decline" },
    ]);
    // A slow server must not bring the answered question back.
    await expect.element(page.getByText("On the way: 1")).toBeVisible();
    await rejectPendingCommand("The session is gone");
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" })),
    );
    await expect.element(page.getByText("On the way: 0")).toBeVisible();
  });

  it("asks with the words that stand with the options, and keeps the rest under More", async () => {
    const thread = reporting(
      "words-b",
      "**SHOP > SERVER > READY TO RENT**\n\n---\n\n**The new server is ready.**\n\n## Options\n\nThe old one is **full**.\n\n**Rent the new one?**\n\n1. Rent it: It costs 40 € a month. (recommended)\n2. Leave it out",
    );
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question("Rent the new one?")).toBeVisible();
    await expect.element(page.getByText("The old one is full.")).toBeVisible();
    await expect.element(page.getByText("It costs 40 € a month.", { exact: true })).toBeVisible();
    await expect.element(page.getByText("SHOP > SERVER")).not.toBeInTheDocument();

    await userEvent.keyboard("o");
    await expect.element(page.getByText("SHOP > SERVER > READY TO RENT")).toBeVisible();
    await expect.element(page.getByText("The new server is ready.")).toBeVisible();

    using _timers = fakeTimers();
    vi.advanceTimersByTime(700);
    await userEvent.keyboard("1");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() =>
      expect(sentTexts()).toEqual(["Option 1: Rent it: It costs 40 € a month."]),
    );
  });

  it("goes on without sending when the question was answered elsewhere, then closes", async () => {
    const first = asking("else-a", "Rent a server?");
    const second = asking("else-b", "Delete the files?");
    using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
    using _clock = setup(first);
    await using screen = await render(<Map sessions={[session(first), session(second)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();

    await screen.rerender(<Map sessions={[session(first, "working"), session(second)]} />);
    await expect.element(question("Delete the files?")).toBeVisible();
    // Its session left the map.
    await screen.rerender(<Map sessions={[session(first, "working")]} />);
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(cancelLatestInboxSend()).toBeNull();
    expect(dispatchedCommands()).toEqual([]);
  });

  it("keeps own words with their session when its question is answered elsewhere", async () => {
    const first = asking("cut-a", "Rent a server?");
    const second = asking("cut-b", "Delete the files?");
    using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
    using clock = setup(first);
    await using screen = await render(<Map sessions={[session(first), session(second)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();
    clock.read();
    await userEvent.keyboard("rtake ");
    await screen.rerender(<Map sessions={[session(first, "working"), session(second)]} />);
    clock.read();
    await userEvent.keyboard("2 of them");
    const field = page.getByRole("textbox", { name: "Answer in your own words" });
    await expect.element(field).toHaveTextContent("take 2 of them");
    await expect.element(page.getByText(/does not wait for an answer any more/)).toBeVisible();
    await expect.element(question("Delete the files?")).not.toBeInTheDocument();

    using _timers = fakeTimers();
    vi.advanceTimersByTime(5_000);
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveTextContent("");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(sentTexts()).toEqual(["take 2 of them"]));
    expect(dispatchedCommands()).toMatchObject([{ threadId: "cut-a" }]);
    await expect.element(page.getByText("No bubble")).toBeVisible();
  });

  it("opens no other question while the user writes to a session that leaves the map", async () => {
    const first = asking("gone-a", "Rent a server?");
    const second = asking("gone-b", "Delete the files?");
    using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
    using clock = setup(first);
    await using screen = await render(<Map sessions={[session(first), session(second)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();
    clock.read();
    await userEvent.keyboard("r");
    await screen.rerender(<Map sessions={[session(second)]} />);
    await expect.element(page.getByText("No bubble")).toBeVisible();
  });

  it("gives the second permission of a session its own time to be read", async () => {
    const first = permissionThread("two-a", "ls ./docs");
    const extra = permissionThread("two-b", "rm -rf ./everything");
    const [request] = first.runtimeRequests!;
    const last = first.items.at(-1)!;
    const both: FakeThread = {
      ...first,
      items: [
        ...first.items,
        { ...extra.items.at(-1)!, threadId: last.threadId, ordinal: last.ordinal + 1 },
      ],
      runtimeRequests: [request!, ...extra.runtimeRequests!],
    };
    using _environment = installFakeEnvironment([both], { acceptCommands: true });
    using clock = setup(both);
    await using _screen = await render(<Map sessions={[session(both)]} />);
    await expect.element(page.getByText("ls ./docs")).toBeVisible();
    clock.read();
    await userEvent.keyboard("{ArrowDown}");

    const resolvedAt = DateTime.makeUnsafe("2026-03-17T19:13:00.000Z");
    await act(() =>
      pushThreadEvent({
        id: EventId.make("two-a-answered"),
        type: "runtime-request.updated",
        threadId: ThreadId.make("two-a"),
        occurredAt: resolvedAt,
        payload: { ...request!, status: "resolved", resolvedAt },
      }),
    );
    await expect.element(page.getByText("rm -rf ./everything")).toBeVisible();
    // Meant for the first command: nobody can have read the second one yet.
    await userEvent.keyboard("1");
    expect(dispatchedCommands()).toEqual([]);
    clock.read();
    await userEvent.keyboard("{Enter}");
    expect(dispatchedCommands()).toEqual([]);
    await userEvent.keyboard("3");
    expect(dispatchedCommands()).toMatchObject([
      { type: "runtime-request.respond", requestId: "two-b-request", decision: "decline" },
    ]);
  });

  it("puts a question off with L and shows the next one, and Its work leads there and back", async () => {
    const first = asking("later-a", "Rent a server?");
    const second = asking("later-b", "Delete the files?");
    using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
    using _clock = setup(first);
    await using screen = await render(<Map sessions={[session(first), session(second)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();
    await userEvent.keyboard("l");
    await expect.element(question("Delete the files?")).toBeVisible();
    const { later } = useCoordinatorUi.getState();
    expect(nextQuestion([session(first)], later)).toBeNull();
    // Its next question was not put off.
    const again = { ...session(first), since: "2026-03-17T21:00:00.000Z" };
    expect(nextQuestion([again], later)).toBe(keyOf(first));

    await userEvent.click(page.getByRole("button", { name: "Its work" }));
    await expect.element(question("Thread later-b")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Back to the question" }));
    await expect.element(question("Delete the files?")).toBeVisible();

    await screen.rerender(<Map sessions={[session(second)]} />);
    await userEvent.keyboard("l");
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(dispatchedCommands()).toEqual([]);
  });
});

describe("the message box of a session", () => {
  const box = () => page.getByRole("textbox", { name: "Message this session" });

  it("sends what is typed, stays open, and Undo gives the words back", async () => {
    const thread = asking("chat-a", "Rent a server?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread, "working")]} />);
    await expect.element(box()).toHaveFocus();
    await userEvent.keyboard("Use the blue one{Enter}");
    await expect.element(box()).toHaveTextContent("");
    await act(() => cancelLatestInboxSend());
    await expect.element(box()).toHaveTextContent("Use the blue one");
    expect(dispatchedCommands()).toEqual([]);

    using _timers = fakeTimers();
    await userEvent.keyboard("{Enter}");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(sentTexts()).toEqual(["Use the blue one"]));
    await expect.element(box()).toHaveTextContent("");
  });

  it("keeps the words while the session starts to ask, and after the bubble closed", async () => {
    const thread = asking("chat-b", "Rent a server?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using clock = setup(thread);
    await using screen = await render(<Map sessions={[session(thread, "working")]} />);
    await expect.element(box()).toHaveFocus();
    await userEvent.keyboard("Take ");
    await screen.rerender(<Map sessions={[session(thread)]} />);
    clock.read();
    await userEvent.keyboard("2 of them");
    await expect.element(box()).toHaveTextContent("Take 2 of them");
    expect(cancelLatestInboxSend()).toBeNull();

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("No bubble")).toBeVisible();
    await act(() => useCoordinatorUi.setState({ open: keyOf(thread), about: false }));
    await expect.element(question("Rent a server?")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Its work" }));
    await expect.element(box()).toHaveTextContent("Take 2 of them");
  });

  it("gives the words back when the message did not arrive", async () => {
    const thread = asking("chat-c", "Rent a server?");
    using _environment = installFakeEnvironment([thread]);
    using _clock = setup(thread);
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await using _screen = await render(<Map sessions={[session(thread, "working")]} />);
    await expect.element(box()).toHaveFocus();
    using _timers = fakeTimers();
    await userEvent.keyboard("Use the blue one{Enter}");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(sentTexts()).toEqual(["Use the blue one"]));
    await userEvent.keyboard("And be quick");
    await rejectPendingCommand("The session is gone");
    await expect.element(box()).toHaveTextContent("Use the blue oneAnd be quick");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("says why a session that waits for a permission takes no message", async () => {
    const thread = permissionThread("chat-d", "ls ./docs");
    using _environment = installFakeEnvironment([thread]);
    using _clock = setup(thread);
    useCoordinatorUi.setState({ about: true });
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(page.getByText("Answer the request first.")).toBeVisible();
    await expect.element(box()).not.toBeInTheDocument();
  });

  it("shows many localhosts as their number until you open it", async () => {
    const thread = threadWithHistory("busy", 1);
    using _environment = installFakeEnvironment([thread]);
    using _clock = setup(thread);
    const sites = [3000, 3001, 3002, 3003].map((port) => ({
      key: `site:${port}`,
      environmentId: ENVIRONMENT_ID,
      host: "localhost",
      port,
      pid: null,
      url: `http://localhost:${port}`,
      processName: "node",
    }));
    await using _screen = await render(
      <Map sessions={[{ ...session(thread, "working"), sites }]} />,
    );
    const count = page.getByRole("button", { name: "4 localhosts" });
    await expect.element(count).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText("localhost:3000")).not.toBeInTheDocument();
    await userEvent.click(count);
    await expect.element(page.getByRole("button", { name: "Open localhost:3003" })).toBeVisible();
  });
});

/** What the coordinator has for the question of `thread`. */
function askFor(
  thread: FakeThread,
  state: CoordinatorAsk["state"],
  card: Partial<CoordinatorCard> = {},
): CoordinatorAsk {
  return {
    threadId: ThreadId.make(thread.id),
    askId: thread.runtimeRequests?.[0]?.id ?? thread.runs.at(-1)!.id,
    at: "2026-03-17T19:12:28.000Z",
    state,
    needsUser: true,
    cards:
      state === "ready"
        ? [
            {
              questionId: null,
              title: "Rent a small Czech server?",
              lines: ["Ours in Germany is blocked."],
              catch: "It costs 5 € a month.",
              picture: null,
              options: [
                choice(2, "Leave the site out"),
                choice(1, "Rent the server", { recommended: true }),
              ],
              verdict: null,
              facts: [],
              why: "It is the only way to get the data.",
              meanwhile: "It works on the other sites.",
              ...card,
            },
          ]
        : [],
  };
}

const choice = (
  original: number,
  label: string,
  more: Partial<CoordinatorOption> = {},
): CoordinatorOption => ({
  original,
  reply: null,
  label,
  happens: `What happens with ${label}.`,
  recommended: false,
  final: null,
  ...more,
});

describe("a question in plain words", () => {
  const answer = (name: RegExp) => page.getByRole("button", { name });

  it("shows the words of the coordinator and sends the session's own option", async () => {
    const thread = asking("plain-a", "Go with approach B?");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({
      asks: [
        askFor(thread, "ready", {
          picture: {
            image: null,
            rows: [
              { from: "Germany, today", to: "4 Czech sites", works: false },
              { from: "Czech Republic", to: "4 Czech sites", works: true },
            ],
          },
        }),
      ],
    });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question("Rent a small Czech server?")).toBeVisible();
    await expect.element(page.getByText("It costs 5 € a month.")).toBeVisible();
    await expect
      .element(page.getByRole("img", { name: /Germany, today to 4 Czech sites: does not work/ }))
      .toBeVisible();
    await expect.element(page.getByText("Every night we copy data.")).not.toBeInTheDocument();

    await userEvent.keyboard("o");
    await expect.element(page.getByText("It is the only way to get the data.")).toBeVisible();
    await expect.element(page.getByText("Every night we copy data.")).toBeVisible();

    using _timers = fakeTimers();
    vi.advanceTimersByTime(700);
    await userEvent.keyboard("2");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(sentTexts()).toEqual(["Option 1: Yes, rent it"]));
  });

  it("shows what could come next for a finished session, and sends the choice", async () => {
    const thread = asking("next-a", "The new page is ready.");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({ asks: [{ ...askFor(thread, "ready"), needsUser: false }] });
    using clock = setup(thread);
    const finished: MapSession = {
      ...session(thread),
      mood: "done",
      label: "What next?",
      offers: true,
    };
    await using _screen = await render(
      <Map sessions={[finished, session(asking("next-b", "Q"))]} />,
    );
    await expect.element(question("Rent a small Czech server?")).toBeVisible();
    await expect.element(answer(/Leave the site out/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: /Later/ })).toBeEnabled();
    clock.read();
    await userEvent.click(answer(/Rent the server/));
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(cancelLatestInboxSend()).not.toBeNull();
  });

  it("shows the words that an answer of the coordinator sends", async () => {
    const thread = asking("plain-h", "Go with approach B?");
    using _environment = installFakeEnvironment([thread], withNotes);
    const reply = "Use it for a week.";
    serveNotes({
      asks: [
        askFor(thread, "ready", {
          options: [choice(1, "Buy one"), { ...choice(1, "Try it first"), original: null, reply }],
        }),
      ],
    });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(answer(/Try it first.*It sends: “Use it for a week\.”$/)).toBeVisible();
    await expect.element(answer(/Buy one/)).toBeVisible();
    await expect.element(answer(/Buy one.*It sends/)).not.toBeInTheDocument();
  });

  it("keeps the session's own words when the card belongs to an older question", async () => {
    const thread = asking("plain-b", "Go with approach B?");
    using _environment = installFakeEnvironment([thread], withNotes);
    const notes = serveNotes({ asks: [{ ...askFor(thread, "ready"), askId: "an-older-run" }] });
    using clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question("Go with approach B?")).toBeVisible();
    clock.read();

    // The words change under the eyes of the user, so a key for the old ones must not count.
    await act(() => notes.put({ asks: [askFor(thread, "ready")] }));
    await expect.element(question("Rent a small Czech server?")).toBeVisible();
    await userEvent.keyboard("1");
    expect(cancelLatestInboxSend()).toBeNull();
  });

  it("shows if a permission is safe, and lets it out only after a second press", async () => {
    const thread = permissionThread("plain-c", "rm -rf ./old-test-files");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({
      asks: [
        askFor(thread, "ready", {
          title: "Delete 1200 old test files?",
          verdict: "It is harmless, but the files are gone for good.",
          facts: [
            { text: "Only its own files", ok: true },
            { text: "No copy is left", ok: false },
            { text: "Nothing is sent", ok: true },
          ],
          options: [
            choice(1, "Allow it once", { final: "Yes, delete all 1200 for good" }),
            choice(2, "Do not allow it", { recommended: true }),
          ],
        }),
      ],
    });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question(/Delete 1200 old test files/)).toBeVisible();
    await expect.element(page.getByText("No copy is left")).toBeVisible();
    await expect
      .element(page.getByText("This one waits for you, however long it takes."))
      .toBeVisible();
    await expect.element(page.getByText("Allow for this session")).not.toBeInTheDocument();
    await expect.element(page.getByText("rm -rf ./old-test-files")).not.toBeInTheDocument();
    await userEvent.keyboard("o");
    await expect.element(page.getByText("rm -rf ./old-test-files")).toBeVisible();

    using _timers = fakeTimers();
    // Far past the page's own age, so every press counts at the time of this clock.
    vi.advanceTimersByTime(10_000_000);
    await userEvent.keyboard("1");
    await expect.element(answer(/Yes, delete all 1200 for good/)).toBeVisible();
    // Esc takes only the first press back, and the question stays.
    await userEvent.keyboard("{Escape}");
    await expect.element(answer(/Allow it once/)).toBeVisible();
    vi.advanceTimersByTime(700);
    // The second one comes too fast to be meant.
    await userEvent.keyboard("11");
    await expect.element(answer(/Yes, delete all 1200 for good/)).toBeVisible();
    vi.advanceTimersByTime(700);
    await userEvent.keyboard("1");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await expect.element(page.getByText("No bubble")).toBeVisible();
    // Undo is still possible, so no next question may open.
    expect(useCoordinatorUi.getState().answeredAt).toBeNull();
    expect(dispatchedCommands()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toMatchObject([
        { type: "runtime-request.respond", requestId: "plain-c-request", decision: "accept" },
      ]),
    );
    expect(useCoordinatorUi.getState().answeredAt).not.toBeNull();
  });

  it("takes a last answer back with Undo, and forgets the first press for another option", async () => {
    const thread = asking("plain-d", "Go with approach B?");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({
      asks: [
        askFor(thread, "ready", {
          options: [
            choice(1, "Delete it", { final: "Yes, delete it for good" }),
            choice(2, "Keep it", { recommended: true }),
          ],
        }),
      ],
    });
    using clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question("Rent a small Czech server?")).toBeVisible();
    clock.read();
    await userEvent.click(answer(/Delete it/));
    await expect.element(answer(/Yes, delete it for good/)).toBeVisible();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(answer(/What happens with Delete it/)).toBeVisible();
    clock.read();
    await userEvent.click(answer(/Delete it/));
    clock.read();
    await userEvent.click(answer(/Yes, delete it for good/));
    await expect.element(page.getByText("No bubble")).toBeVisible();
    await act(() => cancelLatestInboxSend());
    await expect.element(answer(/What happens with Delete it/)).toBeVisible();
    expect(dispatchedCommands()).toEqual([]);
  });

  it("lets the answer to a permission out only when the coordinator has let go of it", async () => {
    const thread = permissionThread("plain-g", "rm -rf ./old-test-files");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({ asks: [askFor(thread, "reading")] });
    const isFree = Deferred.makeUnsafe<never, CoordinatorNotesError>();
    const asked: CoordinatorNotesChange[] = [];
    using _slow = answerRpc(WS_METHODS.coordinatorNotesChange, (change: CoordinatorNotesChange) => {
      asked.push(change);
      return Deferred.await(isFree);
    });
    using clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread, "reading")]} />);
    await expect.element(page.getByText("rm -rf ./old-test-files")).toBeVisible();
    clock.read();
    await userEvent.keyboard("3");
    await vi.waitFor(() => expect(asked).toMatchObject([{ type: "mine" }]));
    expect(dispatchedCommands()).toEqual([]);
    // The answer goes out all the same when the coordinator does not hear of it.
    await act(() =>
      Deferred.doneUnsafe(isFree, Effect.fail(new CoordinatorNotesError({ message: "No" }))),
    );
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toMatchObject([
        { type: "runtime-request.respond", decision: "decline" },
      ]),
    );
  });

  it("asks a form one question at a time, and a last answer in it holds the whole form", async () => {
    const waiting = permissionThread("plain-form", "x");
    const options = ["Small", "Big"].map((label) => ({ label, value: label, description: label }));
    const thread: FakeThread = {
      ...waiting,
      items: waiting.items.map((item) =>
        item.type === "approval_request"
          ? ({
              ...item,
              type: "user_input_request",
              questions: ["size", "files"].map((id) => ({
                id,
                header: id,
                question: `Which ${id}?`,
                options,
                multiSelect: false,
              })),
            } as unknown as OrchestrationV2TurnItem)
          : item,
      ),
      runtimeRequests: waiting.runtimeRequests!.map((request) => ({
        ...request,
        kind: "user_input" as const,
      })),
    };
    using _environment = installFakeEnvironment([thread], withNotes);
    const one = askFor(thread, "ready").cards[0]!;
    serveNotes({
      asks: [
        {
          ...askFor(thread, "ready"),
          cards: [
            {
              ...one,
              questionId: "size",
              title: "How big?",
              options: [
                choice(2, "The big one", { final: "Yes, the big one for good" }),
                choice(1, "The small one", { recommended: true }),
              ],
            },
            {
              ...one,
              questionId: "files",
              title: "How many files?",
              options: [choice(2, "Many files", { recommended: true }), choice(1, "Few files")],
            },
          ],
        },
      ],
    });
    using clock = setup(thread);
    const waits = session(thread);
    await using _screen = await render(
      <Map
        sessions={[
          {
            ...waits,
            permission: false,
            thread: { ...waits.thread, hasPendingApprovals: false, hasPendingUserInput: true },
            row: {
              ...waits.row,
              reason: "input",
              thread: {
                ...waits.row.thread,
                hasPendingApprovals: false,
                hasPendingUserInput: true,
              },
            },
          },
        ]}
      />,
    );
    await expect.element(question("How big?")).toBeVisible();
    clock.read();
    await userEvent.click(answer(/The big one/));
    clock.read();
    await userEvent.click(answer(/Yes, the big one for good/));
    await expect.element(question("How many files?")).toBeVisible();
    clock.read();
    using _timers = fakeTimers();
    vi.advanceTimersByTime(10_000_000);
    await userEvent.click(answer(/Many files/));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(dispatchedCommands()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toMatchObject([
        { type: "runtime-request.respond", answers: { size: "Big", files: "Big" } },
      ]),
    );
  });

  it("tells the coordinator first when the user answers what it still reads", async () => {
    const thread = asking("plain-e", "Go with approach B?");
    using _environment = installFakeEnvironment([thread], withNotes);
    const notes = serveNotes({ asks: [askFor(thread, "reading")] });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread, "reading")]} />);
    await expect.element(question("Go with approach B?")).toBeVisible();
    await expect
      .element(page.getByText("The coordinator reads it. You can answer it yourself."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: /Later/ })).toBeDisabled();

    using _timers = fakeTimers();
    vi.advanceTimersByTime(700);
    await userEvent.keyboard("2");
    await vi.waitFor(() =>
      expect(notes.changes).toEqual([
        { type: "mine", threadId: "plain-e", askId: "plain-e-run-0", commandsBefore: 0 },
      ]),
    );
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(sentTexts()).toEqual(["Option 2: Leave it out"]));
  });
});

describe("the check of finished work", () => {
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  const saved = (notes: ReturnType<typeof serveNotes>) =>
    notes.changes.map(({ commandsBefore: _, ...change }) => change);
  const faults = [
    { what: "The button is hidden on a phone", how: "Push to production, then open it." },
    { what: "One error has no text", how: "Send an empty form." },
  ];
  const finished = (thread: FakeThread): MapSession => ({
    ...session(thread),
    mood: "done",
    label: "Done",
  });
  const usedUp = { ...emptyCoordinatorNotes.checking, perDay: 30, started: [NOTES_NOW] };

  it("asks the user after the last round, and sends the faults once more", async () => {
    const thread = asking("stuck-a", "The new page is ready.");
    const other = asking("stuck-b", "Delete the files?");
    using _environment = installFakeEnvironment([thread, other], withNotes);
    serveNotes({ checks: [checkOfRun(thread, "stuck", { round: 3, faults })] });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread), session(other)]} />);
    await expect.element(question(/^Still 2 faults after 3 rounds/)).toBeVisible();
    await expect.element(page.getByText("The button is hidden on a phone")).toBeVisible();
    await expect.element(page.getByText("One error has no text")).toBeVisible();
    await expect.element(page.getByText("1 of 2")).toBeVisible();
    // What the session itself offers comes back only when the faults are decided.
    await expect.element(button(/Yes, rent it/)).not.toBeInTheDocument();

    using _timers = fakeTimers();
    vi.advanceTimersByTime(700);
    await userEvent.keyboard("1");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(sentTexts()).toHaveLength(1));
    const [text] = sentTexts();
    expect(text).toContain("Send an empty form.");
    // The checker wrote these words, so they must never open the push lock.
    expect([...(orderedTargets(text!) ?? [])]).toEqual([]);
  });

  it("takes the work with its faults, and Undo asks again", async () => {
    const thread = asking("stuck-c", "The new page is ready.");
    using _environment = installFakeEnvironment([thread], withNotes);
    const notes = serveNotes({ checks: [checkOfRun(thread, "stuck", { round: 3, faults })] });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question(/^Still 2 faults/)).toBeVisible();
    using _timers = fakeTimers();
    vi.advanceTimersByTime(700);
    await userEvent.keyboard("2");
    await act(() => vi.advanceTimersByTimeAsync(220));
    await expect.element(page.getByText("No bubble")).toBeVisible();
    await act(() => cancelLatestInboxSend());
    await expect.element(question(/^Still 2 faults/)).toBeVisible();
    expect(notes.changes).toEqual([]);

    vi.advanceTimersByTime(700);
    await userEvent.keyboard("2");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() =>
      expect(saved(notes)).toEqual([{ type: "check-accept", threadId: "stuck-c" }]),
    );
    expect(dispatchedCommands()).toEqual([]);
  });

  it("shows a request of the session before the faults", async () => {
    const thread = permissionThread("stuck-d", "ls ./docs");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({ checks: [checkOfRun(thread, "stuck", { round: 3, faults })] });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(page.getByText("ls ./docs")).toBeVisible();
    await expect.element(button(/^3 ?Decline/)).toBeVisible();
    await expect.element(question(/^Still 2 faults/)).not.toBeInTheDocument();
  });

  it("opens the checker, and shows what it found when it is over", async () => {
    const thread = asking("check-a", "The new page is ready.");
    using _environment = installFakeEnvironment([thread], withNotes);
    const checkerId = ThreadId.make("checker-1");
    const notes = serveNotes({ checks: [checkOfRun(thread, "checking", { round: 2, checkerId })] });
    using _clock = setup(thread);
    await using screen = await render(<Map sessions={[finished(thread)]} />);
    await expect.element(page.getByText(/Round 2 of 3/)).toBeVisible();
    await userEvent.click(button("Watch it"));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/checker-1`),
    );
    await act(() =>
      notes.put({
        checks: [
          checkOfRun(thread, "good", {
            checkerId,
            summary: "I found no faults.",
            proof: ["I pressed every button on a phone."],
          }),
        ],
      }),
    );
    await expect.element(page.getByText("I found no faults.")).toBeVisible();
    const proof = page.getByText("I pressed every button on a phone.");
    await expect.element(proof).not.toBeInTheDocument();
    await userEvent.click(button("How it was tested"));
    await expect.element(proof).toBeVisible();
    await expect.element(button("Watch it")).not.toBeInTheDocument();
  });

  it("shows the good check with what could come next", async () => {
    const thread = asking("check-b", "The new page is ready.");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({
      asks: [{ ...askFor(thread, "ready"), needsUser: false }],
      checks: [checkOfRun(thread, "good", { summary: "I found no faults.", proof: ["I looked."] })],
    });
    using _clock = setup(thread);
    await using _screen = await render(
      <Map sessions={[{ ...finished(thread), offers: true, label: "What next?" }]} />,
    );
    await expect.element(question("Rent a small Czech server?")).toBeVisible();
    await expect.element(page.getByText("I found no faults.")).toBeVisible();
  });

  it("says what the session mends while it works, but nothing about an older good check", async () => {
    const thread = asking("check-c", "The new page is ready.");
    const older = { runId: "check-c-an-older-run" };
    using _environment = installFakeEnvironment([thread], withNotes);
    const notes = serveNotes({ checks: [checkOfRun(thread, "faults", { ...older, faults })] });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread, "working")]} />);
    await expect.element(page.getByText("One error has no text")).toBeVisible();
    await act(() =>
      notes.put({ checks: [checkOfRun(thread, "good", { ...older, summary: "No faults." })] }),
    );
    await expect.element(page.getByText("One error has no text")).not.toBeInTheDocument();
    await expect.element(page.getByText("No faults.")).not.toBeInTheDocument();
  });

  it("says nothing about the faults once the user gave a newer task", async () => {
    const thread = asking("check-d", "The new page is ready.");
    using _environment = installFakeEnvironment([thread], withNotes);
    const older = checkOfRun(thread, "faults", { runId: "check-d-an-older-run", faults });
    serveNotes({ checks: [older] });
    using _clock = setup(thread);
    const working = session(thread, "working");
    const latestUserAuthoredMessageAt = new Date(Date.parse(older.at) + 1).toISOString();
    const row = { ...working.row, thread: { ...working.row.thread, latestUserAuthoredMessageAt } };
    await using _screen = await render(<Map sessions={[{ ...working, row }]} />);
    await expect.element(page.getByRole("heading", { name: working.title })).toBeVisible();
    await expect.element(page.getByText("One error has no text")).not.toBeInTheDocument();
  });

  it.each([
    ["Check again", "unsure", { type: "check-again", threadId: "again-unsure" }],
    ["Check 30 more", "held", { type: "check-more" }],
  ] as const)("starts what did not happen: %s", async (name, state, change) => {
    const thread = asking(`again-${state}`, "The new page is ready.");
    using _environment = installFakeEnvironment([thread], withNotes);
    const summary = "Nothing starts here.";
    const notes = serveNotes({
      checking: usedUp,
      checks: [checkOfRun(thread, state, { summary })],
    });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[finished(thread)]} />);
    await userEvent.click(button(name));
    await expect.element(page.getByText("Waits for a free checker")).toBeVisible();
    await expect.element(button(name)).not.toBeInTheDocument();
    await vi.waitFor(() => expect(saved(notes)).toEqual([change]));
  });

  it("counts on the coordinator what nobody could check today", async () => {
    const thread = asking("held-a", "The new page is ready.");
    using _environment = installFakeEnvironment([thread], withNotes);
    const held = checkOfRun(thread, "held");
    const notes = serveNotes({
      checking: usedUp,
      checks: [held, { ...held, threadId: ThreadId.make("held-b") }],
    });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[finished(thread)]} />);
    await show("@coord");
    await expect.element(page.getByText(/^2 results are not checked yet/)).toBeVisible();
    await userEvent.click(button("Check 30 more"));
    await expect.element(page.getByText(/not checked yet/)).not.toBeInTheDocument();
    await vi.waitFor(() => expect(saved(notes)).toEqual([{ type: "check-more" }]));
  });
});

describe("an answer that comes after the coordinator's", () => {
  const tooLate = {
    title: "The coordinator answered this a moment ago",
    description: "You find it under Decided, and you can take it back there.",
  };
  const refuseMine = () =>
    answerRpc(WS_METHODS.coordinatorNotesChange, () =>
      Effect.fail(new CoordinatorNotesError({ message: "Too late", isAnswered: true })),
    );
  const field = () => page.getByRole("textbox", { name: "Answer in your own words" });

  it("does not send the pressed option of a message", async () => {
    const thread = asking("late-a", "Go with approach B?");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({ asks: [askFor(thread, "reading")] });
    using _refused = refuseMine();
    using toast = vi.spyOn(toastManager, "add");
    using _clock = setup(thread);
    await using _screen = await render(
      <>
        <Map sessions={[session(thread, "reading")]} />
        <OnTheWay />
      </>,
    );
    await expect.element(question("Go with approach B?")).toBeVisible();
    using _timers = fakeTimers();
    vi.advanceTimersByTime(10_000_000);
    await userEvent.keyboard("2");
    await expect.element(page.getByText("On the way: 1")).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await expect.element(page.getByText("On the way: 0")).toBeVisible();
    expect(dispatchedCommands()).toEqual([]);
    expect(toast.mock.calls.filter(([{ title }]) => title === tooLate.title)).toMatchObject([
      [tooLate],
    ]);
  });

  it("does not send the decision on a request, which has no time for Undo", async () => {
    const thread = permissionThread("late-b", "ls");
    using _environment = installFakeEnvironment([thread], withNotes);
    serveNotes({ asks: [askFor(thread, "reading")] });
    using _refused = refuseMine();
    using toast = vi.spyOn(toastManager, "add");
    using clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread, "reading")]} />);
    await expect.element(page.getByText("ls", { exact: true })).toBeVisible();
    clock.read();
    await userEvent.keyboard("3");
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining(tooLate)));
    expect(dispatchedCommands()).toEqual([]);
  });

  it.each(["Direct", "Coordinator"])("gives own words back: %s", async (target) => {
    const thread = asking(`late-${target}`, "Go with approach B?");
    using _environment = installFakeEnvironment(
      [thread, threadWithHistory("coordinator-1", 1)],
      withNotes,
    );
    serveNotes({ asks: [askFor(thread, "reading")] });
    using _refused = refuseMine();
    using toast = vi.spyOn(toastManager, "add");
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread, "reading")]} />);
    await userEvent.click(page.getByRole("button", { name: target, exact: true }));
    using _timers = fakeTimers();
    vi.advanceTimersByTime(10_000_000);
    await userEvent.click(field());
    await userEvent.keyboard("the blue one{Enter}");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining(tooLate)));
    expect(dispatchedCommands()).toEqual([]);
    await show(keyOf(thread));
    await expect.element(field()).toHaveTextContent("the blue one");
  });
});

describe("the rules of the coordinator", () => {
  const openRules = async () => {
    await show("@coord");
    await userEvent.click(page.getByRole("button", { name: "Rules", exact: true }));
  };
  const toggle = (name: string) => page.getByRole("switch", { name });
  const saved = (notes: ReturnType<typeof serveNotes>) =>
    notes.changes.map(({ commandsBefore: _, ...change }) => change);
  const rule = { id: "rule-1", text: "Never delete double payments", at: NOTES_NOW, off: false };

  it("switches what it does alone, and the second only with the first", async () => {
    const thread = asking("rules-a", "Rent a server?");
    using _environment = installFakeEnvironment([thread], withNotes);
    const notes = serveNotes();
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await openRules();
    await userEvent.click(toggle("Decide the small things"));
    await expect.element(toggle("Decide the small things")).not.toBeChecked();
    await userEvent.click(toggle("Decide the small things"));
    await userEvent.click(toggle("Put questions into plain words"));
    await expect.element(toggle("Decide the small things")).toBeDisabled();
    await expect.element(toggle("Decide the small things")).not.toBeChecked();
    await vi.waitFor(() =>
      expect(saved(notes)).toEqual([
        { type: "switch", answers: false },
        { type: "switch", answers: true },
        { type: "switch", reads: false },
      ]),
    );
  });

  it("switches the checks, and sets how many a day", async () => {
    const thread = asking("rules-d", "Rent a server?");
    using _environment = installFakeEnvironment([thread], withNotes);
    const notes = serveNotes({ checking: { ...emptyCoordinatorNotes.checking, perDay: 25 } });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await openRules();
    const perDay = page.getByRole("combobox", { name: "Checks a day" });
    await expect.element(perDay).toHaveTextContent("25");
    await userEvent.click(perDay);
    // A number that somebody saved elsewhere stays in the list.
    await expect
      .poll(() =>
        page
          .getByRole("option")
          .elements()
          .map(({ textContent }) => textContent),
      )
      .toEqual(["10", "25", "30", "60", "100"]);
    await userEvent.click(page.getByRole("option", { name: "60" }));
    await expect.element(perDay).toHaveTextContent("60");
    await userEvent.click(toggle("Check finished work"));
    await expect.element(perDay).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(saved(notes)).toEqual([
        { type: "check-limit", perDay: 60 },
        { type: "switch", checks: false },
      ]),
    );
  });

  it("shows the trial of the strict check, the mistakes first", async () => {
    const thread = asking("rules-e", "Rent a server?");
    using _environment = installFakeEnvironment([thread], withNotes);
    const note = (
      id: number,
      would: CoordinatorStrictNote["would"],
      user: CoordinatorStrictNote["user"] = null,
    ): CoordinatorStrictNote => ({
      id: `strict-${id}`,
      threadId: ThreadId.make(thread.id),
      at: NOTES_NOW,
      what: `Command ${id}`,
      would,
      why: `Reason ${id}`,
      user,
    });
    const strict = [
      note(1, "allow", "refused"),
      note(2, "ask", "refused"),
      ...[3, 4, 5, 6, 7, 8, 9, 10, 11].map((id) => note(id, "rewrite", "allowed")),
    ];
    const notes = serveNotes();
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await openRules();
    await expect.element(toggle("Check finished work")).toBeVisible();
    await expect.element(page.getByRole("heading", { name: /^Trial/ })).not.toBeInTheDocument();
    await act(() => notes.put({ strict }));
    await expect.element(page.getByRole("heading", { name: /^Trial/ })).toBeVisible();
    await expect.element(page.getByText(/^You refused 1 /)).toBeVisible();
    await expect.element(page.getByText("Reason 1", { exact: true })).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Show the newest 10" }));
    await expect.element(page.getByText("Reason 10", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Reason 11", { exact: true })).not.toBeInTheDocument();
  });

  it("adds, forgets and uses a rule again, and removes a note", async () => {
    const thread = asking("rules-b", "Rent a server?");
    using _environment = installFakeEnvironment([thread], withNotes);
    const notes = serveNotes({
      rules: [rule],
      notes: [{ id: "note-1", text: "The client calls on Monday", at: NOTES_NOW }],
    });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await openRules();
    await userEvent.click(page.getByRole("button", { name: `Forget: ${rule.text}` }));
    await expect.element(page.getByText("Not used any more")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: `Use again: ${rule.text}` }));
    await expect.element(page.getByText("Not used any more")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("textbox", { name: "A new rule" }));
    await userEvent.keyboard("Prices stay in euros{Enter}");
    await expect.element(page.getByText("Prices stay in euros")).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: "A new rule" })).toHaveValue("");
    await userEvent.click(page.getByRole("button", { name: "Remove: The client calls on Monday" }));
    await expect.element(page.getByText("It keeps in mind")).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(saved(notes)).toEqual([
        { type: "rule-off", id: "rule-1", off: true },
        { type: "rule-off", id: "rule-1", off: false },
        { type: "rule-add", text: "Prices stay in euros" },
        { type: "note-remove", id: "note-1" },
      ]),
    );
  });

  it("is not there with a server that keeps no rules", async () => {
    const thread = asking("rules-c", "Rent a server?");
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      capabilities: { coordinatorMap: true },
    });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await show("@coord");
    await expect.element(page.getByRole("heading", { name: "Coordinator" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Rules" })).not.toBeInTheDocument();
  });
});

class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

describe("words that go to the coordinator", () => {
  const coordinator = threadWithHistory("coordinator-1", 1);
  const field = () => page.getByRole("textbox", { name: "Answer in your own words" });
  const target = (name: string) => page.getByRole("button", { name, exact: true });
  const withMap = { acceptCommands: true, capabilities: { coordinatorMap: true } };
  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch" ? [command] : [],
    );

  it("goes there with the question, which comes back when the words were not passed on", async () => {
    const thread = asking("coord-a", "Rent a server?");
    using _environment = installFakeEnvironment([thread, coordinator], withMap);
    using clock = setup(thread);
    await using _screen = await render(
      <>
        <Map sessions={[session(thread)]} />
        <OnTheWay />
      </>,
    );
    await expect.element(target("Coordinator")).toHaveAttribute("aria-pressed", "true");
    clock.read();
    using _timers = fakeTimers();
    vi.advanceTimersByTime(700);
    await userEvent.keyboard("rthe blue one{Enter}");
    await expect.element(page.getByText("On the way: 1")).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(messages()).toHaveLength(1));
    const [message] = messages();
    expect(message).toMatchObject({ threadId: "coordinator-1" });
    expect(message!.text).toMatch(/^the blue one\n/);
    expect(message!.context!.records[0]).toMatchObject({
      payload: {
        sessions: [{ threadId: "coord-a", project: "render", state: "Needs you" }],
        answerTo: { threadId: "coord-a", question: expect.stringMatching(/^Rent a server\?/) },
      },
    });
    await expect.element(page.getByText("No bubble")).toBeVisible();
    // The coordinator still works on it, so the question does not come back yet.
    await expect.element(page.getByText("On the way: 1")).toBeVisible();

    const at = DateTime.makeUnsafe("2026-03-17T19:20:00.000Z");
    await act(() =>
      putThread({
        ...coordinator,
        shell: {
          latestRunId: RunId.make("coordinator-run-2"),
          latestRunRequestedAt: at,
          latestRunCompletedAt: at,
          latestReport: { headline: null, line: "Which blue one do you mean?", at },
        },
      }),
    );
    await expect.element(page.getByText("On the way: 0")).toBeVisible();
    await show(keyOf(thread));
    await expect.element(page.getByText("Which blue one do you mean?")).toBeVisible();
    await expect.element(field()).toHaveTextContent("");
  });

  it("carries the rules and the plain words that the user read", async () => {
    const thread = asking("coord-plain", "Go with approach B?");
    using _environment = installFakeEnvironment([thread, coordinator], withNotes);
    serveNotes({
      asks: [askFor(thread, "ready")],
      rules: [{ id: "rule-1", text: "Prices stay in euros", at: NOTES_NOW, off: false }],
    });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question("Rent a small Czech server?")).toBeVisible();
    await expect.element(target("Coordinator")).toHaveAttribute("aria-pressed", "true");
    using _timers = fakeTimers();
    vi.advanceTimersByTime(10_000_000);
    await userEvent.keyboard("rthe blue one{Enter}");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(messages()).toHaveLength(1));
    expect(messages()[0]!.context!.records[0]).toMatchObject({
      payload: {
        rules: [{ id: "rule-1", text: "Prices stay in euros" }],
        sessions: [{ says: "Rent a small Czech server? Ours in Germany is blocked." }],
        answerTo: {
          question: expect.stringMatching(
            /^Rent a small Czech server\?[\s\S]*Rent the server[\s\S]*Go with approach B\?/,
          ),
        },
      },
    });
    // The coordinator gets an end to its work, so the next test does not wait for it.
    const at = DateTime.makeUnsafe("2026-03-17T19:20:00.000Z");
    await act(() =>
      putThread({
        ...coordinator,
        shell: {
          latestRunId: RunId.make("coordinator-run-2"),
          latestRunRequestedAt: at,
          latestRunCompletedAt: at,
        },
      }),
    );
  });

  it("starts the coordinator with the first words, which come back when it did not start", async () => {
    const thread = asking("coord-b", "Rent a server?");
    using _environment = installFakeEnvironment([thread], {
      ...withMap,
      providers: [CLAUDE_PROVIDER],
    });
    using _clock = setup(thread);
    using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
      Effect.succeed({ projectId: PROJECT_ID }),
    );
    const launched: OrchestrationV2ThreadLaunchInput[] = [];
    using _launch = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      (input: OrchestrationV2ThreadLaunchInput) => {
        launched.push(input);
        return Effect.fail(new LaunchRefused());
      },
    );
    await using _screen = await render(<Map sessions={[session(thread, "working")]} />);
    await expect.element(target("Coordinator")).toHaveAttribute("aria-pressed", "true");
    using _timers = fakeTimers();
    await userEvent.keyboard("Use the blue one{Enter}");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(launched).toHaveLength(1));
    expect(launched[0]).toMatchObject({
      threadId: expect.stringMatching(/^coordinator-/),
      title: "Coordinator",
      projectId: PROJECT_ID,
      modelSelection: { instanceId: "claudeAgent" },
      initialMessage: { text: expect.stringMatching(/^Use the blue one\n/) },
    });
    await expect
      .element(page.getByRole("textbox", { name: "Message this session" }))
      .toHaveTextContent("Use the blue one");
    expect(messages()).toEqual([]);
  });

  it("goes straight to the session with Direct, and always with an order to push", async () => {
    const thread = asking("coord-c", "Rent a server?");
    using _environment = installFakeEnvironment([thread, coordinator], withMap);
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread, "working")]} />);
    await expect.element(target("Coordinator")).toHaveAttribute("aria-pressed", "true");
    using _timers = fakeTimers();
    // The session may push only on the user's own words, so nobody may write them again.
    await userEvent.keyboard("Push it to dev");
    await expect.element(target("Direct")).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("{Enter}");
    await expect.element(target("Coordinator")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(target("Direct"));
    await userEvent.click(page.getByRole("textbox", { name: "Message this session" }));
    await userEvent.keyboard("Use the blue one{Enter}");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(sentTexts()).toEqual(["Push it to dev", "Use the blue one"]));
    expect(messages()).toMatchObject([{ threadId: "coord-c" }, { threadId: "coord-c" }]);
  });

  it("goes to the coordinator with its pictures", async () => {
    const thread = asking("coord-e", "Rent a server?");
    using _environment = installFakeEnvironment([thread, coordinator], withMap);
    using _uploads = serveUploads();
    using _clock = setup(thread);
    setDraft(keyOf(thread), { text: "Like this", images: [uploadedPicture("shot")] });
    await using _screen = await render(<Map sessions={[session(thread, "working")]} />);
    await expect.element(target("Coordinator")).toHaveAttribute("aria-pressed", "true");
    using _timers = fakeTimers();
    await userEvent.click(page.getByRole("textbox", { name: "Message this session" }));
    await userEvent.keyboard("{Enter}");
    // The words leave the box once the server confirmed the picture.
    await expect
      .element(page.getByRole("button", { name: "Remove shot.png" }))
      .not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await vi.waitFor(() => expect(messages()).toHaveLength(1));
    expect(messages()).toMatchObject([
      {
        threadId: "coordinator-1",
        text: expect.stringMatching(/^Like this\n/),
        attachments: [{ type: "image", id: "upload-shot", name: "shot.png" }],
        context: {
          records: [{ kind: "coordinator-brief" }, { kind: "image", attachmentId: "upload-shot" }],
        },
      },
    ]);
  });

  it.each([1200, 390])("has all its buttons in one row in a window of %i px", async (width) => {
    await page.viewport(width, 800);
    const thread = asking("coord-f", "Rent a server?");
    using _environment = installFakeEnvironment([thread, coordinator], withMap);
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread, "working")]} />);
    await expect.element(target("Coordinator")).toBeVisible();
    const centers = [
      page.getByRole("button", { name: "Attach files" }),
      target("Coordinator"),
      target("Direct"),
      page.getByRole("button", { name: "Set alarm" }),
      page.getByRole("button", { name: /^Send/ }),
    ].map((button) => {
      const { top, bottom } = button.element().getBoundingClientRect();
      return (top + bottom) / 2;
    });
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(3);
  });

  it("can ask the coordinator about a permission, which takes no direct message", async () => {
    const thread = permissionThread("coord-d", "ls ./docs");
    using _environment = installFakeEnvironment([thread, coordinator], withMap);
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(target("Coordinator")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(field());
    await userEvent.keyboard("What does it do?");
    const send = page.getByRole("button", { name: /^Send/ });
    await expect.element(send).toBeEnabled();
    await userEvent.click(target("Direct"));
    await expect.element(send).toBeDisabled();
    await expect.element(page.getByText("Answer the request first.")).toBeVisible();
  });
});

describe("the size of the bubble", () => {
  const bubble = () => page.getByRole("region", { name: "Coordinator" }).element() as HTMLElement;
  const site = (thread: FakeThread) => ({
    key: "site:3000",
    environmentId: ENVIRONMENT_ID,
    host: "localhost",
    port: 3000,
    pid: null,
    url: "http://localhost:3000",
    processName: thread.title,
  });

  it.each([
    { name: "a short name", title: "Short", width: [400, 400] },
    {
      name: "a long name",
      title: "Session coordinator: Design + Build + Review",
      width: [410, 560],
    },
    { name: "a name that never ends", title: "endless".repeat(30), width: [560, 560] },
  ])("fits its rows and never scrolls sideways: $name", async ({ title, width }) => {
    const thread = { ...threadWithHistory("Works", 1), title };
    installFakeEnvironment([thread]);
    using _clock = setup(thread);
    useCoordinatorUi.setState({ open: "@coord" });
    await page.viewport(1200, 800);
    const works = {
      ...session(thread, "working"),
      label: "Working 13h 18m",
      sites: [site(thread)],
    };
    await using _screen = await render(<Map sessions={[works]} />);
    const status = page.getByText("Working 13h 18m");
    await expect.element(status).toBeVisible();
    const body = bubble().querySelector("[data-body]")!;
    expect(body.scrollWidth).toBe(body.clientWidth);
    expect(status.element().getBoundingClientRect().right).toBeLessThan(
      body.getBoundingClientRect().right,
    );
    expect(bubble().offsetWidth).toBeGreaterThanOrEqual(width[0]!);
    expect(bubble().offsetWidth).toBeLessThanOrEqual(width[1]!);
  });
});

describe("snooze and alarm", () => {
  const commandsOf = (type: string) =>
    dispatchedCommands().filter((command) => command.type === type);

  it("snoozes with S and a preset, and keeps the other keys away from the question", async () => {
    const thread = asking("sleep-a", "Rent a server?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();
    clock.read();
    await userEvent.keyboard("s");
    const forever = page.getByRole("menuitem", { name: "Indefinitely" });
    await expect.element(forever).toBeVisible();
    await userEvent.keyboard("2");
    expect(cancelLatestInboxSend()).toBeNull();

    await userEvent.click(forever);
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(useCoordinatorUi.getState().answeredAt).not.toBeNull();
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toMatchObject([
        { type: "thread.snooze", threadId: "sleep-a", snoozedUntil: INDEFINITE_SNOOZE_UNTIL },
      ]),
    );
  });

  it("does not snooze a permission, and says why", async () => {
    const thread = permissionThread("sleep-b", "rm -rf ./old-test-files");
    using _environment = installFakeEnvironment([thread]);
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    const snooze = page.getByRole("button", { name: "Snooze" });
    await expect.element(snooze).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("s");
    await userEvent.hover(snooze);
    await expect.element(page.getByText("Answer the request first.")).toBeVisible();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    expect(dispatchedCommands()).toEqual([]);
  });

  it("sends own words later as an alarm, and forgets the draft", async () => {
    const thread = asking("alarm-a", "Rent a server?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using _clock = setup(thread);
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();
    await userEvent.keyboard("rAsk me again");
    await userEvent.click(page.getByRole("button", { name: "Set alarm" }));
    await userEvent.click(page.getByRole("menuitem", { name: /Tomorrow/ }));
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(useCoordinatorUi.getState().answeredAt).not.toBeNull();
    expect(dispatchedCommands()).toMatchObject([
      { type: "thread.snooze", threadId: "alarm-a", wakeMessage: "Ask me again" },
    ]);

    await show(keyOf(thread));
    await expect
      .element(page.getByRole("textbox", { name: "Answer in your own words" }))
      .toHaveTextContent("");
  });

  it("sets an alarm from the session part", async () => {
    const thread = asking("alarm-b", "Rent a server?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using _clock = setup(thread);
    useCoordinatorUi.setState({ about: true });
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    const box = page.getByRole("textbox", { name: "Message this session" });
    await expect.element(box).toHaveFocus();
    await userEvent.keyboard("Look at the prices");
    await userEvent.click(page.getByRole("button", { name: "Set alarm" }));
    await userEvent.click(page.getByRole("menuitem", { name: /Tomorrow/ }));
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toMatchObject([
        { type: "thread.snooze", threadId: "alarm-b", wakeMessage: "Look at the prices" },
      ]),
    );
    await expect.element(box).toHaveTextContent("");
  });

  it("marks a woken session as seen when it opens", async () => {
    const thread: FakeThread = { ...asking("woke-a", "Rent a server?"), woke: true };
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using _clock = setup(thread);
    useCoordinatorUi.setState({ open: null });
    const base = session(thread, "done");
    const snoozed = {
      snoozedAt: "2026-03-17T19:12:28.000Z",
      snoozedUntil: "2026-03-17T20:12:28.000Z",
    };
    const woken: MapSession = {
      ...base,
      label: "Woke",
      woke: true,
      thread: { ...base.thread, ...snoozed },
    };
    await using _screen = await render(<Map sessions={[woken]} />);
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(commandsOf("thread.visit")).toEqual([]);
    await show(keyOf(thread));
    await vi.waitFor(() =>
      expect(commandsOf("thread.visit")).toMatchObject([
        { threadId: "woke-a", visitedAt: snoozed.snoozedUntil },
      ]),
    );
  });
});
