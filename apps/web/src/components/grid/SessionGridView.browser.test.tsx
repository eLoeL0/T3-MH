import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";

import { act, render } from "../../../test/render";
import { attachTimelineViewport } from "../chat/timelineViewport";
import { ComposerHandleContext } from "../../composerHandleContext";
import { removeGridSession } from "../../sessionGridActions";
import type { PaneLocation } from "../../sessionGrid.logic";
import { useSessionGridStore } from "../../sessionGridStore";
import { clearSidebarOrder, publishSidebarOrder } from "../../sidebarOrderStore";
import { threadColorCss, useThreadColorStore } from "../../threadColorStore";
import { ThreadRouteView } from "../ThreadRouteView";
import { SessionGridButton } from "./GridSizePicker";
import { SessionGridView } from "./SessionGridView";

const mocks = vi.hoisted(() => ({
  renders: new Map<string, number>(),
  sharedComposerRef: { current: null },
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the real ChatView needs a live environment; these tests count its renders and read the contexts each pane gives it
vi.mock("../ChatView", async () => {
  const { use } = await import("react");
  const { BackgroundThreadContext } = await import("../chat/backgroundThread");
  const { ComposerHandleContext } = await import("../../composerHandleContext");
  return {
    default: function MockChatView(props: { threadId: string; gridPane?: unknown }) {
      const background = use(BackgroundThreadContext);
      const composerRef = use(ComposerHandleContext);
      mocks.renders.set(props.threadId, (mocks.renders.get(props.threadId) ?? 0) + 1);
      return (
        <textarea
          aria-label={`composer ${props.threadId}`}
          data-background={String(background)}
          data-grid-pane={String(props.gridPane !== undefined)}
          data-shared-composer={String(composerRef === mocks.sharedComposerRef)}
        />
      );
    },
  };
});

const PRESET = "preset";
const gridState = () => {
  const { presets, open } = useSessionGridStore.getState();
  const preset = presets[0]!;
  const members = preset.source.kind === "custom" ? preset.source.members : [];
  return { members, rows: preset.rows, cols: preset.cols, open };
};

const key = (thread: string) =>
  scopedThreadKey(scopeThreadRef(EnvironmentId.make("env"), ThreadId.make(thread)));

async function setup(input: {
  members: string[];
  order?: string[];
  rows?: number;
  cols?: number;
  open?: boolean;
}) {
  await page.viewport(1400, 900);
  mocks.renders.clear();
  const members = input.members.map(key);
  const orderKeys = (input.order ?? input.members).map(key);
  useThreadColorStore.setState({ colors: {} });
  useSessionGridStore.setState({
    presets: [
      {
        id: PRESET,
        name: null,
        rows: input.rows ?? 2,
        cols: input.cols ?? 2,
        source: { kind: "custom", members },
      },
    ],
    activePresetId: PRESET,
    lastCustomPresetId: null,
    open: input.open ?? true,
  });
  clearSidebarOrder();
  publishOrder(orderKeys);
}

function publishOrder(
  orderKeys: string[],
  extra: {
    locations?: ReadonlyMap<string, PaneLocation>;
    canDrag?: ReadonlySet<string>;
    movePane?: (activeKey: string, overKey: string) => void;
  } = {},
) {
  publishSidebarOrder({
    orderKeys,
    existingKeys: new Set(orderKeys),
    locations: new Map(),
    projectKeys: new Map(),
    projectNames: new Map(),
    canDrag: new Set(),
    movePane: () => {},
    ...extra,
  });
}

const pane = (container: HTMLElement, thread: string) =>
  container.querySelector<HTMLElement>(`[data-session-grid-pane="${key(thread)}"]`)!;
const panes = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-session-grid-pane]")].map(
    (element) => element.dataset.sessionGridPane,
  );

function sizedContainer(width: number) {
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  container.style.height = "600px";
  return container;
}

it("places panes in sidebar order, with no empty cells and a stable DOM order", async () => {
  await setup({ members: ["b", "a"], order: ["a", "b"] });
  await using screen = await render(<SessionGridView focusedKey={key("a")} background={false} />, {
    container: sizedContainer(900),
  });
  expect(panes(screen.container)).toEqual([key("a"), key("b")]);
  const left = pane(screen.container, "a").getBoundingClientRect();
  const right = pane(screen.container, "b").getBoundingClientRect();
  expect(left.left).toBeLessThan(right.left);
  expect(left.top).toBe(right.top);
  // Two panes in a 2x2 pick fill one row: no placeholder and no empty space.
  expect(right.bottom - left.top).toBeGreaterThan(500);

  const nodeA = pane(screen.container, "a");
  const composerB = screen.container.querySelector<HTMLTextAreaElement>(
    '[aria-label="composer b"]',
  )!;
  composerB.focus();
  await act(() => publishOrder([key("b"), key("a")]));
  // Visual order swaps, but DOM order holds, so a move cannot drop focus or reload an iframe.
  expect(panes(screen.container)).toEqual([key("a"), key("b")]);
  expect(pane(screen.container, "a")).toBe(nodeA);
  expect(document.activeElement).toBe(composerB);
  expect(pane(screen.container, "b").getBoundingClientRect().left).toBeLessThan(
    pane(screen.container, "a").getBoundingClientRect().left,
  );
});

it("stretches the last row to the full width", async () => {
  await setup({ members: ["a", "b", "c", "d", "e"], rows: 2, cols: 3 });
  await using screen = await render(<SessionGridView focusedKey={key("a")} background={false} />, {
    container: sizedContainer(1200),
  });
  const firstRow = pane(screen.container, "a").getBoundingClientRect();
  const lastRow = pane(screen.container, "d").getBoundingClientRect();
  const end = pane(screen.container, "e").getBoundingClientRect();
  expect(lastRow.width).toBeGreaterThan(firstRow.width);
  expect(lastRow.top).toBeGreaterThan(firstRow.top);
  expect(end.right).toBeCloseTo(pane(screen.container, "c").getBoundingClientRect().right, 0);
});

it("gives shortcuts to the route pane only, and to none under a modal page", async () => {
  await setup({ members: ["a", "b"] });
  await using screen = await render(<SessionGridView focusedKey={key("b")} background={false} />);
  const background = (thread: string) =>
    screen.container.querySelector<HTMLElement>(`[aria-label="composer ${thread}"]`)!.dataset
      .background;
  expect(pane(screen.container, "b").hasAttribute("data-focused")).toBe(true);
  expect(pane(screen.container, "a").hasAttribute("data-focused")).toBe(false);
  expect(background("b")).toBe("false");
  expect(background("a")).toBe("true");
  await screen.rerender(<SessionGridView focusedKey={key("b")} background />);
  expect(background("b")).toBe("true");
});

it("hands the shared composer handle to the route pane only", async () => {
  await setup({ members: ["a", "b"] });
  function Tree({ focused }: { focused: string }) {
    return (
      <ComposerHandleContext value={mocks.sharedComposerRef}>
        <SessionGridView focusedKey={key(focused)} background={false} />
      </ComposerHandleContext>
    );
  }
  await using screen = await render(<Tree focused="a" />);
  const shared = (thread: string) =>
    screen.container.querySelector<HTMLElement>(`[aria-label="composer ${thread}"]`)!.dataset
      .sharedComposer;
  expect([shared("a"), shared("b")]).toEqual(["true", "false"]);
  await screen.rerender(<Tree focused="b" />);
  expect([shared("a"), shared("b")]).toEqual(["false", "true"]);
});

it("shows how many sessions stay outside the grid", async () => {
  await setup({ members: ["a", "b", "c", "d", "e", "f", "g"] });
  await using screen = await render(<SessionGridView focusedKey={key("a")} background={false} />);
  expect(panes(screen.container)).toHaveLength(4);
  await expect.element(screen.getByText("+3 outside the grid")).toBeInTheDocument();
});

it("uses the session colour on the pane, and nothing without a colour", async () => {
  await setup({ members: ["a", "b"] });
  useThreadColorStore.setState({ colors: { [key("a")]: "rose" } });
  await using screen = await render(<SessionGridView focusedKey={key("a")} background={false} />);
  expect(pane(screen.container, "a").style.getPropertyValue("--session-color")).toBe(
    threadColorCss("rose"),
  );
  expect(pane(screen.container, "b").style.getPropertyValue("--session-color")).toBe("");
});

it("keeps a minimum pane size and scrolls", async () => {
  const threads = Array.from({ length: 25 }, (_, index) => `t${index}`);
  await setup({ members: threads, rows: 5, cols: 5 });
  await using screen = await render(<SessionGridView focusedKey={key("t0")} background={false} />, {
    container: sizedContainer(600),
  });
  const box = pane(screen.container, "t0").getBoundingClientRect();
  expect(box.width).toBeGreaterThanOrEqual(320);
  expect(box.height).toBeGreaterThanOrEqual(320);
  const scroller = pane(screen.container, "t0").parentElement!;
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
});

it("fits three columns without sideways scroll when the width allows it", async () => {
  await setup({ members: ["a", "b", "c"], rows: 3, cols: 3 });
  await using screen = await render(<SessionGridView focusedKey={key("a")} background={false} />, {
    container: sizedContainer(1024),
  });
  const scroller = pane(screen.container, "a").parentElement!;
  expect(scroller.scrollWidth).toBe(scroller.clientWidth);
});

it("moves the route only on a user press or Tab into a pane", async () => {
  await setup({ members: ["a", "b", "c"], rows: 2, cols: 2 });
  await using screen = await render(<SessionGridView focusedKey={key("a")} background={false} />, {
    router: "/env/a",
  });
  const pathname = () => screen.router!.state.location.pathname;
  const composer = (thread: string) =>
    screen.container.querySelector<HTMLTextAreaElement>(`[aria-label="composer ${thread}"]`)!;

  // A pane that takes focus by itself must not move the route.
  await act(() => composer("c").focus());
  expect(pathname()).toBe("/env/a");

  await userEvent.click(composer("b"));
  await vi.waitFor(() => expect(pathname()).toBe("/env/b"));

  await screen.rerender(<SessionGridView focusedKey={key("b")} background={false} />);
  composer("b").focus();
  await userEvent.tab();
  await vi.waitFor(() => expect(pathname()).toBe("/env/c"));
});

it("re-renders only the two panes that swap focus", async () => {
  await setup({ members: ["a", "b", "c"] });
  await using screen = await render(<SessionGridView focusedKey={key("a")} background={false} />);
  const before = mocks.renders.get("c");
  const beforeA = mocks.renders.get("a") ?? 0;
  await screen.rerender(<SessionGridView focusedKey={key("b")} background={false} />);
  expect(mocks.renders.get("c")).toBe(before);
  expect(mocks.renders.get("a")).toBe(beforeA + 1);
});

it("removes a pane without moving the route when it is not the focused one", async () => {
  await setup({ members: ["a", "b"] });
  await using screen = await render(<SessionGridView focusedKey={key("a")} background={false} />, {
    router: "/env/a",
  });
  await userEvent.click(
    pane(screen.container, "b").querySelector<HTMLElement>('[aria-label="Remove from grid"]')!,
  );
  expect(gridState().members).toEqual([key("a")]);
  expect(screen.router!.state.location.pathname).toBe("/env/a");
});

function fakeRouter(thread: string) {
  const navigate = vi.fn(async () => undefined);
  return {
    navigate,
    router: {
      navigate,
      state: { matches: [{ params: { environmentId: "env", threadId: thread } }] },
    } as unknown as AnyRouter,
  };
}

it("moves the route before it drops the focused member, so the grid stays up", async () => {
  await setup({ members: ["a", "b", "c"] });
  const { navigate, router } = fakeRouter("b");
  let membersAtNavigate: readonly string[] = [];
  navigate.mockImplementation(async () => {
    membersAtNavigate = gridState().members;
    return undefined;
  });
  removeGridSession(router, key("b"), PRESET);
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      params: { environmentId: "env", threadId: "c" },
      replace: true,
    }),
  );
  await vi.waitFor(() => expect(gridState().members).toEqual([key("a"), key("c")]));
  expect(membersAtNavigate).toContain(key("b"));
  expect(gridState().open).toBe(true);
});

