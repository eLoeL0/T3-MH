import { buildInboxView, type InboxThreadStatus } from "@t3tools/client-runtime/state/inbox";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CoordinatorMap as CoordinatorMapState,
  CoordinatorMapChange,
} from "@t3tools/contracts/coordinatorMap";
import type { CoordinatorNotes } from "@t3tools/contracts/coordinatorNotes";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { applyCoordinatorMapChange, emptyCoordinatorMap } from "@t3tools/shared/coordinatorMap";
import { emptyCoordinatorNotes } from "@t3tools/shared/coordinatorNotes";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "./coordinator.css";

import {
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { useSessionAlarmStore } from "../../sessionAlarmStore";
import { readThreadShell } from "../../state/entities";
import { makeThreadFixture } from "../../test-fixtures";
import { holdInboxSend } from "../inbox/inboxSendHold";
import { CoordinatorMap } from "./CoordinatorMap";
import { useCoordinatorUi } from "./coordinatorUi";
import type { MapMemory } from "./mapController";
import { buildMapSessions } from "./mapModel";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer, as in the app tests
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const env = ENVIRONMENT_ID;
const keyOf = (id: string) => `${env}:${id}`;
const at = (time: string) => DateTime.makeUnsafe(`2026-12-30T${time}:00.000Z`);

function shell(id: string, source: Partial<OrchestrationV2ThreadShell> = {}) {
  return presentThreadShell(env, {
    ...makeThreadFixture({ id: ThreadId.make(id), title: `Session ${id}` }).source,
    latestRunId: RunId.make(`run-${id}`),
    latestRunRequestedAt: at("10:00"),
    latestRunStartedAt: at("10:00"),
    latestRunCompletedAt: at("10:30"),
    status: "completed",
    ...source,
  });
}

const sub = (id: string, parent: string) =>
  shell(id, {
    lineage: {
      rootThreadId: ThreadId.make(parent),
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
    },
    status: "running",
    activityRunStatus: "running",
    activityRunStartedAt: at("10:00"),
    latestRunCompletedAt: null,
  });

interface Fixture {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly members: ReadonlyArray<string>;
  readonly statuses?: Readonly<Record<string, InboxThreadStatus>>;
  readonly notes?: Partial<CoordinatorNotes>;
}

function sessionsOf({ threads, statuses = {}, notes = {} }: Fixture, map: CoordinatorMapState) {
  const view = buildInboxView({
    threads,
    statusOf: (thread) => statuses[thread.id] ?? null,
    projectOrderByEnvironment: new Map(),
    now: Date.parse("2026-12-30T12:00:00.000Z"),
  });
  const rows = [...view.needsYou, ...view.inProgress, ...view.later, ...view.done];
  return buildMapSessions({
    map,
    rows: new Map(rows.map((row) => [row.key, row])),
    threads: new Map(threads.map((thread) => [keyOf(thread.id), thread])),
    projectOf: () => ({ key: "shop", title: "Shop" }),
    localServers: new Map(),
    heldKeys: new Set(),
    open: { environmentId: env, notes: { ...emptyCoordinatorNotes, ...notes } },
    now: Date.parse("2026-12-30T12:00:00.000Z"),
    lastVisitedAt: () => undefined,
  });
}

const OFFER = { headline: "Done: it is ready", line: "It is ready", asksUser: true as const };

const TWO: Fixture = { threads: [shell("a"), shell("b")], members: ["a", "b"] };

/** Waits until the map stands still. The boxes move once more when their height is known. */
const stand = () =>
  vi.waitFor(
    () => expect(document.querySelector<HTMLElement>("[data-world]")!.style.willChange).toBe(""),
    { timeout: 5000 },
  );

/** The map with a state that keeps its changes, as the server does. */
async function setup(fixture: Fixture, { isAccepting = true, isFirstVisit = false } = {}) {
  useCoordinatorUi.setState({
    open: null,
    about: false,
    later: [],
    drafts: {},
    chat: false,
    chatText: "",
    answeredAt: null,
    carry: null,
  });
  useSessionAlarmStore.setState({ armed: [], ringing: {} });
  await page.viewport(1200, 800);
  const changes: CoordinatorMapChange[] = [];
  const outside = { change: (_: CoordinatorMapChange) => {} };
  // Without a first look, the map stands still from the start.
  const memory: MapMemory = {
    camera: isFirstVisit ? null : { z: 1, cx: 400, cy: 200 },
    touched: false,
    wide: {},
    hinted: true,
  };
  function Host(props: { readonly fixture: Fixture }) {
    const [map, setMap] = useState<CoordinatorMapState>(() => ({
      ...emptyCoordinatorMap,
      members: fixture.members.map((id) => ({
        key: keyOf(id),
        addedAt: "2026-12-30T09:00:00.000Z",
      })),
    }));
    const [change] = useState(() => {
      outside.change = (next) =>
        setMap((known) => applyCoordinatorMapChange(known, next, "2026-12-30T12:00:00.000Z"));
      return (next: CoordinatorMapChange) => {
        changes.push(next);
        if (isAccepting) outside.change(next);
      };
    });
    return (
      <AppAtomRegistryProvider>
        <div data-coordinator className="relative h-full bg-background">
          <CoordinatorMap
            sessions={sessionsOf(props.fixture, map)}
            members={map.members}
            places={map.places}
            threads={new Map(props.fixture.threads.map((thread) => [keyOf(thread.id), thread]))}
            machines={new Map()}
            openKeys={[]}
            memory={memory}
            change={change}
          />
        </div>
      </AppAtomRegistryProvider>
    );
  }
  const container = document.createElement("div");
  container.style.cssText = "position: fixed; inset: 0 0 0 200px;";
  const screen = await render(<Host fixture={fixture} />, { container });
  if (!isFirstVisit) await stand();
  return {
    screen,
    changes,
    /** As the plus in the sidebar does. */
    give: (id: string) => act(() => outside.change({ type: "add", keys: [keyOf(id)] })),
    show: (next: Fixture) => screen.rerender(<Host fixture={next} />),
  };
}

const card = (id: string) =>
  document.querySelector<HTMLElement>(`[data-node="card"][data-n="${keyOf(id)}"]`);

/** What the card shows at the normal size. */
const near = (id: string) => card(id)!.querySelector<HTMLElement>('[data-layer="near"]')!;

const boxOf = (id: string) => {
  const { x, y } = card(id)!.getBoundingClientRect();
  return { x: Math.round(x), y: Math.round(y) };
};

const pointer = (type: string, target: EventTarget, x: number, y: number, init = {}) =>
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 7,
        pointerType: "mouse",
        button: 0,
        buttons: 1,
        clientX: x,
        clientY: y,
        ...init,
      }),
    );
  });

