import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type CoordinatorDecision,
  type CoordinatorNotesChange,
  CoordinatorNotesError,
} from "@t3tools/contracts/coordinatorNotes";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import {
  answerRpc,
  dispatchedCommands,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  rejectPendingCommand,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { toastManager } from "../ui/toast";
import { Decided, useUnseenDecisions } from "./Decided";
import { serveNotes, withNotes } from "./notes.testkit";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer, as in the app tests
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// The list shows the last 7 days of the real clock, so what is new lies far ahead of it.
const NEW = "2099-12-30T10:00:00.000Z";
const OLD = "2026-01-02T10:00:00.000Z";

function decision(
  thread: string,
  what: string,
  at = NEW,
  more: Partial<CoordinatorDecision> = {},
): CoordinatorDecision {
  return {
    id: what,
    threadId: ThreadId.make(thread),
    projectId: PROJECT_ID,
    title: thread,
    at,
    by: "coordinator",
    asked: "Which colour gets the button?",
    what,
    why: "You said blue last week.",
    others: [
      { label: "Make it green", happens: "The button is green." },
      { label: "Ship it now", happens: "It goes out." },
    ],
    changed: null,
    ...more,
  };
}

function New() {
  return <p>New: {useUnseenDecisions()}</p>;
}

const Page = ({ isOpen = true }: { readonly isOpen?: boolean }) => (
  <AppAtomRegistryProvider>
    <New />
    <div className="relative h-150">{isOpen ? <Decided /> : null}</div>
  </AppAtomRegistryProvider>
);

const takeBack = (what: string) =>
  page.getByRole("button", { name: `Take back: ${what}`, exact: true });
const field = () => page.getByRole("textbox", { name: "What should it do instead?" });
const messages = () =>
  dispatchedCommands().flatMap((command) => (command.type === "message.dispatch" ? [command] : []));

describe("what was decided without the user", () => {
  it("counts what is new until the list opens, and leaves out old ones and the user's own", async () => {
    localStorage.clear();
    using _environment = installFakeEnvironment([threadWithHistory("decided-a", 1)], withNotes);
    serveNotes({
      decisions: [
        decision("decided-a", "Make it blue"),
        decision("decided-a", "My own answer", NEW, { by: "user" }),
        decision("decided-a", "Keep the old name", OLD),
      ],
    });
    await using screen = await render(<Page isOpen={false} />);
    await expect.element(page.getByText("New: 2")).toBeVisible();
    await screen.rerender(<Page />);
    await expect
      .element(page.getByRole("heading", { name: "1 thing decided without you" }))
      .toBeVisible();
    await expect.element(page.getByText("You said blue last week.")).toBeVisible();
    await expect.element(page.getByText("Which colour gets the button?")).toBeVisible();
    await expect.element(page.getByText("My own answer")).not.toBeInTheDocument();
    await expect.element(page.getByText("New: 0")).toBeVisible();
  });

  it("says what will stand here while there is nothing", async () => {
    localStorage.clear();
    using _environment = installFakeEnvironment([threadWithHistory("decided-b", 1)], withNotes);
    serveNotes();
    await using _screen = await render(<Page />);
    await expect.element(page.getByText(/^Nothing yet\. When a small thing/)).toBeVisible();
  });

  it("sends the user's words to the session, and then writes down what counts now", async () => {
    localStorage.clear();
    using _environment = installFakeEnvironment([threadWithHistory("decided-c", 1)], withNotes);
    const notes = serveNotes({ decisions: [decision("decided-c", "Make it blue")] });
    await using _screen = await render(<Page />);
    await userEvent.click(takeBack("Make it blue"));
    await expect.element(field()).toHaveFocus();
    await userEvent.keyboard("Make it red{Enter}");

    await expect.element(page.getByText("Taken back. You decided: Make it red")).toBeVisible();
    await expect.element(takeBack("Make it blue")).not.toBeInTheDocument();
    const [message, ...others] = messages();
    expect(others).toEqual([]);
    expect(message).toMatchObject({ threadId: "decided-c" });
    expect(message!.text).toMatch(/^Make it red\n/);
    // No word of the coordinator may count as the user's, so its answer is not in the text.
    expect(message!.text).not.toContain("blue");
    expect(message!.context!.records).toMatchObject([
      { payload: { takenBack: { answer: "Make it blue" } } },
    ]);
    expect(notes.changes).toEqual([
      { type: "decision-changed", id: "Make it blue", to: "Make it red", commandsBefore: 1 },
    ]);
  });

  it("offers the other ways as buttons, in quotes, so none of them is an order to push", async () => {
    localStorage.clear();
    using _environment = installFakeEnvironment([threadWithHistory("decided-d", 1)], withNotes);
    serveNotes({ decisions: [decision("decided-d", "Make it blue")] });
    await using _screen = await render(<Page />);
    await userEvent.click(takeBack("Make it blue"));
    await userEvent.click(page.getByRole("button", { name: "Ship it now" }));
    await expect.element(page.getByText("Taken back. You decided: Ship it now")).toBeVisible();
    expect(messages().map(({ text }) => text.split("\n\n[")[0])).toEqual([
      "Do this instead: “Ship it now”",
    ]);
  });

  it("keeps the words and the decision when the session did not get them", async () => {
    localStorage.clear();
    using _environment = installFakeEnvironment([threadWithHistory("decided-e", 1)], {
      ...withNotes,
      acceptCommands: false,
    });
    const notes = serveNotes({ decisions: [decision("decided-e", "Make it blue")] });
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await using _screen = await render(<Page />);
    await userEvent.click(takeBack("Make it blue"));
    await userEvent.keyboard("Make it red{Enter}");
    await vi.waitFor(() => expect(messages()).toHaveLength(1));
    await act(() => rejectPendingCommand("The session is gone"));
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" })),
    );
    await expect.element(field()).toHaveValue("Make it red");
    expect(notes.changes).toEqual([]);
  });

  it("reaches a session that asks again, though the coordinator had answered that too", async () => {
    localStorage.clear();
    const thread = threadWithHistory("decided-g", 1);
    const at = DateTime.makeUnsafe("2026-03-17T19:20:00.000Z");
    using _environment = installFakeEnvironment(
      [
        {
          ...thread,
          shell: { latestReport: { headline: null, line: "Red?", at, asksUser: true } },
        },
      ],
      withNotes,
    );
    serveNotes({
      decisions: [decision("decided-g", "Make it blue")],
      asks: [
        {
          threadId: ThreadId.make("decided-g"),
          askId: thread.runs.at(-1)!.id,
          at: NEW,
          state: "reading",
          needsUser: true,
          cards: [],
        },
      ],
    });
    const asked: string[] = [];
    using _refused = answerRpc(
      WS_METHODS.coordinatorNotesChange,
      ({ type }: CoordinatorNotesChange) => {
        asked.push(type);
        return Effect.fail(new CoordinatorNotesError({ message: "Too late", isAnswered: true }));
      },
    );
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await using _screen = await render(<Page />);
    await userEvent.click(takeBack("Make it blue"));
    await userEvent.keyboard("Make it red{Enter}");
    await vi.waitFor(() => expect(asked).toEqual(["mine", "decision-changed"]));
    expect(messages()).toHaveLength(1);
    expect(toast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "The coordinator answered this a moment ago" }),
    );
  });

  it("says why it cannot take back what a closed session did", async () => {
    localStorage.clear();
    using _environment = installFakeEnvironment([threadWithHistory("decided-f", 1)], withNotes);
    serveNotes({ decisions: [decision("a-closed-session", "Make it blue")] });
    await using _screen = await render(<Page />);
    await expect.element(takeBack("Make it blue")).toBeDisabled();
    await expect.element(page.getByText("Its session is closed.")).toBeVisible();
  });
});