it("closes the grid when the last pane is removed", async () => {
  await setup({ members: ["a"] });
  const { navigate, router } = fakeRouter("a");
  removeGridSession(router, key("a"), PRESET);
  expect(navigate).not.toHaveBeenCalled();
  expect(gridState()).toMatchObject({ members: [], open: false });
});

it("hears scroll keys in the focused pane's timeline only", async () => {
  await setup({ members: ["a"] });
  const makeTimeline = (focused: boolean) => {
    const root = document.createElement("div");
    root.dataset.sessionGridPane = "x";
    if (focused) root.dataset.focused = "";
    const scrollNode = root.appendChild(document.createElement("div"));
    document.body.append(root);
    const timeline = attachTimelineViewport(scrollNode);
    const heard = vi.fn();
    timeline.subscribe(heard);
    return { root, timeline, heard };
  };
  const focused = makeTimeline(true);
  const unfocused = makeTimeline(false);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }));
  expect(focused.heard).toHaveBeenCalledTimes(1);
  expect(unfocused.heard).not.toHaveBeenCalled();
  for (const timeline of [focused, unfocused]) {
    timeline.timeline.dispose();
    timeline.root.remove();
  }
});

it("paints the grid only while the route is a shown pane of a published order", async () => {
  await setup({ members: ["a", "b"] });
  clearSidebarOrder();
  const target = {
    kind: "server",
    threadRef: scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("a")),
  } as const;
  await using screen = await render(<ThreadRouteView target={target} />);
  expect(panes(screen.container)).toEqual([]);

  const publish = (orderKeys: string[]) => act(() => publishOrder(orderKeys));
  await publish([key("a"), key("b")]);
  expect(panes(screen.container)).toEqual([key("a"), key("b")]);

  // The route left the shown set: the grid must not hold on to a session it cannot show.
  await publish([key("b")]);
  expect(panes(screen.container)).toEqual([]);
});

