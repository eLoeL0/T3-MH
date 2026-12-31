import type { InboxRow, InboxView } from "@t3tools/client-runtime/state/inbox";
import { createMemoryHistory } from "@tanstack/react-router";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorMapChange } from "@t3tools/contracts/coordinatorMap";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { InboxTabs } from "../inbox/InboxTabs";
import { useCoordinatorUi } from "../coordinator/coordinatorUi";
import { useAllInboxView, useInboxView } from "../inbox/useInboxView";
import { SidebarProvider } from "../ui/sidebar";
import { startMainAppLocationTracking } from "./mainAppLocation";
import { SidebarViewSwitch } from "./SidebarViewSwitch";

// The socket is the only fake layer for the app tests, as in test/appScenarios.renders.tsx.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
// The real view by default; the tab tests swap in a fixed view.
vi.mock(import("../inbox/useInboxView"), async (original) => {
  const actual = await original();
  return {
    useInboxView: vi.fn(actual.useInboxView),
    useAllInboxView: vi.fn(actual.useAllInboxView),
  };
});
const realUseInboxView = vi.mocked(useInboxView).getMockImplementation()!;
const realUseAllInboxView = vi.mocked(useAllInboxView).getMockImplementation()!;

const coordinator = vi.hoisted(() => ({
  supported: false,
  keys: [] as ReadonlyArray<string>,
  listeners: new Set<() => void>(),
}));
// The map lives on a server; this one serves the keys that `onMap` puts on it.
vi.mock(import("../coordinator/useCoordinatorMap"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const { mapEnvironmentIdAtom } = await original();
  const useKeys = () =>
    useSyncExternalStore(
      (listener) => {
        coordinator.listeners.add(listener);
        return () => void coordinator.listeners.delete(listener);
      },
      () => coordinator.keys,
    );
  const change = (next: CoordinatorMapChange) => {
    if (next.type === "add") publishMap([...coordinator.keys, ...next.keys]);
    if (next.type === "remove")
      publishMap(coordinator.keys.filter((key) => !next.keys.includes(key)));
    return Promise.resolve(true);
  };
  return {
    mapEnvironmentIdAtom,
    useCoordinatorMapControl: () => {
      useKeys();
      return { supported: coordinator.supported, change };
    },
    useCoordinatorMap: () => ({
      supported: coordinator.supported,
      map: {
        revision: 0,
        members: useKeys().map((key) => ({ key, addedAt: "2026-01-01T00:00:00.000Z" })),
        places: {},
      },
      change,
    }),
    useIsOnMap: (threadKey) => useKeys().includes(threadKey),
  };
});

function publishMap(keys: ReadonlyArray<string>) {
  coordinator.keys = keys;
  for (const listener of coordinator.listeners) listener();
}

/** A server with a map that holds these threads, until disposed. */
function onMap(...ids: ReadonlyArray<string>): Disposable {
  coordinator.supported = true;
  publishMap(ids.map((id) => `${ENVIRONMENT_ID}:${id}`));
  return {
    [Symbol.dispose]: () => {
      coordinator.supported = false;
      publishMap([]);
    },
  };
}

// Installed before the app starts, which discovers its environment on load.
const THREADS = ["thread-a", "thread-b"].map((name) => threadWithHistory(name, 1));
installFakeEnvironment(THREADS);

function row(id: string, urgent = false): InboxRow {
  const thread = makeThreadFixture({
    id: ThreadId.make(id),
    title: id,
    environmentId: ENVIRONMENT_ID,
  });
  return {
    key: `${thread.environmentId}:${id}`,
    thread,
    tab: "needs-you",
    reason: "approval",
    activity: null,
    urgent,
    score: 5,
    unread: false,
    filed: false,
    queuePosition: null,
    summary: "",
  };
}

/** Serves a fixed view until disposed: `using _view = fixedView(...)`. */
function fixedView(view: InboxView): Disposable {
  vi.mocked(useInboxView).mockImplementation(() => view);
  vi.mocked(useAllInboxView).mockImplementation(() => view);
  return {
    [Symbol.dispose]: () => {
      vi.mocked(useInboxView).mockImplementation(realUseInboxView);
      vi.mocked(useAllInboxView).mockImplementation(realUseAllInboxView);
    },
  };
}

const tabButton = (tab: string) =>
  page.elementLocator(document.querySelector(`[data-inbox-tab="${tab}"]`)!);

