import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type { AgentChange, AgentChanges, AgentChangesEdit } from "@t3tools/contracts/agentChanges";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorCheck } from "@t3tools/contracts/coordinatorNotes";
import type * as Context from "effect/Context";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../../test/render";
import { AppAtomRegistryProvider } from "../../../rpc/atomRegistry";
import { useEnvironmentScope } from "../../../state/session";
import { makeThreadFixture } from "../../../test-fixtures";
import { cancelLatestInboxSend } from "../../inbox/inboxSendHold";
import { checkOfRun } from "../notes.testkit";
import { ChangesTable } from "./Changes";
import { applyChangesEdit } from "./changesModel";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer, as in the app tests
vi.mock("../../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const AT = "2026-03-17T19:12:28.000Z";

function change(session: string, title: string, stage: AgentChange["stage"]): AgentChange {
  return {
    id: title,
    threadId: ThreadId.make(session),
    projectId: PROJECT_ID,
    title,
    why: "Because.",
    touches: [],
    tested: [],
    pictures: [],
    link: null,
    branch: null,
    at: AT,
    stage,
    saidLive: false,
    asked: null,
    ordered: null,
  };
}

function row(session: string, extra: Partial<InboxRow> = {}): InboxRow {
  const id = ThreadId.make(session);
  return {
    key: `${ENVIRONMENT_ID}:${id}`,
    thread: makeThreadFixture({ environmentId: ENVIRONMENT_ID, id, title: session }),
    tab: "in-progress",
    reason: null,
    activity: "working",
    urgent: false,
    score: 0,
    unread: false,
    filed: false,
    queuePosition: null,
    summary: "",
    ...extra,
  };
}

/** Before the server says so, no message goes out. */
function MaySend() {
  return useEnvironmentScope(ENVIRONMENT_ID, AuthOrchestrationOperateScope) ? (
    <p>May send</p>
  ) : null;
}

/** The table over a list that takes the edits as the server does. */
function Table(props: {
  readonly changes: ReadonlyArray<AgentChange>;
  readonly rows: ReadonlyArray<InboxRow>;
  readonly checks?: ReadonlyArray<CoordinatorCheck>;
  readonly onEdit: (edit: AgentChangesEdit) => void;
}) {
  const [list, setList] = useState<AgentChanges>({
    lockWorks: true,
    changes: props.changes,
    projects: { [PROJECT_ID]: { dev: "dev", production: "main", locked: true } },
  });
  return (
    <AppAtomRegistryProvider>
      <MaySend />
      <ChangesTable
        list={list}
        checks={props.checks ?? []}
        board={{
          environmentId: ENVIRONMENT_ID,
          rows: new Map(props.rows.map((entry) => [entry.key, entry])),
          mayEdit: true,
          edit: (edit) => {
            props.onEdit(edit);
            setList((before) => applyChangesEdit(before, edit, AT));
          },
        }}
        projects={new Map([[PROJECT_ID, "render"]])}
      />
    </AppAtomRegistryProvider>
  );
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
const maySend = () => expect.element(page.getByText("May send")).toBeVisible();
const sent = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "message.dispatch"
      ? [{ to: command.threadId, text: command.text.split("\n")[0] }]
      : [],
  );
/** The time in which the message can still be taken back. */
const waitForSend = () => act(() => vi.advanceTimersByTimeAsync(3_000));

function setup(...sessions: ReadonlyArray<string>) {
  const environment = installFakeEnvironment(
    sessions.map((session) => threadWithHistory(session, 1)),
    { acceptCommands: true },
  );
  return { onEdit: vi.fn(), [Symbol.dispose]: () => environment[Symbol.dispose]() };
}

describe("the list of changes", () => {
  it("sends a push to dev to the session of the change", async () => {
    using context = setup("dev-a", "dev-b");
    await using _screen = await render(
      <Table
        changes={[change("dev-a", "New menu", "ready"), change("dev-b", "Old bug", "live")]}
        rows={[row("dev-b"), row("dev-a")]}
        onEdit={context.onEdit}
      />,
    );
    await maySend();
    using _timers = fakeTimers();
    await userEvent.click(button("Push to dev"));
    await expect.element(page.getByText("On its way")).toBeVisible();
    await waitForSend();
    await vi.waitFor(() =>
      expect(sent()).toEqual([{ to: "dev-a", text: 'Push to dev: "New menu".' }]),
    );
    expect(context.onEdit.mock.calls).toEqual([
      [{ type: "order", ids: ["New menu"], target: "dev" }],
    ]);
  });

  it("asks before production, and a double click does not say yes", async () => {
    using context = setup("prod-a");
    await using _screen = await render(
      <Table
        changes={[change("prod-a", "New menu", "dev")]}
        rows={[row("prod-a")]}
        onEdit={context.onEdit}
      />,
    );
    await maySend();
    using _timers = fakeTimers();
    await userEvent.dblClick(button("Push to production"));
    await expect.element(button("Yes, customers see it")).toBeVisible();
    expect(context.onEdit).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(400));
    await userEvent.click(button("Yes, customers see it"));
    await waitForSend();
    await vi.waitFor(() =>
      expect(sent()).toEqual([{ to: "prod-a", text: 'Push to production: "New menu".' }]),
    );
  });

  it("takes the order back with Undo", async () => {
    using context = setup("undo-a");
    await using _screen = await render(
      <Table
        changes={[change("undo-a", "New menu", "ready")]}
        rows={[row("undo-a")]}
        onEdit={context.onEdit}
      />,
    );
    await userEvent.click(button("Push to dev"));
    await expect.element(page.getByText("On its way")).toBeVisible();
    await act(() => cancelLatestInboxSend());
    await expect.element(button("Push to dev")).toBeEnabled();
    expect(context.onEdit).toHaveBeenLastCalledWith({
      type: "order",
      ids: ["New menu"],
      target: null,
    });
    expect(dispatchedCommands()).toEqual([]);
  });

  it("pushes all with one message to the newest session", async () => {
    using context = setup("all-a", "all-b");
    await using _screen = await render(
      <Table
        changes={[change("all-b", "New menu", "ready"), change("all-a", "Old bug", "ready")]}
        rows={[row("all-a"), row("all-b")]}
        onEdit={context.onEdit}
      />,
    );
    await maySend();
    using _timers = fakeTimers();
    await userEvent.click(button("Push all 2 to dev"));
    await waitForSend();
    await vi.waitFor(() => expect(sent()).toEqual([{ to: "all-b", text: "Push to dev:" }]));
    expect(context.onEdit.mock.calls).toEqual([
      [{ type: "order", ids: ["New menu", "Old bug"], target: "dev" }],
    ]);
  });

  it.each([1300, 390])("says what a checker saw, in a window of %i px", async (width) => {
    await page.viewport(width, 800);
    using context = setup("seen-a", "seen-b", "seen-c");
    const check = (session: string, state: CoordinatorCheck["state"], more = {}) =>
      checkOfRun({ id: session, runs: [{ id: RunId.make("run") }] }, state, more);
    await using _screen = await render(
      <Table
        changes={[
          change("seen-a", "New menu", "ready"),
          change("seen-b", "Old bug", "ready"),
          change("seen-c", "New page", "ready"),
        ]}
        rows={[row("seen-a"), row("seen-b"), row("seen-c")]}
        checks={[
          check("seen-a", "good", { summary: "All of it works.", proof: ["I opened the menu."] }),
          check("seen-b", "faults", { faults: [{ what: "The bug is back", how: "" }] }),
          check("seen-c", "unsure", { summary: "Nothing starts." }),
        ]}
        onEdit={context.onEdit}
      />,
    );
    await expect.element(page.getByText("Checked", { exact: true })).toBeVisible();
    await expect.element(page.getByText("1 fault", { exact: true })).toBeVisible();
    await userEvent.click(page.getByText("New menu"));
    await expect.element(page.getByText("All of it works.")).toBeVisible();
    await userEvent.click(button("How it was tested"));
    await expect.element(page.getByText("I opened the menu.")).toBeVisible();
    await userEvent.click(page.getByText("New page"));
    await expect.element(page.getByText("Nothing starts.")).not.toBeInTheDocument();
  });

  it("turns the button off with a reason when the session takes no message", async () => {
    using context = setup("off-a");
    await using _screen = await render(
      <Table
        changes={[change("off-a", "New menu", "ready"), change("off-b", "Old bug", "dev")]}
        rows={[row("off-a", { tab: "needs-you", reason: "approval", activity: null })]}
        onEdit={context.onEdit}
      />,
    );
    await expect.element(button("Push to dev")).toBeDisabled();
    await expect.element(page.getByText("Answer the request of its session first.")).toBeVisible();
    await expect.element(button("Push to production")).toBeDisabled();
    await expect.element(page.getByText("Its session is closed.")).toBeVisible();
  });
});
