import {
  EventId,
  NodeId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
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
  const thread = makeThreadFixture({
    environmentId: ENVIRONMENT_ID,
    id: ThreadId.make(fake.id),
    title: fake.title,
    hasPendingApprovals: permission,
  });
  const key = keyOf(fake);
  const isAsking = mood === "ask";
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
const question = (name: string) => page.getByRole("heading", { name });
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