it("picks a size from the hover popover, with local highlight state", async () => {
  await setup({ members: ["a", "b", "c"], open: false });
  await using screen = await render(<SessionGridButton />, { router: "/env/a" });
  const typing = document.body.appendChild(document.createElement("textarea"));
  using _typing = { [Symbol.dispose]: () => typing.remove() };
  typing.focus();
  const toggle = screen.getByRole("button", { name: "Toggle session grid" });
  await userEvent.hover(toggle);
  const picker = page.getByRole("group", { name: "Grid size" });
  await expect.element(picker).toBeInTheDocument();
  // Hovering past the button must not pull focus out of a composer.
  expect(document.activeElement).toBe(typing);
  const cells = () => picker.element().querySelectorAll<HTMLElement>("[data-grid-size-cell]");
  expect(cells()).toHaveLength(25);

  await userEvent.hover(page.getByRole("button", { name: "3 × 2" }));
  await vi.waitFor(() =>
    expect(picker.element().querySelectorAll("[data-grid-size-cell][data-active]")).toHaveLength(6),
  );
  await expect.element(page.getByText("3 × 2", { exact: true })).toBeInTheDocument();
  // Moving over cells stays inside the picker and writes nothing until a click.
  expect(gridState()).toMatchObject({ rows: 2, cols: 2, open: false });

  await userEvent.click(page.getByRole("button", { name: "3 × 2" }));
  expect(gridState()).toMatchObject({ rows: 2, cols: 3, open: true });
});

