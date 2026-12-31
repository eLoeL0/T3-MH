import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AgentChange } from "@t3tools/contracts/agentChanges";
import type { CoordinatorCheck } from "@t3tools/contracts/coordinatorNotes";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../../test-fixtures";
import {
  applyChangesEdit,
  type Cell,
  cellsOf,
  checkOn,
  groupChanges,
  noteOf,
  pushAllOf,
  rememberOrder,
  sortedBy,
  whyOff,
} from "./changesModel";

const SHOP = ProjectId.make("shop");
const APP = ProjectId.make("app");
const AT = "2026-12-31T10:00:00.000Z";
const NOW = Date.parse(AT);
const WITH_DEV = { dev: "dev", production: "main", locked: true };
const NO_DEV = { dev: null, production: "main", locked: true };

const change = (id: string, over: Partial<AgentChange> = {}): AgentChange => ({
  id,
  threadId: ThreadId.make(`thread-${id}`),
  projectId: SHOP,
  title: id,
  why: "",
  touches: [],
  tested: [],
  pictures: [],
  link: null,
  branch: null,
  at: AT,
  stage: "ready",
  saidLive: false,
  asked: null,
  ordered: null,
  ...over,
});
const toDev = { target: "dev", at: AT } as const;
const toProduction = { target: "production", at: AT } as const;
const ids = (list: ReadonlyArray<AgentChange> | null) => list?.map((entry) => entry.id) ?? null;
const words = (cell: Cell) =>
  cell.kind === "push"
    ? `push ${cell.target}`
    : cell.kind === "there" || cell.kind === "text"
      ? cell.words
      : cell.kind;

describe("what stands in the two columns", () => {
  const other = change("other", { stage: "dev" });
  it.each([
    ["ready", {}, WITH_DEV, "push dev", "none"],
    ["on dev", { stage: "dev" }, WITH_DEV, "On dev", "push production"],
    ["live", { stage: "live" }, WITH_DEV, "On dev", "Live"],
    ["live without a push", { stage: "live", saidLive: true }, WITH_DEV, "none", "Live"],
    ["ready, no dev", {}, NO_DEV, "No dev", "push production"],
    ["ready, no production", {}, { ...WITH_DEV, production: null }, "push dev", "No production"],
    ["ordered to dev", { ordered: toDev }, WITH_DEV, "way", "none"],
    ["ordered to production", { stage: "dev", ordered: toProduction }, WITH_DEV, "On dev", "way"],
    [
      "the session asks for production at once",
      { asked: toProduction },
      WITH_DEV,
      "push dev",
      "push production",
    ],
  ] as const)("%s", (_name, over, place, dev, production) => {
    const one = change("a", over);
    const cells = cellsOf(one, { place, changes: [one], isStill: () => false, now: NOW });
    expect([words(cells.dev), words(cells.production)]).toEqual([dev, production]);
  });

  it("sends everything on dev to production together", () => {
    const one = change("a", { stage: "dev" });
    const look = { place: WITH_DEV, changes: [one, other], isStill: () => false, now: NOW };
    expect(words(cellsOf(one, look).production)).toBe("Goes with the others");
    expect(ids(pushAllOf(look).production)).toEqual(["a", "other"]);
    expect(pushAllOf(look).dev).toBeNull();
  });

  it("leaves what is on its way out of Push all", () => {
    const changes = [change("a", { ordered: toDev }), change("b"), change("c")];
    const look = { place: WITH_DEV, changes, isStill: () => false, now: NOW };
    expect(ids(pushAllOf(look).dev)).toEqual(["b", "c"]);
    expect(pushAllOf({ ...look, changes: changes.slice(0, 2) }).dev).toBeNull();
    expect(ids(pushAllOf({ ...look, place: NO_DEV }).production)).toEqual(["b", "c"]);
  });
});

describe("an order that does not arrive", () => {
  it.each([
    ["the session stands still, 60 s", true, 60_000, "way", null],
    ["the session stands still, more than 60 s", true, 60_001, "push dev", "stopped"],
    ["the session works for an hour", false, 3_600_000, "way", null],
  ] as const)("%s", (_name, isStill, after, dev, note) => {
    const one = change("a", { ordered: toDev });
    const look = {
      place: WITH_DEV,
      changes: [one],
      isStill: () => isStill,
      now: NOW + after,
    };
    expect(words(cellsOf(one, look).dev)).toBe(dev);
    expect(noteOf(one, look)?.kind ?? null).toBe(note);
  });

  it("says what the session wants while nobody has answered", () => {
    const look = { place: WITH_DEV, changes: [], isStill: () => true, now: NOW };
    expect(noteOf(change("a", { asked: toDev }), look)?.kind).toBe("asked");
    expect(noteOf(change("a"), look)).toBeNull();
  });
});

