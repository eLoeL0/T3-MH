import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { fullSidebarThreadOrder } from "./components/Sidebar.logic";
import {
  newlyShelvedGridMembers,
  computeGridLayout,
  gridMarkerStatuses,
  gridMemberTarget,
  gridPresetChips,
  gridTogglePreset,
  isGridActive,
  isPaneMoveAllowed,
  isSidebarFrozenForGrid,
  orderGridThreads,
  presetGridThreads,
  resolveGridRemoval,
  resolveGridToggle,
  shownGridThreads,
  type GridPreset,
  type GridSidebarOrder,
} from "./sessionGrid.logic";
import { toggleProjectPreset, toggleSessionGrid } from "./sessionGridActions";
import {
  mergeStoredSessionGrid,
  migrateStoredSessionGrid,
  useSessionGridStore,
} from "./sessionGridStore";
import { clearSidebarOrder, publishSidebarOrder, useSidebarOrderStore } from "./sidebarOrderStore";

const custom = (id: string, members: string[], rows = 2, cols = 2): GridPreset => ({
  id,
  name: null,
  rows,
  cols,
  source: { kind: "custom", members },
});
const project = (id: string, projectKey: string, rows = 2, cols = 2): GridPreset => ({
  id,
  name: null,
  rows,
  cols,
  source: { kind: "project", projectKey },
});
const flatOrder = (orderKeys: string[], projectKeys: Record<string, string> = {}) => ({
  orderKeys,
  existingKeys: new Set(orderKeys),
  locations: new Map(
    orderKeys.map((key) => [key, { section: "active" as const, folderKey: null }] as const),
  ),
  projectKeys: new Map(Object.entries(projectKeys)),
});

describe("computeGridLayout", () => {
  it.each([
    [2, 5, 5, { shown: 2, overflow: 0, rows: 1, spans: [1, 1] }],
    [3, 2, 2, { shown: 3, overflow: 0, rows: 2, spans: [1, 1, 2] }],
    [7, 2, 2, { shown: 4, overflow: 3, rows: 2, spans: [1, 1, 1, 1] }],
    [3, 3, 1, { shown: 3, overflow: 0, rows: 3, spans: [1, 1, 1] }],
    [7, 5, 5, { shown: 7, overflow: 0, rows: 2, spans: [2, 2, 2, 2, 2, 5, 5] }],
    [0, 2, 2, { shown: 0, overflow: 0, rows: 0, spans: [] }],
  ])("lays out %i sessions in %i rows x %i cols", (count, rows, cols, want) => {
    const layout = computeGridLayout(count, rows, cols);
    expect(layout).toMatchObject({
      shown: want.shown,
      overflow: want.overflow,
      rows: want.rows,
    });
    const smallest = Math.min(...(layout.spans.length > 0 ? layout.spans : [1]));
    const reduced = want.spans.length > 0 ? Math.min(...want.spans) : 1;
    expect(layout.spans.map((span) => span / smallest)).toEqual(
      want.spans.map((span) => span / reduced),
    );

    const columns = Math.min(cols, want.shown);
    for (let start = 0; start < layout.spans.length; start += columns) {
      const row = layout.spans.slice(start, start + columns);
      expect(row.reduce((sum, span) => sum + span, 0)).toBe(layout.tracks);
    }
  });
});

describe("orderGridThreads", () => {
  it("orders members by the sidebar, keeps unknown members last, hides missing ones", () => {
    const existing = new Set(["a", "b", "filtered"]);
    expect(
      orderGridThreads(["b", "x", "a"], ["a", "filtered", "gone", "b"], existing),
    ).toStrictEqual(["b", "a", "filtered"]);
  });

  it("hides a member that the sidebar still lists but no longer exists", () => {
    expect(orderGridThreads(["a", "b"], ["a", "b"], new Set(["b"]))).toStrictEqual(["b"]);
  });
});

