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
import { InboxTabs } from "../inbox/InboxTabs";
import { useInboxView } from "../inbox/useInboxView";
import { SidebarProvider } from "../ui/sidebar";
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
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));
// The real view by default; the tab tests swap in a fixed view.
vi.mock(import("../inbox/useInboxView"), async (original) => {
  const actual = await original();
  return { useInboxView: vi.fn(actual.useInboxView) };
});
const realUseInboxView = vi.mocked(useInboxView).getMockImplementation()!;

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
  return {
    [Symbol.dispose]: () => void vi.mocked(useInboxView).mockImplementation(realUseInboxView),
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
    await userEvent.click(page.getByRole("button", { name: "Threads" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/"));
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
});
