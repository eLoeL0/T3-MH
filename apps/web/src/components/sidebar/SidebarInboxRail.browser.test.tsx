import type { InboxRow, InboxView } from "@t3tools/client-runtime/state/inbox";
import { createMemoryHistory } from "@tanstack/react-router";
import { ThreadId } from "@t3tools/contracts";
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
import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { useInboxView } from "../inbox/useInboxView";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarInboxButton } from "./SidebarInboxButton";
import { SidebarInboxRail } from "./SidebarInboxRail";

// The socket is the only fake layer for the app tests, as in test/appScenarios.renders.tsx.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));
// The real view by default; the rail tests swap in a fixed view.
vi.mock(import("../inbox/useInboxView"), async (original) => {
  const actual = await original();
  return { useInboxView: vi.fn(actual.useInboxView) };
});
const realUseInboxView = vi.mocked(useInboxView).getMockImplementation()!;

// Installed before the app starts, which discovers its environment on load.
const THREADS = ["thread-a", "thread-b"].map((name) => threadWithHistory(name, 1));
installFakeEnvironment(THREADS);

function row(id: string, urgent = false): InboxRow {
  const thread = makeThreadFixture({ id: ThreadId.make(id), title: id });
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
  return {
    [Symbol.dispose]: () => void vi.mocked(useInboxView).mockImplementation(realUseInboxView),
  };
}

const railRow = (tab: string) =>
  page.elementLocator(document.querySelector(`[data-inbox-rail-tab="${tab}"]`)!);

describe("SidebarInboxRail", () => {
  it("shows the four rows with counts and marks the active tab", async () => {
    using _view = fixedView({
      needsYou: [row("a"), row("b", true), row("c")],
      inProgress: [row("d")],
      later: [row("e"), row("f")],
      done: [row("g")],
    });
    await using screen = await render(
      <SidebarProvider>
        <SidebarInboxRail />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    for (const tab of ["needs-you", "in-progress", "later", "done"]) {
      expect(screen.container.querySelector(`[data-inbox-rail-tab="${tab}"]`)).not.toBeNull();
    }
    await expect.element(railRow("needs-you")).toHaveTextContent("Needs you3");
    await expect.element(railRow("in-progress")).toHaveTextContent("In progress1");
    await expect.element(railRow("later")).toHaveTextContent("Later2");
    expect(document.querySelector('[data-inbox-rail-tab="done"]')?.textContent).toBe("Done");
    expect(
      screen.container.querySelector('[data-inbox-rail-tab="needs-you"] > span:last-child')
        ?.className ?? "",
    ).toContain("text-warning-foreground");
    await expect.element(railRow("needs-you")).toHaveAttribute("data-active", "true");

    await userEvent.click(railRow("later"));
    await vi.waitFor(() => expect(screen.router!.state.location.search).toEqual({ tab: "later" }));
    await expect.element(railRow("later")).toHaveAttribute("data-active", "true");
    await expect.element(railRow("needs-you")).toHaveAttribute("data-active", "false");

    await userEvent.click(railRow("needs-you"));
    await vi.waitFor(() => expect(screen.router!.state.location.search).toEqual({}));
  });

  it("keeps the needs-you count muted when no row is urgent", async () => {
    using _view = fixedView({ needsYou: [row("a")], inProgress: [], later: [], done: [] });
    await using screen = await render(
      <SidebarProvider>
        <SidebarInboxRail />
      </SidebarProvider>,
      { router: "/inbox" },
    );
    expect(
      screen.container.querySelector('[data-inbox-rail-tab="needs-you"] > span:last-child')
        ?.className ?? "",
    ).not.toContain("text-warning-foreground");
  });
});

describe("SidebarInboxButton", () => {
  const view: InboxView = { needsYou: [], inProgress: [], later: [], done: [] };

  it("goes back when clicked while the Inbox is open", async () => {
    using _view = fixedView(view);
    await using screen = await render(
      <SidebarProvider>
        <SidebarInboxButton />
      </SidebarProvider>,
      { router: "/environment-a/thread-a" },
    );
    await screen.router!.navigate({ to: "/inbox" });
    await userEvent.click(page.getByRole("button", { name: "Inbox" }));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/environment-a/thread-a"),
    );
  });

  it("goes home when the Inbox was the first page", async () => {
    using _view = fixedView(view);
    await using screen = await render(
      <SidebarProvider>
        <SidebarInboxButton />
      </SidebarProvider>,
      { router: "/inbox" },
    );
    await userEvent.click(page.getByRole("button", { name: "Inbox" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/"));
  });
});

describe("Sidebar in Inbox mode", () => {
  const threadRow = () => document.querySelector("[data-thread-item]");
  const inboxButton = () =>
    [...document.querySelectorAll<HTMLElement>('[data-sidebar="menu-button"]')].find((button) =>
      button.textContent?.startsWith("Inbox"),
    );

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

  it("shows the thread list and no rail on a thread route", async () => {
    const { screen } = await mountApp(`/${ENVIRONMENT_ID}/${THREADS[0]!.id}`);
    await using _app = screen;
    await vi.waitFor(() => expect(threadRow()).not.toBeNull(), { timeout: 10_000 });
    expect(document.querySelector('input[aria-label="Search threads"]')).not.toBeNull();
    expect(document.querySelector("[data-inbox-rail-tab]")).toBeNull();
  });

  it("replaces the header and the list with the rail on /inbox", async () => {
    const { screen } = await mountApp("/inbox");
    await using _app = screen;
    await vi.waitFor(
      () => expect(document.querySelector('[data-inbox-rail-tab="done"]')).not.toBeNull(),
      {
        timeout: 10_000,
      },
    );
    expect(document.querySelectorAll("[data-inbox-rail-tab]")).toHaveLength(4);
    expect(document.querySelector('input[aria-label="Search threads"]')).toBeNull();
    expect(threadRow()).toBeNull();
    expect(inboxButton()?.dataset.active).toBe("true");
  });
});