describe("shownGridThreads", () => {
  it("keeps sessions beyond the picked size out of the shown list", () => {
    expect(
      shownGridThreads(custom("g", ["a", "b", "c"], 1, 2), flatOrder(["c", "b", "a"])),
    ).toStrictEqual(["c", "b"]);
  });

  it.each([
    [2, 2, ["a", "b", "c", "d"]],
    [3, 1, ["a", "b", "c"]],
    [2, 1, ["a", "b"]],
  ])("shows the first sessions of a project preset at %i rows x %i cols", (rows, cols, want) => {
    const keys = ["a", "b", "c", "d", "e"];
    const order = flatOrder(keys, Object.fromEntries(keys.map((key) => [key, "p1"])));
    expect(shownGridThreads(project("g", "p1", rows, cols), order)).toStrictEqual(want);
  });
});

describe("presetGridThreads", () => {
  const env = EnvironmentId.make("env");
  const thread = (id: string, projectId: string) => ({
    id: ThreadId.make(id),
    environmentId: env,
    projectId: ProjectId.make(projectId),
  });
  const key = (id: string) => scopedThreadKey(scopeThreadRef(env, ThreadId.make(id)));
  const folderGroups = ["p1", "p2"].map((projectKey) => ({
    projectKey,
    memberProjectRefs: [{ environmentId: env, projectId: ProjectId.make(projectKey) }],
  }));
  const lists = {
    pinned: [thread("pin", "p1")],
    active: [thread("b1", "p2"), thread("a2", "p1"), thread("a1", "p1")],
    working: [thread("work", "p1")],
    snoozed: [thread("snooze", "p1")],
    settled: [thread("settled", "p1")],
  };
  const all = [
    ...lists.pinned,
    ...lists.active,
    ...lists.working,
    ...lists.snoozed,
    ...lists.settled,
  ];

  it("derives a project preset from the sidebar order, open or collapsed folder alike", () => {
    // Folder collapse is not an input: the grid order comes from the raw section lists.
    const { orderKeys, locations } = fullSidebarThreadOrder({ ...lists, folderGroups });
    const order: GridSidebarOrder = {
      orderKeys,
      existingKeys: new Set(orderKeys),
      locations,
      projectKeys: new Map(all.map((t) => [key(t.id), String(t.projectId)])),
    };
    expect(presetGridThreads(project("g", "p1"), order)).toStrictEqual(
      ["pin", "a2", "a1", "work"].map(key),
    );
    expect(presetGridThreads(project("g", "p2"), order)).toStrictEqual([key("b1")]);
    expect(presetGridThreads(project("g", "gone"), order)).toStrictEqual([]);
  });
});

describe("gridMarkerStatuses", () => {
  it("marks shown if any preset shows a session, and custom if any custom preset holds it", () => {
    const order = flatOrder(["a", "b", "c", "d"], { a: "p1", b: "p1", c: "p1", d: "p2" });
    const statuses = gridMarkerStatuses(
      [project("one", "p1", 1, 1), custom("two", ["c", "b"], 1, 1)],
      order,
    );
    expect(Object.fromEntries(statuses)).toStrictEqual({
      a: "project-shown",
      b: "custom-shown",
      c: "custom-overflow",
    });
  });
});

describe("gridPresetChips", () => {
  it("names a preset after its projects in member order, unless the user named it", () => {
    const chips = gridPresetChips({
      presets: [
        custom("mixed", ["b2", "a1", "b1", "unknown"]),
        project("folder", "p1"),
        { ...custom("named", ["a1"]), name: "Review" },
        custom("empty", []),
      ],
      activePresetId: "folder",
      projectKeys: new Map([
        ["a1", "p1"],
        ["b1", "p2"],
        ["b2", "p2"],
      ]),
      projectNames: new Map([
        ["p1", "Alpha"],
        ["p2", "Beta"],
      ]),
    });
    expect(chips).toStrictEqual([
      {
        id: "mixed",
        name: "Beta + Alpha",
        hasCustomName: false,
        projectKeys: ["p2", "p1"],
        isActive: false,
        kind: "custom",
      },
      {
        id: "folder",
        name: "Alpha",
        hasCustomName: false,
        projectKeys: ["p1"],
        isActive: true,
        kind: "project",
      },
      {
        id: "named",
        name: "Review",
        hasCustomName: true,
        projectKeys: ["p1"],
        isActive: false,
        kind: "custom",
      },
      {
        id: "empty",
        name: "Grid",
        hasCustomName: false,
        projectKeys: [],
        isActive: false,
        kind: "custom",
      },
    ]);
  });
});