it("drives the picker cells with arrow keys and Enter", async () => {
  await setup({ members: ["a", "b"], open: false });
  await using screen = await render(<SessionGridButton />, { router: "/env/a" });
  await userEvent.hover(screen.getByRole("button", { name: "Toggle session grid" }));
  const picker = page.getByRole("group", { name: "Grid size" });
  await expect.element(picker).toBeInTheDocument();
  await act(() => (picker.element() as HTMLElement).focus());
  await userEvent.keyboard("{ArrowRight}{ArrowDown}{ArrowDown}{Enter}");
  expect(gridState()).toMatchObject({ rows: 4, cols: 3, open: true });
});

it("toggles the grid from the button and shows the active state", async () => {
  await setup({ members: ["a", "b"], open: false });
  await using screen = await render(<SessionGridButton />, { router: "/env/a" });
  const toggle = screen.getByRole("button", { name: "Toggle session grid" });
  await userEvent.click(toggle);
  expect(gridState().open).toBe(true);
});

const header = (container: HTMLElement, thread: string) =>
  pane(container, thread).querySelector<HTMLElement>("[data-session-grid-pane-header]")!;

function pointerEvent(type: string, x: number, y: number) {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
  });
}

async function dragPane(container: HTMLElement, from: string, to: string) {
  const start = header(container, from).getBoundingClientRect();
  const end = pane(container, to).getBoundingClientRect();
  const x = end.left + end.width / 2;
  const y = end.top + end.height / 2;
  await act(() =>
    header(container, from).dispatchEvent(
      pointerEvent("pointerdown", start.left + 40, start.top + 8),
    ),
  );
  await act(() =>
    document.dispatchEvent(pointerEvent("pointermove", start.left + 60, start.top + 8)),
  );
  await act(() => document.dispatchEvent(pointerEvent("pointermove", x, y)));
  await act(() => document.dispatchEvent(pointerEvent("pointermove", x + 1, y)));
  await act(() => document.dispatchEvent(pointerEvent("pointerup", x + 1, y)));
}