describe("what a checker says about a change", () => {
  const LATER = "2026-12-31T10:05:00.000Z";
  const FROM = "2026-12-31T00:00:00.000Z";
  const check = (
    state: CoordinatorCheck["state"],
    at = LATER,
    id = "a",
    after = FROM,
  ): CoordinatorCheck => ({
    threadId: ThreadId.make(`thread-${id}`),
    runId: "run",
    since: "message",
    after,
    goodFrom: null,
    round: 1,
    state,
    checkerId: null,
    at,
    summary: "",
    proof: [],
    pictures: [],
    faults: [],
    earlier: [],
  });
  it.each([
    ["good", check("good"), "checked"],
    ["at the same time", check("good", AT), "checked"],
    ["older than the change", check("good", "2026-12-31T09:59:59.000Z"), null],
    ["of another session", check("good", LATER, "b"), null],
    ["in the line", check("waiting"), "checking"],
    ["at work", check("checking"), "checking"],
    ["faults", check("faults"), "faults"],
    ["faults after the last round", check("stuck"), "faults"],
    ["faults that the user took", check("accepted"), "faults"],
    ["could not see it", check("unsure"), null],
    ["no check left today", check("held"), null],
  ])("%s", (_name, one, kind) => {
    expect(checkOn(change("a"), [one])?.kind ?? null).toBe(kind);
  });

  it("does not show the result of newer work, and says nothing about work that no check called good", () => {
    const newer = { ...check("good", LATER, "a", AT), goodFrom: FROM };
    expect(checkOn(change("a"), [newer])).toEqual({ kind: "checked", check: null });
    expect(checkOn(change("a", { at: FROM }), [newer])).toBeNull();
    expect(checkOn(change("a"), [{ ...newer, goodFrom: null }])).toBeNull();
  });
});

describe("the order of the rows", () => {
  const first = [change("live", { stage: "live" }), change("dev", { stage: "dev" }), change("new")];

  it("starts with what waits, and then stays while the user looks", () => {
    const order = rememberOrder(null, first);
    expect(ids(sortedBy(order, first))).toEqual(["new", "dev", "live"]);

    // Pushed, and described again: the list of the server has another order now.
    const later = [change("new", { stage: "live" }), first[1]!, first[0]!];
    expect(rememberOrder(order, later)).toBe(order);
    expect(ids(sortedBy(order, later))).toEqual(["new", "dev", "live"]);

    const more = [change("newer"), ...later];
    expect(ids(sortedBy(rememberOrder(order, more), more))).toEqual([
      "newer",
      "new",
      "dev",
      "live",
    ]);
  });

  it("puts each project in the order of the sidebar, and one that is not there last", () => {
    const list = [
      change("x", { projectId: ProjectId.make("gone") }),
      change("y"),
      change("z", { projectId: APP }),
    ];
    expect(
      groupChanges(list, [APP, SHOP]).map((group) => [group.projectId, ids(group.changes)]),
    ).toEqual([
      ["app", ["z"]],
      ["shop", ["y"]],
      ["gone", ["x"]],
    ]);
  });
});

describe("why a session takes no message", () => {
  const row = (over: Partial<InboxRow>): InboxRow => ({
    key: "k",
    thread: makeThreadFixture(),
    tab: "needs-you",
    reason: "completed",
    activity: null,
    urgent: false,
    score: 0,
    unread: false,
    filed: false,
    queuePosition: null,
    summary: "",
    ...over,
  });
  it.each([
    ["it is gone", null, true, "Its session is closed."],
    [
      "it waits for a permission",
      row({ reason: "approval" }),
      true,
      "Answer the request of its session first.",
    ],
    ["it asks", row({ reason: "input" }), true, "Answer the request of its session first."],
    [
      "it waits in the line",
      row({ activity: "queued", reason: null }),
      true,
      "Its session has not started yet.",
    ],
    ["this device may only read", row({}), false, "This device can only look."],
    ["it is done", row({}), true, null],
    ["it works", row({ activity: "working", reason: null }), true, null],
  ])("%s", (_name, entry, mayEdit, reason) => {
    expect(whyOff(entry, mayEdit)).toBe(reason);
  });
});

it("shows an edit before the server has it", () => {
  const list = {
    lockWorks: true,
    changes: [change("a", { asked: toDev }), change("b")],
    projects: { [SHOP]: WITH_DEV },
  };
  const ordered = applyChangesEdit(list, { type: "order", ids: ["a"], target: "dev" }, AT);
  expect(ordered.changes[0]).toMatchObject({ asked: null, ordered: toDev });
  expect(ordered.changes[1]).toBe(list.changes[1]);
  const back = applyChangesEdit(ordered, { type: "order", ids: ["a"], target: null }, AT);
  expect(back.changes[0]!.ordered).toBeNull();
  expect(ids(applyChangesEdit(list, { type: "remove", id: "a" }, AT).changes)).toEqual(["b"]);
  const open = applyChangesEdit(list, { type: "lock", projectId: SHOP, locked: false }, AT);
  expect(open.projects[SHOP]?.locked).toBe(false);
});