describe("gridTogglePreset", () => {
  it("picks the active preset, else the first, else none", () => {
    const presets = [custom("a", []), custom("b", [])];
    expect(gridTogglePreset({ presets, activePresetId: "b" })?.id).toBe("b");
    expect(gridTogglePreset({ presets, activePresetId: null })?.id).toBe("a");
    expect(gridTogglePreset({ presets: [], activePresetId: null })).toBeNull();
  });
});

describe("gridMemberTarget", () => {
  it.each([
    ["the active custom preset", "c2", "c1", "c2"],
    ["the last used custom preset when a project preset is active", "p", "c1", "c1"],
    ["the newest custom preset when none was used", "p", null, "c2"],
  ])("targets %s", (_name, activePresetId, lastCustomPresetId, want) => {
    const presets = [custom("c1", []), project("p", "p1"), custom("c2", [])];
    expect(gridMemberTarget({ presets, activePresetId, lastCustomPresetId })?.id).toBe(want);
  });

  it("finds nothing without a custom preset", () => {
    expect(
      gridMemberTarget({
        presets: [project("p", "p1")],
        activePresetId: "p",
        lastCustomPresetId: null,
      }),
    ).toBeNull();
  });
});

describe("isPaneMoveAllowed", () => {
  it("allows pane moves only inside one section and folder", () => {
    const at = (section: "active" | "pinned", folderKey: string | null) => ({
      section,
      folderKey,
    });
    expect(isPaneMoveAllowed(at("active", "p1"), at("active", "p1"))).toBe(true);
    expect(isPaneMoveAllowed(at("active", "p1"), at("active", "p2"))).toBe(false);
    expect(isPaneMoveAllowed(at("pinned", null), at("active", null))).toBe(false);
  });
});

describe("isGridActive", () => {
  it.each([
    [true, ["a"], "a", true],
    [true, ["a"], "x", false],
    [true, ["a"], null, false],
    [false, ["a"], "a", false],
    [true, [], "a", false],
  ])("open %s, shown %j, route %s is %s", (open, shownKeys, routeKey, want) => {
    expect(isGridActive({ open, shownKeys, routeKey })).toBe(want);
  });
});

describe("isSidebarFrozenForGrid", () => {
  it.each([
    ["open custom with members", true, custom("g", ["a"]), true],
    ["open empty custom", true, custom("g", []), false],
    ["open project", true, project("g", "p1"), true],
    ["open without a preset", true, null, false],
    ["closed", false, custom("g", ["a"]), false],
  ])("%s", (_name, open, preset, want) => {
    expect(isSidebarFrozenForGrid({ open, preset })).toBe(want);
  });
});

describe("resolveGridToggle", () => {
  it.each([
    [
      { open: true, shown: ["a"], routeKey: "a" },
      { open: false, navigateTo: null },
    ],
    [
      { open: false, shown: ["a", "b"], routeKey: "b" },
      { open: true, navigateTo: null },
    ],
    [
      { open: false, shown: ["a", "b"], routeKey: null },
      { open: true, navigateTo: "a" },
    ],
    [
      { open: false, shown: ["a"], routeKey: "x" },
      { open: true, navigateTo: "a" },
    ],
    [
      { open: true, shown: ["a"], routeKey: "x" },
      { open: true, navigateTo: "a" },
    ],
    [
      { open: false, shown: [], routeKey: "x" },
      { open: false, navigateTo: null, hint: true },
    ],
    [
      { open: true, shown: [], routeKey: "x" },
      { open: false, navigateTo: null, hint: true },
    ],
  ])("%j gives %j", (input, want) => {
    expect(resolveGridToggle(input)).toEqual(want);
  });
});