async function dragSetup(canDrag: string[]) {
  await setup({ members: ["a", "b", "c", "d"] });
  const movePane = vi.fn<(activeKey: string, overKey: string) => void>();
  const orderKeys = [key("a"), key("b"), key("c"), key("d")];
  const locations = new Map<string, PaneLocation>([
    [key("a"), { section: "active", folderKey: "f1" }],
    [key("b"), { section: "active", folderKey: "f2" }],
    [key("c"), { section: "active", folderKey: "f1" }],
    [key("d"), { section: "pinned", folderKey: null }],
  ]);
  publishOrder(orderKeys, { locations, canDrag: new Set(canDrag.map(key)), movePane });
  return { movePane, orderKeys, locations };
}

it("moves a pane only through the sidebar order, and keeps its node and typed text", async () => {
  const { movePane, locations } = await dragSetup(["a", "c"]);
  await using screen = await render(<SessionGridView focusedKey={key("c")} background={false} />, {
    container: sizedContainer(900),
  });
  const composerC = screen.container.querySelector<HTMLTextAreaElement>(
    '[aria-label="composer c"]',
  )!;
  await userEvent.type(composerC, "typed");
  const nodeC = pane(screen.container, "c");
  const before = nodeC.getBoundingClientRect();
  const rendersBeforeDrag = new Map(mocks.renders);

  await dragPane(screen.container, "c", "a");
  expect(movePane).toHaveBeenCalledExactlyOnceWith(key("c"), key("a"));
  expect(mocks.renders).toEqual(rendersBeforeDrag);
  // The drop alone moves nothing: only a changed order does.
  expect(pane(screen.container, "c").getBoundingClientRect().top).toBe(before.top);

  await act(() =>
    publishOrder([key("c"), key("a"), key("b"), key("d")], {
      locations,
      canDrag: new Set([key("a"), key("c")]),
      movePane,
    }),
  );
  expect(pane(screen.container, "c")).toBe(nodeC);
  expect(composerC.value).toBe("typed");
  expect(document.activeElement).toBe(composerC);
  expect(panes(screen.container)).toEqual([key("a"), key("b"), key("c"), key("d")]);
  expect(nodeC.getBoundingClientRect().top).toBeLessThan(before.top);
});

it("does not call movePane for a drop across folders or sections, or onto itself", async () => {
  const { movePane } = await dragSetup(["a", "b", "c"]);
  await using screen = await render(<SessionGridView focusedKey={key("c")} background={false} />, {
    container: sizedContainer(900),
  });
  await dragPane(screen.container, "c", "b");
  await dragPane(screen.container, "c", "d");
  await dragPane(screen.container, "c", "c");
  expect(movePane).not.toHaveBeenCalled();
});

it("has no drag handle where the session cannot move", async () => {
  const { movePane } = await dragSetup(["a"]);
  await using screen = await render(<SessionGridView focusedKey={key("c")} background={false} />, {
    container: sizedContainer(900),
  });
  expect(screen.container.querySelector("[data-session-grid-pane-handle]")).toBe(
    header(screen.container, "a"),
  );
  await dragPane(screen.container, "c", "a");
  expect(movePane).not.toHaveBeenCalled();
});

it("does not start a drag from the remove button", async () => {
  const { movePane } = await dragSetup(["a", "c"]);
  await using screen = await render(<SessionGridView focusedKey={key("c")} background={false} />, {
    container: sizedContainer(900),
  });
  const remove = pane(screen.container, "c").querySelector<HTMLElement>("[data-grid-pane-remove]")!;
  const box = remove.getBoundingClientRect();
  const target = pane(screen.container, "a").getBoundingClientRect();
  await act(() => remove.dispatchEvent(pointerEvent("pointerdown", box.left + 2, box.top + 2)));
  await act(() =>
    document.dispatchEvent(pointerEvent("pointermove", target.left + 50, target.top + 50)),
  );
  await act(() =>
    document.dispatchEvent(pointerEvent("pointerup", target.left + 50, target.top + 50)),
  );
  expect(movePane).not.toHaveBeenCalled();
});
