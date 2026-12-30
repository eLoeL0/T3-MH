import {
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { makeThreadFixture } from "../../test-fixtures";
import { cancelLatestInboxSend } from "../inbox/inboxSendHold";
import { toastManager } from "../ui/toast";
import { CoordinatorBubble } from "./CoordinatorBubble";
import { useCoordinatorUi } from "./coordinatorUi";
import type { MapMood, MapSession } from "./mapModel";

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
    wakesAt: null,
    wakeMessage: null,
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

const show = (key: string | null) => act(() => useCoordinatorUi.setState({ open: key }));
const question = (name: string) => page.getByRole("heading", { name });
const sentTexts = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "message.dispatch" ? [command.text.split("\n\n[")[0]] : [],
  );

/** Resets the shared store. The clock stands still until the test moves it. */
function setup(open: FakeThread) {
  useCoordinatorUi.setState({
    open: keyOf(open),
    about: false,
    later: [],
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
    await expect.element(field).toHaveValue("2 servers");
    await expect.element(field).not.toHaveFocus();
    await userEvent.keyboard("r{Enter}");
    await expect.element(page.getByText("No bubble")).toBeVisible();

    await act(() => cancelLatestInboxSend());
    await expect.element(question("Rent a server?")).toBeVisible();
    await expect.element(field).toHaveValue("2 servers");
    expect(dispatchedCommands()).toEqual([]);
  });

  it("sends the decision on a permission, and says so when it did not arrive", async () => {
    const thread = permissionThread("allow-a", "rm -rf ./old-test-files");
    using _environment = installFakeEnvironment([thread]);
    using clock = setup(thread);
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await using _screen = await render(<Map sessions={[session(thread)]} />);
    await expect.element(page.getByText("rm -rf ./old-test-files")).toBeVisible();
    await expect.element(page.getByText("Recommended")).not.toBeInTheDocument();
    clock.read();

    await userEvent.keyboard("3");
    await expect.element(page.getByText("No bubble")).toBeVisible();
    expect(dispatchedCommands()).toMatchObject([
      { type: "runtime-request.respond", requestId: "allow-a-request", decision: "decline" },
    ]);
    await rejectPendingCommand("The session is gone");
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" })),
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

  it("puts a question off with L and shows the next one, and Its work leads there and back", async () => {
    const first = asking("later-a", "Rent a server?");
    const second = asking("later-b", "Delete the files?");
    using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
    using _clock = setup(first);
    await using screen = await render(<Map sessions={[session(first), session(second)]} />);
    await expect.element(question("Rent a server?")).toBeVisible();
    await userEvent.keyboard("l");
    await expect.element(question("Delete the files?")).toBeVisible();
    expect(useCoordinatorUi.getState().later).toEqual([keyOf(first)]);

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