describe("resolveGridRemoval", () => {
  const base = { active: true, shown: ["a", "b", "c"], routeKey: "b" };
  it.each([
    [
      "a pane that is not the route",
      { ...base, threadKey: "a" },
      { navigateTo: null, close: false },
    ],
    ["the route, next pane first", { ...base, threadKey: "b" }, { navigateTo: "c", close: false }],
    [
      "the route in the last place, previous pane",
      { ...base, routeKey: "c", threadKey: "c" },
      { navigateTo: "b", close: false },
    ],
    [
      "the only pane",
      { active: true, shown: ["a"], routeKey: "a", threadKey: "a" },
      { navigateTo: null, close: true },
    ],
    [
      "any session while the grid is not on screen",
      { active: false, shown: ["a"], routeKey: "a", threadKey: "a" },
      { navigateTo: null, close: false },
    ],
  ])("removing %s", (_name, input, expected) => {
    expect(resolveGridRemoval(input)).toEqual(expected);
  });
});

describe("newlyShelvedGridMembers", () => {
  it("drops only members that were active before and are settled or snoozed now", () => {
    expect(
      newlyShelvedGridMembers({
        members: ["a", "b", "c", "d"],
        previousActive: new Set(["a", "b", "e"]),
        shelved: new Set(["a", "c", "e"]),
      }),
    ).toEqual(["a"]);
  });
});

describe("publishSidebarOrder", () => {
  const publication = () => ({
    orderKeys: ["a", "b"],
    existingKeys: new Set(["a", "b"]),
    locations: new Map([["a", { section: "active" as const, folderKey: null }]]),
    projectKeys: new Map([["a", "p1"]]),
    projectNames: new Map([["p1", "Alpha"]]),
    canDrag: new Set(["a"]),
    movePane: () => {},
  });

  it("keeps store identity when an equal order is published, and clears on unmount", () => {
    clearSidebarOrder();
    expect(useSidebarOrderStore.getState().published).toBe(false);

    publishSidebarOrder(publication());
    const first = useSidebarOrderStore.getState();
    expect(first.published).toBe(true);

    publishSidebarOrder(publication());
    expect(useSidebarOrderStore.getState()).toBe(first);

    publishSidebarOrder({ ...publication(), orderKeys: ["b", "a"] });
    expect(useSidebarOrderStore.getState().orderKeys).toStrictEqual(["b", "a"]);

    publishSidebarOrder({ ...publication(), orderKeys: ["b", "a"], canDrag: new Set() });
    expect(useSidebarOrderStore.getState().canDrag.size).toBe(0);

    publishSidebarOrder({
      ...publication(),
      orderKeys: ["b", "a"],
      canDrag: new Set(),
      projectNames: new Map([["p1", "Renamed"]]),
    });
    expect(useSidebarOrderStore.getState().projectNames.get("p1")).toBe("Renamed");

    clearSidebarOrder();
    expect(useSidebarOrderStore.getState()).toMatchObject({ published: false, orderKeys: [] });
  });
});

describe("stored session grid", () => {
  it("turns a version 1 grid with members into one active custom preset", () => {
    const migrated = mergeStoredSessionGrid(
      migrateStoredSessionGrid({ members: ["a", 7, "b"], rows: 3, cols: 9 }, 1),
    );
    expect(migrated.presets).toHaveLength(1);
    const [preset] = migrated.presets;
    expect(preset).toMatchObject({
      name: null,
      rows: 3,
      cols: 5,
      source: { kind: "custom", members: ["a", "b"] },
    });
    expect(migrated.activePresetId).toBe(preset!.id);
  });

  it("drops a version 1 grid without members", () => {
    expect(
      mergeStoredSessionGrid(migrateStoredSessionGrid({ members: [], rows: 2, cols: 2 }, 1)),
    ).toStrictEqual({ presets: [], activePresetId: null, lastCustomPresetId: null });
  });

  it("drops invalid presets and ids that name no preset", () => {
    expect(
      mergeStoredSessionGrid({
        presets: [
          {
            id: "ok",
            name: " ",
            rows: 0,
            cols: "x",
            source: { kind: "project", projectKey: "p1" },
          },
          { id: "bad", name: null, rows: 2, cols: 2, source: { kind: "project" } },
          { name: null, rows: 2, cols: 2, source: { kind: "custom", members: [] } },
        ],
        activePresetId: "bad",
        lastCustomPresetId: "ok",
      }),
    ).toStrictEqual({
      presets: [
        { id: "ok", name: null, rows: 1, cols: 2, source: { kind: "project", projectKey: "p1" } },
      ],
      activePresetId: null,
      lastCustomPresetId: "ok",
    });
  });
});

