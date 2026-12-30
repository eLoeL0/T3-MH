import { buildInboxView, type InboxThreadStatus } from "@t3tools/client-runtime/state/inbox";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CoordinatorMap as CoordinatorMapState,
  CoordinatorMapChange,
} from "@t3tools/contracts/coordinatorMap";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { applyCoordinatorMapChange, emptyCoordinatorMap } from "@t3tools/shared/coordinatorMap";
import * as DateTime from "effect/DateTime";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "./coordinator.css";

import { act, render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { makeThreadFixture } from "../../test-fixtures";
import { CoordinatorMap } from "./CoordinatorMap";
import { useCoordinatorUi } from "./coordinatorUi";
import type { MapMemory } from "./mapController";
import { buildMapSessions } from "./mapModel";

const env = EnvironmentId.make("env");
const keyOf = (id: string) => `env:${id}`;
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
}

function sessionsOf({ threads, statuses = {} }: Fixture, map: CoordinatorMapState) {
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
    now: Date.parse("2026-12-30T12:00:00.000Z"),
    lastVisitedAt: () => undefined,
  });
}

const TWO: Fixture = { threads: [shell("a"), shell("b")], members: ["a", "b"] };

/** The map with a state that keeps its changes, as the server does. */
async function setup(fixture: Fixture, { isAccepting = true, isFirstVisit = false } = {}) {
  useCoordinatorUi.setState({ open: null, about: false, later: [], answeredAt: null, carry: null });
  await page.viewport(1200, 800);
  const changes: CoordinatorMapChange[] = [];
  // Without a first look, the map stands still from the start.
  const memory: MapMemory = {
    camera: isFirstVisit ? null : { z: 1, cx: 400, cy: 200 },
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
    const [change] = useState(() => (next: CoordinatorMapChange) => {
      changes.push(next);
      if (isAccepting) {
        setMap((known) => applyCoordinatorMapChange(known, next, "2026-12-30T12:00:00.000Z"));
      }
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
  return {
    screen,
    changes,
    show: (next: Fixture) => screen.rerender(<Host fixture={next} />),
  };
}

const card = (id: string) =>
  document.querySelector<HTMLElement>(`[data-node="card"][data-n="${keyOf(id)}"]`);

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
    await act(() => useCoordinatorUi.setState({ open: null, later: [first], answeredAt: 1 }));
    await vi.waitFor(() => expect(openKey()).not.toBeNull(), { timeout: 5000 });
    expect(openKey()).not.toBe(first);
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
});