describe("InboxTabs", () => {
  it("shows the four tabs with counts and marks the active tab", async () => {
    using _view = fixedView({
      needsYou: [row("a"), row("b", true), row("c")],
      inProgress: [row("d")],
      later: [row("e"), row("f")],
      done: [row("g")],
    });
    await using screen = await render(<InboxTabs activeTab="needs-you" />, { router: "/inbox" });

    await expect.element(tabButton("needs-you")).toHaveTextContent("Needs you3");
    await expect.element(tabButton("in-progress")).toHaveTextContent("In progress1");
    await expect.element(tabButton("later")).toHaveTextContent("Later2");
    expect(document.querySelector('[data-inbox-tab="done"]')?.textContent).toBe("Done");
    expect(
      screen.container.querySelector('[data-inbox-tab="needs-you"] > span:last-child')?.className ??
        "",
    ).toContain("text-warning-foreground");
    await expect.element(tabButton("needs-you")).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(tabButton("later"));
    await vi.waitFor(() => expect(screen.router!.state.location.search).toEqual({ tab: "later" }));
  });

  it("keeps the needs-you count muted when no row is urgent", async () => {
    using _view = fixedView({ needsYou: [row("a")], inProgress: [], later: [], done: [] });
    await using screen = await render(<InboxTabs activeTab="needs-you" />, { router: "/inbox" });
    expect(
      screen.container.querySelector('[data-inbox-tab="needs-you"] > span:last-child')?.className ??
        "",
    ).not.toContain("text-warning-foreground");
  });
});