describe("session grid store", () => {
  const setGrid = (presets: GridPreset[], activePresetId: string | null, open = false) =>
    useSessionGridStore.setState({ presets, activePresetId, lastCustomPresetId: null, open });
  const members = (id: string) => {
    const preset = useSessionGridStore.getState().presets.find((candidate) => candidate.id === id);
    return preset?.source.kind === "custom" ? preset.source.members : null;
  };

  it("adds to the active custom preset, else the last used custom one, else a new one", () => {
    setGrid([custom("c1", ["x"]), custom("c2", []), project("p", "p1")], "c2");
    useSessionGridStore.getState().toggleMember("a");
    expect(members("c2")).toStrictEqual(["a"]);

    useSessionGridStore.getState().setActivePreset("c1");
    useSessionGridStore.getState().setActivePreset("p");
    useSessionGridStore.getState().toggleMember("b");
    expect(members("c1")).toStrictEqual(["x", "b"]);
    useSessionGridStore.getState().toggleMember("x");
    expect(members("c1")).toStrictEqual(["b"]);

    setGrid([project("p", "p1")], "p");
    useSessionGridStore.getState().toggleMember("c");
    const { presets, activePresetId } = useSessionGridStore.getState();
    expect(presets).toHaveLength(2);
    expect(presets[1]).toMatchObject({
      rows: 2,
      cols: 2,
      source: { kind: "custom", members: ["c"] },
    });
    expect(activePresetId).toBe("p");
  });
});

describe("session grid actions", () => {
  const env = EnvironmentId.make("env");
  const key = (id: string) => scopedThreadKey(scopeThreadRef(env, ThreadId.make(id)));
  const fakeRouter = (thread: string) => {
    const navigate = vi.fn(async () => undefined);
    const router = {
      navigate,
      state: { matches: [{ params: { environmentId: "env", threadId: thread } }] },
    } as unknown as AnyRouter;
    return { navigate, router };
  };
  const setup = (presets: GridPreset[], activePresetId: string | null, open: boolean) => {
    useSessionGridStore.setState({ presets, activePresetId, lastCustomPresetId: null, open });
    clearSidebarOrder();
    const orderKeys = ["a", "b", "c"].map(key);
    publishSidebarOrder({
      ...flatOrder(orderKeys, { [key("a")]: "p1", [key("b")]: "p1" }),
      projectNames: new Map(),
      canDrag: new Set(),
      movePane: () => {},
    });
  };

  it("opens Cmd+G on the active preset, not the first one", () => {
    setup([custom("first", [key("a")]), custom("second", [key("c")])], "second", false);
    const { navigate, router } = fakeRouter("b");
    toggleSessionGrid(router);
    expect(useSessionGridStore.getState()).toMatchObject({ open: true, activePresetId: "second" });
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { environmentId: "env", threadId: "c" } }),
    );
  });

  it("opens Cmd+G on the first preset when none is active", () => {
    setup([custom("first", [key("a")]), custom("second", [key("c")])], null, false);
    toggleSessionGrid(fakeRouter("a").router);
    expect(useSessionGridStore.getState()).toMatchObject({ open: true, activePresetId: "first" });
  });

  it("turns a project preset on with its first session, and off closes its open grid", () => {
    setup([], null, false);
    const { navigate, router } = fakeRouter("c");
    toggleProjectPreset(router, "p1");
    const { presets, activePresetId, open } = useSessionGridStore.getState();
    expect(presets).toMatchObject([
      { rows: 2, cols: 2, source: { kind: "project", projectKey: "p1" } },
    ]);
    expect(activePresetId).toBe(presets[0]!.id);
    expect(open).toBe(true);
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { environmentId: "env", threadId: "a" } }),
    );

    toggleProjectPreset(router, "p1");
    expect(useSessionGridStore.getState()).toMatchObject({
      presets: [],
      activePresetId: null,
      open: false,
    });
  });

  it("keeps an empty project preset but does not open it", () => {
    setup([], null, false);
    toggleProjectPreset(fakeRouter("c").router, "p9");
    expect(useSessionGridStore.getState()).toMatchObject({
      presets: [{ source: { kind: "project", projectKey: "p9" } }],
      open: false,
    });
  });
});