/** Takes a card and moves the hand by this much, without letting go. */
async function carry(id: string, by: { x: number; y: number }, init = {}) {
  const from = boxOf(id);
  const hand = { x: from.x + 20, y: from.y + 12 };
  await pointer("pointerdown", card(id)!, hand.x, hand.y);
  await pointer("pointermove", window, hand.x + by.x, hand.y + by.y, init);
  return {
    from,
    letGo: () => pointer("pointerup", window, hand.x + by.x, hand.y + by.y, init),
  };
}

describe("CoordinatorMap", () => {
  it("shows a card for each session, its project and its sub-agents", async () => {
    const { screen } = await setup({
      threads: [shell("a"), shell("b"), sub("a-helper", "a")],
      members: ["a", "b"],
      statuses: { b: "input" },
    });
    await using _screen = screen;
    expect(card("a")?.textContent).toContain("Session a");
    expect(card("b")?.textContent).toContain("Session b");
    await expect.element(screen.getByText("Shop", { exact: true })).toBeVisible();
    expect(document.querySelector(`[data-n="${keyOf("a")}/0"]`)).not.toBeNull();
    expect(card("b")).toHaveAttribute("data-calls");
    expect(card("a")).not.toHaveAttribute("data-calls");
  });

  it("shows a pill for each checker, which opens the thread of the checker", async () => {
    const check = {
      threadId: ThreadId.make("a"),
      runId: "run-a",
      since: "message",
      after: "2026-12-31T00:00:00.000Z",
      goodFrom: null,
      round: 1,
      state: "checking" as const,
      checkerId: ThreadId.make("checker-a"),
      at: "2026-12-30T10:31:00.000Z",
      summary: "",
      proof: [],
      pictures: [],
      faults: [],
      earlier: [],
    };
    const { screen, show } = await setup({ ...TWO, notes: { checks: [check] } });
    await using _screen = screen;
    const pill = screen.getByRole("button", { name: "Checker: Checks Session a" });
    await expect.element(screen.getByRole("button", { name: /1 working/ })).toBeVisible();
    await userEvent.click(pill);
    expect(screen.router!.state.location.pathname).toBe(`/${env}/checker-a`);
    expect(useCoordinatorUi.getState().open).toBeNull();

    await show({ ...TWO, notes: { checks: [{ ...check, state: "good", checkerId: null }] } });
    await expect.element(pill).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("img", { name: "Checked, no faults found" }))
      .toBeVisible();
  });

  it("saves the place of a dragged card once, when it is let go", async () => {
    const { screen, changes } = await setup(TWO);
    await using _screen = screen;
    const { from, letGo } = await carry("a", { x: 330, y: 157 });
    expect(changes).toEqual([]);
    await letGo();
    expect(changes).toEqual([
      { type: "place", places: { [keyOf("a")]: { x: expect.any(Number), y: expect.any(Number) } } },
    ]);
    await vi.waitFor(() => expect(boxOf("a").x).toBeGreaterThan(from.x + 300));
    expect(useCoordinatorUi.getState().open).toBeNull();
  });

  it("lets a project go when one of its sessions leaves during the drag", async () => {
    const { screen, changes, show } = await setup(TWO);
    await using _screen = screen;
    const head = screen.getByText("Shop", { exact: true }).element();
    const { x, y } = head.getBoundingClientRect();
    await pointer("pointerdown", head, x + 4, y + 4);
    await pointer("pointermove", window, x + 304, y + 104);
    const held = boxOf("b");
    await show({ ...TWO, threads: [shell("a", { archivedAt: at("11:00") }), shell("b")] });
    await pointer("pointerup", window, x + 304, y + 104);
    expect(changes).toEqual([
      {
        type: "place",
        places: { "project:shop": { x: expect.any(Number), y: expect.any(Number) } },
      },
    ]);
    // Nothing is in the hand any more, so the hand moves nothing.
    await pointer("pointermove", window, x + 504, y + 104);
    expect(boxOf("b").x).toBeLessThan(held.x + 100);
  });

  it("jumps into line near another box, and stays free with the command key", async () => {
    const { screen } = await setup(TWO);
    await using _screen = screen;
    const { from, letGo } = await carry("b", { x: 3, y: 180 });
    expect(boxOf("b").x).toBe(from.x);
    expect(document.querySelector("[data-guide]")).not.toBeNull();
    const hand = { x: from.x + 23, y: from.y + 192 };
    await pointer("pointermove", window, hand.x, hand.y, { metaKey: true });
    expect(boxOf("b")).toEqual({ x: from.x + 3, y: from.y + 180 });
    expect(document.querySelector("[data-guide]")).toBeNull();
    await letGo();
  });

  it("puts a card back with Escape, and saves nothing", async () => {
    const { screen, changes } = await setup(TWO);
    await using _screen = screen;
    const { from, letGo } = await carry("a", { x: 330, y: 157 });
    expect(boxOf("a")).not.toEqual(from);
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(boxOf("a")).toEqual(from));
    await letGo();
    expect(changes).toEqual([]);
  });

  it("puts a card back when the server does not take its new place", async () => {
    const { screen, changes } = await setup(TWO, { isAccepting: false });
    await using _screen = screen;
    const { from, letGo } = await carry("a", { x: 330, y: 157 });
    await letGo();
    expect(changes).toHaveLength(1);
    await vi.waitFor(() => expect(boxOf("a")).toEqual(from));
  });

  it("gives a card back to the list when it is let go over the sidebar", async () => {
    const { screen, changes } = await setup(TWO);
    await using _screen = screen;
    const list = document.createElement("div");
    list.dataset.coordinatorReturn = "";
    list.style.cssText = "position: fixed; inset: 0 auto 0 0; width: 200px;";
    screen.container.append(list);
    const { x } = boxOf("a");
    const { letGo } = await carry("a", { x: 60 - x, y: 40 });
    expect(useCoordinatorUi.getState().carry).toMatchObject({ key: keyOf("a"), over: true });
    await letGo();
    expect(useCoordinatorUi.getState().carry).toBeNull();
    expect(changes).toEqual([{ type: "remove", keys: [keyOf("a")] }]);
    await vi.waitFor(() => expect(card("a")).toBeNull());
  });

  it("brings a card into view with Tab, and opens it with Enter", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `s${index + 10}`);
    const { screen } = await setup({ threads: ids.map((id) => shell(id)), members: ids });
    await using _screen = screen;
    const last = card(ids.at(-1)!)!;
    const { bottom } = screen.container.getBoundingClientRect();
    expect(last.getBoundingClientRect().bottom).toBeGreaterThan(bottom);
    const buttons = card(ids.at(-2)!)!.querySelectorAll("button");
    await act(() => buttons[buttons.length - 1]!.focus({ preventScroll: true }));
    await userEvent.keyboard("{Tab}");
    expect(last.contains(document.activeElement)).toBe(true);
    await vi.waitFor(() => expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(bottom));
    await userEvent.keyboard("{Enter}");
    expect(useCoordinatorUi.getState().open).toBe(keyOf(ids.at(-1)!));
  });

  it("opens the first question on the first visit, and the next one after an answer", async () => {
    const { screen } = await setup(
      { ...TWO, statuses: { a: "input", b: "input" } },
      { isFirstVisit: true },
    );
    await using _screen = screen;
    const openKey = () => useCoordinatorUi.getState().open;
    await vi.waitFor(() => expect(openKey()).not.toBeNull());
    const first = openKey()!;
    await act(() =>
      useCoordinatorUi.setState({
        open: null,
        later: [{ key: first, since: null }],
        answeredAt: 1,
      }),
    );
    await vi.waitFor(() => expect(openKey()).not.toBeNull(), { timeout: 5000 });
    expect(openKey()).not.toBe(first);
  });

  it("opens nothing by itself for a finished session that only says what could come next", async () => {
    const offer = shell("a", { latestReport: { ...OFFER, at: at("10:29") } });
    const { screen } = await setup({ threads: [offer, shell("b")], members: ["a", "b"] });
    await using _screen = screen;
    await expect.element(screen.getByRole("button", { name: /What next\?/ })).toBeVisible();
    expect(useCoordinatorUi.getState().open).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /What next\?/ }));
    expect(useCoordinatorUi.getState()).toMatchObject({ open: keyOf("a"), about: false });
  });

  it("loses the box of a session that is archived while its bubble is open", async () => {
    const { screen, show } = await setup(TWO);
    await using _screen = screen;
    await act(() => useCoordinatorUi.setState({ open: keyOf("a"), about: true }));
    await vi.waitFor(() => expect(document.querySelector(".bubble")).not.toBeNull());
    await show({ ...TWO, threads: [shell("a", { archivedAt: at("11:00") }), shell("b")] });
    await vi.waitFor(() => expect(card("a")).toBeNull());
    expect(document.querySelector(".bubble")).toBeNull();
    expect(useCoordinatorUi.getState().open).toBeNull();
    expect(card("b")?.textContent).toContain("Session b");
  });

  it("hides the sessions that sleep, and says which one just woke", async () => {
    using _timers = fakeTimers({ now: Date.parse("2026-12-30T12:00:00.000Z") });
    const asleep = { snoozedAt: at("11:00"), snoozedUntil: at("14:00") };
    const { screen } = await setup({
      threads: [
        shell("a", asleep),
        shell("b", asleep),
        shell("c", { ...asleep, snoozeWakeMessage: "Go on" }),
        shell("d", { snoozedAt: at("10:45"), snoozedUntil: at("11:30") }),
      ],
      members: ["a", "b", "c", "d"],
      statuses: { b: "working", c: "input" },
    });
    await using _screen = screen;
    expect(card("a")).toBeNull();
    expect(card("b")).toBeNull();
    expect(near("c").textContent).toContain("Needs you");
    expect(near("d").textContent).toMatch(/Woke$/);
  });

  it("stops a ringing bell without opening the box", async () => {
    const { screen } = await setup(TWO);
    await using _screen = screen;
    await act(() => useSessionAlarmStore.setState({ armed: [keyOf("a")] }));
    await expect.element(screen.getByRole("img", { name: "Alarm on" })).toBeVisible();
    await act(() => useSessionAlarmStore.getState().startRinging(keyOf("a"), "Session a"));
    await userEvent.click(screen.getByRole("button", { name: "Stop alarm" }));
    expect(useSessionAlarmStore.getState().ringing).toEqual({});
    expect(useCoordinatorUi.getState().open).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Session a, Done" }));
    expect(useCoordinatorUi.getState().open).toBe(keyOf("a"));
  });

  it("opens the menu of a session with a right-click, and nothing else", async () => {
    using _environment = installFakeEnvironment([threadWithHistory("a", 1)]);
    const { screen, changes } = await setup(TWO);
    await using _screen = screen;
    const ref = { environmentId: env, threadId: ThreadId.make("a") };
    await vi.waitFor(() => expect(readThreadShell(ref)).not.toBeNull(), { timeout: 5000 });
    const from = boxOf("a");
    // On a Mac the control key and the first button are a right-click too.
    await pointer("pointerdown", card("a")!, from.x + 20, from.y + 12, { ctrlKey: true });
    await userEvent.click(card("a")!, { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
    await pointer("pointermove", window, from.x + 200, from.y + 200);
    await pointer("pointerup", window, from.x + 200, from.y + 200);
    expect(boxOf("a")).toEqual(from);
    expect(changes).toEqual([]);
    expect(useCoordinatorUi.getState().open).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menuitem", { name: "Copy link" })).not.toBeInTheDocument();
  });

  it("opens the first question with the blue button, which goes away while a box is open", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const { screen } = await setup({
      // The last one is finished and only says what could come next, so the button leaves it out.
      threads: ids.map((id) =>
        shell(id, id === "e" ? { latestReport: { ...OFFER, at: at("10:29") } } : {}),
      ),
      members: ids,
      statuses: { a: "input", b: "input" },
    });
    await using _screen = screen;
    const button = screen.getByRole("button", { name: "Answer 2 questions" });
    // It covers no card when the whole map is in view.
    await userEvent.click(screen.getByRole("button", { name: "Whole map" }));
    await stand();
    expect(card("e")!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      button.element().getBoundingClientRect().top,
    );
    await userEvent.click(button);
    expect(useCoordinatorUi.getState().open).toBe(keyOf("a"));
    const dock = document.querySelector<HTMLElement>("[data-dock]")!;
    expect(dock.inert).toBe(true);
    await vi.waitFor(() => expect(getComputedStyle(dock).opacity).toBe("0"));
    await act(() => useCoordinatorUi.setState({ open: null }));
    expect(dock.inert).toBe(false);
  });

  it("shows the whole map after each new card, until the hand moves the map", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `s${index + 10}`);
    const { screen, give } = await setup({
      threads: ids.map((id) => shell(id)),
      members: ids.slice(0, 1),
    });
    await using _screen = screen;
    const { top, bottom } = screen.container.getBoundingClientRect();
    const coordinator = document.querySelector('[data-node="coord"]')!;
    for (const id of ids.slice(1, 11)) await give(id);
    const world = document.querySelector<HTMLElement>("[data-world]")!;
    await vi.waitFor(
      () => {
        // The map stands still.
        expect(world.style.willChange).toBe("");
        expect(card(ids[10]!)!.getBoundingClientRect().bottom).toBeLessThan(bottom);
        expect(coordinator.getBoundingClientRect().top).toBeGreaterThan(top);
      },
      { timeout: 5000 },
    );

    const width = () => Math.round(coordinator.getBoundingClientRect().width);
    const map = document.querySelector("[data-map]")!;
    await act(() => {
      map.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, ctrlKey: true, cancelable: true }));
    });
    const byHand = width();
    await give(ids[11]!);
    await vi.waitFor(() => {
      expect(card(ids[11]!)!.getBoundingClientRect().bottom).toBeLessThan(bottom);
    });
    expect(width()).toBe(byHand);
  });

  it("takes the last answer back with Z", async () => {
    const { screen } = await setup(TWO);
    await using _screen = screen;
    const send = vi.fn(async () => {});
    const onUndo = vi.fn();
    holdInboxSend({ label: "Option 2 sent", key: keyOf("a"), send, onUndo });
    await userEvent.keyboard("z");
    expect(onUndo).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it("gives the focus back to the card when its box closes, but not after an answer", async () => {
    const { screen } = await setup(TWO);
    await using _screen = screen;
    await act(() => useCoordinatorUi.setState({ open: keyOf("a") }));
    await vi.waitFor(() => expect(document.querySelector(".bubble")).not.toBeNull());
    await userEvent.keyboard("{Escape}");
    expect(useCoordinatorUi.getState().open).toBeNull();
    expect(card("a")!.contains(document.activeElement)).toBe(true);

    await userEvent.keyboard("{Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(card("a")!.contains(document.activeElement)).toBe(true);

    await userEvent.keyboard("{Enter}");
    await userEvent.click(screen.getByRole("region", { name: "Session a" }));
    await act(() => (document.activeElement as HTMLElement).blur());
    await act(() => useCoordinatorUi.setState({ open: null, answeredAt: 1 }));
    expect(document.activeElement).toBe(document.body);
  });
});