describe("SidebarViewSwitch", () => {
  const view: InboxView = { needsYou: [], inProgress: [], later: [], done: [] };

  it("opens the Inbox, and Threads goes back to the thread", async () => {
    using _view = fixedView(view);
    await using screen = await render(
      <SidebarProvider>
        <SidebarViewSwitch />
      </SidebarProvider>,
      { router: "/environment-a/thread-a" },
    );
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(screen.router!) };
    await expect
      .element(page.getByRole("button", { name: "Threads" }))
      .toHaveAttribute("aria-pressed", "true");
    await userEvent.click(page.getByRole("button", { name: "Inbox" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/inbox"));
    await expect
      .element(page.getByRole("button", { name: "Inbox" }))
      .toHaveAttribute("aria-pressed", "true");
    await userEvent.click(page.getByRole("button", { name: "Threads" }));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/environment-a/thread-a"),
    );
  });

  it("goes home when the Inbox was the first page", async () => {
    using _view = fixedView(view);
    await using screen = await render(
      <SidebarProvider>
        <SidebarViewSwitch />
      </SidebarProvider>,
      { router: "/inbox" },
    );
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(screen.router!) };
    await userEvent.click(page.getByRole("button", { name: "Threads" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/"));
  });

  it("goes from Threads to the Inbox to the Coordinator and back to the thread", async () => {
    using _view = fixedView(view);
    using _map = onMap();
    await using screen = await render(
      <SidebarProvider>
        <SidebarViewSwitch />
      </SidebarProvider>,
      { router: "/environment-a/thread-a" },
    );
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(screen.router!) };
    for (const [name, path] of [
      ["Inbox", "/inbox"],
      ["Coordinator", "/coordinator"],
      ["Threads", "/environment-a/thread-a"],
    ] as const) {
      const button = page.getByRole("button", { name });
      await userEvent.click(button);
      await vi.waitFor(() => expect(screen.router!.state.resolvedLocation?.pathname).toBe(path));
      await expect.element(button).toHaveAttribute("aria-pressed", "true");
    }
  });

  it("counts only the questions of threads on the map, and hides without one", async () => {
    using _view = fixedView({
      ...view,
      needsYou: [row("a"), { ...row("b"), reason: "finished" }, row("c")],
    });
    const map = onMap("a", "b");
    await using _screen = await render(
      <SidebarProvider>
        <SidebarViewSwitch />
      </SidebarProvider>,
      { router: "/inbox" },
    );
    await expect
      .element(page.getByRole("button", { name: "Coordinator" }))
      .toHaveTextContent("Coordinator1");
    await act(() => map[Symbol.dispose]());
    await expect.element(page.getByRole("button", { name: "Coordinator" })).not.toBeInTheDocument();
  });
});

describe("Sidebar in Inbox mode", () => {
  const threadRow = (id: string) =>
    document.querySelector(`li[data-thread-item="${ENVIRONMENT_ID}:${id}"]`);

  async function mountApp(path: string) {
    await page.viewport(1400, 900);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
    await router.load();
    const container = document.createElement("div");
    container.style.cssText = "height: 900px; width: 1400px;";
    const screen = await render(<AppRoot router={router} />, { container, router: false });
    return { screen, router };
  }

  it("keeps the thread list on /inbox and lights up the thread on screen", async () => {
    const shown = THREADS[1]!.id;
    using _view = fixedView({ needsYou: [row(shown)], inProgress: [], later: [], done: [] });
    const { screen } = await mountApp("/inbox");
    await using _app = screen;
    await vi.waitFor(() => expect(threadRow(shown)).not.toBeNull(), { timeout: 10_000 });
    expect(document.querySelector('input[aria-label="Search threads"]')).not.toBeNull();
    await vi.waitFor(() =>
      expect(threadRow(shown)?.querySelector("[aria-current]")).not.toBeNull(),
    );
    expect(threadRow(THREADS[0]!.id)?.querySelector("[aria-current]") ?? null).toBeNull();
  });

  it("lights up the row of the card that is open on the map", async () => {
    using _map = onMap();
    using _open = {
      [Symbol.dispose]: () => useCoordinatorUi.setState({ open: null }),
    };
    const shown = THREADS[0]!.id;
    const { screen } = await mountApp("/coordinator");
    await using _app = screen;
    await vi.waitFor(() => expect(threadRow(shown)).not.toBeNull());
    expect(threadRow(shown)?.querySelector("[aria-current]") ?? null).toBeNull();
    await act(() => useCoordinatorUi.setState({ open: `${ENVIRONMENT_ID}:${shown}` }));
    await vi.waitFor(() =>
      expect(threadRow(shown)?.querySelector("[aria-current]")).not.toBeNull(),
    );
  });

  it("gives a thread to the coordinator, and Needs you leaves it out until it comes back", async () => {
    using _map = onMap();
    const { screen } = await mountApp("/inbox");
    await using _app = screen;
    await expect.element(tabButton("needs-you")).toHaveTextContent("Needs you2");
    const id = THREADS[0]!.id;
    const give = threadRow(id)!.querySelector<HTMLButtonElement>(
      '[aria-label="Give it to the coordinator"]',
    )!;
    await act(() => give.click());
    await expect.element(tabButton("needs-you")).toHaveTextContent("Needs you1");
    expect(threadRow(id)?.querySelector('[aria-label="With the coordinator"]')).not.toBeNull();
    // It finished without a question, so the coordinator holds nothing that waits.
    expect(document.body.textContent).not.toContain("with the coordinator.");

    await act(() => publishMap([]));
    await expect.element(tabButton("needs-you")).toHaveTextContent("Needs you2");
  });

  it("the Inbox says how many questions are with the coordinator, also when it is empty", async () => {
    using _map = onMap("a", "b");
    vi.mocked(useAllInboxView).mockImplementation(() => ({
      needsYou: [row("a"), row("b"), row("c")],
      inProgress: [],
      later: [],
      done: [],
    }));
    vi.mocked(useInboxView).mockImplementation(() => ({
      needsYou: [],
      inProgress: [],
      later: [],
      done: [],
    }));
    using _view = {
      [Symbol.dispose]: () => {
        vi.mocked(useInboxView).mockImplementation(realUseInboxView);
        vi.mocked(useAllInboxView).mockImplementation(realUseAllInboxView);
      },
    };
    const { screen, router } = await mountApp("/inbox");
    await using _app = screen;
    await expect
      .element(page.getByText("2 more questions are with the coordinator."))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Go there" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/coordinator"));
  });

  it("shows where to let go only while a card of the map is in the hand", async () => {
    using _map = onMap();
    using _carry = { [Symbol.dispose]: () => useCoordinatorUi.setState({ carry: null }) };
    const { screen } = await mountApp("/coordinator");
    await using _app = screen;
    await vi.waitFor(() =>
      expect(document.querySelector("[data-coordinator-return]")).not.toBeNull(),
    );
    const carry = { key: `${ENVIRONMENT_ID}:thread-a`, x: 0, y: 0, over: false };
    expect(document.body.textContent).not.toContain("to take it back");
    await act(() => useCoordinatorUi.setState({ carry }));
    await expect.element(page.getByText("Drop here to take it back")).toBeVisible();
    await act(() => useCoordinatorUi.setState({ carry: { ...carry, over: true } }));
    await expect.element(page.getByText("Let go to take it back")).toBeVisible();
  });
});
