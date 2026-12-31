import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { buildInboxView, type InboxThreadStatus } from "@t3tools/client-runtime/state/inbox";
import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorAsk, CoordinatorCheck } from "@t3tools/contracts/coordinatorNotes";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import { emptyCoordinatorNotes } from "@t3tools/shared/coordinatorNotes";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  buildMapSessions,
  hasQuestion,
  nextQuestion,
  openSessionKeys,
  questionLine,
  type MapSession,
} from "./mapModel";

const env = EnvironmentId.make("env");
const key = (id: string) => `env:${id}`;
const clock = (time: string) => `2026-12-30T${time}:00.000Z`;
const at = (time: string) => DateTime.makeUnsafe(clock(time));

function shell(id: string, source: Partial<OrchestrationV2ThreadShell> = {}) {
  const threadId = ThreadId.make(id);
  return presentThreadShell(env, {
    ...makeThreadFixture({ id: threadId, title: id }).source,
    latestRunId: RunId.make(`run-${id}`),
    latestRunRequestedAt: at("10:00"),
    latestRunStartedAt: at("10:00"),
    latestRunCompletedAt: at("10:30"),
    status: "completed",
    ...source,
  });
}

const running: Partial<OrchestrationV2ThreadShell> = {
  status: "running",
  activityRunStatus: "running",
  activityRunStartedAt: at("10:00"),
  latestRunCompletedAt: null,
};

const sub = (id: string, parent: string, source: Partial<OrchestrationV2ThreadShell> = {}) =>
  shell(id, {
    lineage: {
      rootThreadId: ThreadId.make("main"),
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
    },
    ...source,
  });

const request = (
  kind: "command" | "user_input",
  time: string,
): OrchestrationV2ThreadShell["pendingRuntimeRequest"] => ({
  id: RuntimeRequestId.make(`request-${time}`),
  kind,
  createdAt: at(time),
});

const report = (more: { asksUser?: true } = {}) => ({
  headline: null,
  line: "The address repair is ready",
  at: at("10:29"),
  ...more,
});

const server = (
  port: number,
  owner: { agent?: string; terminal?: string },
): DiscoveredLocalServer => ({
  host: "localhost",
  port,
  url: `http://localhost:${port}`,
  processName: "node",
  pid: port + 1,
  terminal: owner.terminal
    ? { threadId: ThreadId.make(owner.terminal), terminalId: "terminal" }
    : null,
  agent: owner.agent ? { threadId: ThreadId.make(owner.agent) } : null,
});

function build(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options: {
    readonly members?: ReadonlyArray<string>;
    readonly statuses?: Record<string, InboxThreadStatus>;
    readonly held?: ReadonlyArray<string>;
    readonly servers?: ReadonlyArray<DiscoveredLocalServer>;
    readonly unknownProject?: boolean;
    readonly visitedAt?: string;
    readonly asks?: ReadonlyArray<CoordinatorAsk>;
    readonly checks?: ReadonlyArray<CoordinatorCheck>;
  } = {},
): MapSession[] {
  const view = buildInboxView({
    threads,
    statusOf: (thread) => options.statuses?.[thread.id] ?? null,
    projectOrderByEnvironment: new Map(),
    now: Date.parse(clock("12:00")),
  });
  const rows = [...view.needsYou, ...view.inProgress, ...view.later, ...view.done];
  return buildMapSessions({
    map: {
      members: (options.members ?? ["main"]).map((id) => ({
        key: key(id),
        addedAt: clock("09:00"),
      })),
    },
    rows: new Map(rows.map((row) => [row.key, row])),
    threads: new Map(threads.map((thread) => [key(thread.id), thread])),
    projectOf: () => (options.unknownProject ? null : { key: "shop", title: "Shop" }),
    localServers: new Map([[env, options.servers ?? []]]),
    heldKeys: new Set(options.held?.map(key)),
    open:
      options.asks || options.checks
        ? {
            environmentId: env,
            notes: {
              ...emptyCoordinatorNotes,
              asks: options.asks ?? [],
              checks: options.checks ?? [],
            },
          }
        : null,
    now: Date.parse(clock("12:00")),
    lastVisitedAt: () => options.visitedAt,
  });
}

describe("which sessions are on the map", () => {
  it.each<[string, Partial<OrchestrationV2ThreadShell>, InboxThreadStatus, boolean]>([
    ["a finished one", {}, null, true],
    ["one that never ran", { latestRunId: null, status: "idle" }, null, true],
    ["an archived one", { archivedAt: at("11:00") }, "input", false],
    ["a deleted one", { deletedAt: at("11:00") }, "input", false],
    ["a settled one", { settledOverride: "settled" }, null, false],
    [
      "a settled one that never ran",
      { settledOverride: "settled", latestRunId: null },
      null,
      false,
    ],
    // The Inbox shows it again, so the question must stand somewhere.
    ["a settled one that asks again", { settledOverride: "settled" }, "input", true],
  ])("%s", (_, source, status, isShown) => {
    const sessions = build([shell("main", source)], { statuses: { main: status } });
    expect(sessions.map((session) => session.key)).toEqual(isShown ? [key("main")] : []);
  });

  it("leaves out an unknown thread and a sub-agent, and keeps the order of adding", () => {
    const threads = new Map(
      [shell("a"), shell("b"), shell("c"), sub("child", "a")].map((thread) => [
        key(thread.id),
        thread,
      ]),
    );
    const sessions = buildMapSessions({
      map: {
        members: [
          { key: key("c"), addedAt: clock("09:00") },
          { key: key("gone"), addedAt: clock("08:00") },
          { key: key("child"), addedAt: clock("08:00") },
          { key: key("b"), addedAt: clock("09:00") },
          { key: key("a"), addedAt: clock("09:01") },
        ],
      },
      rows: new Map(),
      threads,
      projectOf: () => null,
      localServers: new Map(),
      heldKeys: new Set(),
      open: null,
      now: 0,
      lastVisitedAt: () => undefined,
    });
    expect(sessions.map((session) => session.thread.id)).toEqual(["b", "c", "a"]);
  });

  it("keeps a question whose project is gone, under a name", () => {
    const [session] = build([shell("main")], {
      statuses: { main: "input" },
      unknownProject: true,
    });
    expect(session).toMatchObject({
      mood: "ask",
      projectKey: "env:project-test",
      projectTitle: "Unknown project",
    });
  });
});

describe("snooze and alarm", () => {
  const asleep = { snoozedAt: at("11:00"), snoozedUntil: at("18:00") };
  const awake = { snoozedAt: at("10:45"), snoozedUntil: at("11:30") };
  const nothing = { woke: false };

  it.each<
    [
      string,
      Partial<OrchestrationV2ThreadShell>,
      { readonly statuses?: Record<string, InboxThreadStatus>; readonly visitedAt?: string },
      Partial<MapSession>,
    ]
  >([
    [
      "a snoozed one that asks before its time",
      { ...asleep, ...running, pendingRuntimeRequest: request("command", "11:10") },
      { statuses: { main: "approval" } },
      { ...nothing, mood: "ask", label: "Permission" },
    ],
    ["one whose time has come", awake, {}, { ...nothing, mood: "done", label: "Woke", woke: true }],
    [
      "one whose time has come, and the user has looked",
      awake,
      { visitedAt: clock("11:31") },
      { ...nothing, mood: "done", label: "Done" },
    ],
    [
      "an ignored one",
      { ignoredAt: at("11:00") },
      {},
      { ...nothing, mood: "idle", label: "Ignored" },
    ],
    ["one that was never snoozed", {}, {}, nothing],
  ])("%s", (_, source, options, expected) => {
    expect(build([shell("main", source)], options)[0]).toMatchObject(expected);
  });

  it.each<[string, Partial<OrchestrationV2ThreadShell>, InboxThreadStatus?]>([
    ["is done", {}],
    ["still works", running, "working"],
    ["asked before the user snoozed it", { latestReport: report({ asksUser: true }) }],
  ])("takes a snoozed one that %s off the map until it wakes", (_, source, status) => {
    const options = status ? { statuses: { main: status } } : {};
    expect(build([shell("main", { ...source, ...asleep })], options)).toEqual([]);
    expect(build([shell("main", { ...source, ...awake })], options)).toHaveLength(1);
  });
});

describe("mood, label and time", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      Partial<OrchestrationV2ThreadShell>,
      InboxThreadStatus,
      Pick<MapSession, "mood" | "label" | "since">,
    ]
  > = [
    [
      "permission",
      { ...running, pendingRuntimeRequest: request("command", "10:12") },
      "approval",
      { mood: "ask", label: "Permission", since: clock("10:12") },
    ],
    [
      "question",
      { ...running, pendingRuntimeRequest: request("user_input", "10:13") },
      "input",
      { mood: "ask", label: "Needs you", since: clock("10:13") },
    ],
    ["guest", {}, "guest", { mood: "ask", label: "Needs you", since: null }],
    ["plan", {}, "plan", { mood: "ask", label: "Needs you", since: clock("10:30") }],
    [
      "report that asks",
      { latestReport: report({ asksUser: true }) },
      "completed",
      { mood: "ask", label: "Needs you", since: clock("10:29") },
    ],
    [
      "agent that waits for the user",
      { awaitsUser: true },
      null,
      { mood: "ask", label: "Needs you", since: clock("10:30") },
    ],
    [
      "report without a question",
      { latestReport: report() },
      "completed",
      { mood: "done", label: "Done", since: clock("10:30") },
    ],
    [
      "failed",
      { status: "failed" },
      "failed",
      { mood: "failed", label: "Failed", since: clock("10:30") },
    ],
    ["limited", {}, "limited", { mood: "failed", label: "Limit reached", since: clock("10:30") }],
    ["working", running, "working", { mood: "working", label: "Working", since: clock("10:00") }],
    [
      "connecting",
      running,
      "connecting",
      { mood: "working", label: "Working", since: clock("10:00") },
    ],
    ["waiting", {}, "waiting", { mood: "waiting", label: "Waiting", since: clock("10:00") }],
    [
      "queued",
      {
        inbox: {
          priority: null,
          filedAt: clock("09:00"),
          held: true,
          holdError: null,
          startNow: false,
        },
      },
      null,
      { mood: "idle", label: "Queued", since: null },
    ],
    [
      "never ran",
      { latestRunId: null, status: "idle" },
      null,
      { mood: "idle", label: "Not started", since: null },
    ],
  ];

  it.each(cases)("%s", (_, source, status, expected) => {
    const [session] = build([shell("main", source)], { statuses: { main: status } });
    expect(session).toMatchObject({ ...expected, permission: status === "approval" });
  });

  it("shows an answer that goes out as no question any more", () => {
    const [session] = build([shell("main")], { statuses: { main: "approval" }, held: ["main"] });
    expect(session).toMatchObject({
      mood: "idle",
      label: "Answer goes out",
      permission: false,
      since: null,
    });
  });

  it("takes the time of a request that a sub-agent sent", () => {
    const [session] = build(
      [
        shell("main", running),
        sub("child", "main", {
          ...running,
          pendingRuntimeRequest: request("command", "10:21"),
        }),
      ],
      { statuses: { main: "approval" } },
    );
    expect(session!.since).toBe(clock("10:21"));
  });

  it("passes the task progress on", () => {
    const taskProgress = { done: 2, running: 1, total: 5 };
    expect(build([shell("main", { taskProgress })])[0]!.progress).toEqual(taskProgress);
    expect(build([shell("main")])[0]!.progress).toBeNull();
  });
});

describe("sub-agents", () => {
  it("lists running ones and the finished ones of this run, by their start", () => {
    const ended = (start: string): Partial<OrchestrationV2ThreadShell> => ({
      createdAt: at(start),
      latestRunRequestedAt: at(start),
      latestRunStartedAt: at(start),
    });
    const [session] = build([
      shell("main", running),
      sub("third", "second", { ...running, createdAt: at("10:09") }),
      sub("second", "main", { ...ended("10:05"), latestReport: report() }),
      sub("old-running", "main", { ...running, createdAt: at("08:00") }),
      sub("old-finished", "main", ended("08:30")),
      sub("used-again", "main", { ...ended("10:06"), createdAt: at("08:10") }),
      sub("archived", "main", { ...running, archivedAt: at("10:10") }),
      sub("side-chat", "main", {
        ...running,
        lineage: {
          rootThreadId: ThreadId.make("main"),
          parentThreadId: ThreadId.make("main"),
          relationshipToParent: "subagent",
          sideChat: true,
        },
      }),
      sub("elsewhere", "other", running),
    ]);
    expect(session!.subs.map(({ name, words, over }) => [name, words, over])).toEqual([
      ["old-running", "old-running", false],
      ["used-again", "used-again", true],
      ["second", "The address repair is ready", true],
      ["third", "third", false],
    ]);
  });

  it("ends on a broken family that points at itself", () => {
    const [session] = build([
      shell("main", running),
      sub("a", "main", running),
      sub("b", "a", running),
      sub("a2", "b", running),
      sub("loop", "loop", running),
    ]);
    expect(session!.subs.map((entry) => entry.name).sort()).toEqual(["a", "a2", "b"]);
  });
});

it("gives a session the local sites that it or any of its sub-agents started", () => {
  const [main, other] = build(
    [shell("main"), sub("old", "main", { latestRunStartedAt: at("08:00") }), shell("other")],
    {
      members: ["main", "other"],
      servers: [
        server(5173, { terminal: "main" }),
        server(3000, { agent: "old" }),
        server(4000, { agent: "other", terminal: "main" }),
        server(8080, {}),
      ],
    },
  );
  expect(main!.sites.map((site) => site.port)).toEqual([3000, 5173]);
  expect(other!.sites.map((site) => site.port)).toEqual([4000]);
});

describe("the line of questions", () => {
  const sessions = build(
    ["a", "b", "c", "d"].map((id) =>
      shell(id, {
        pendingRuntimeRequest: request(
          "user_input",
          id === "b" ? "10:01" : `10:1${id.charCodeAt(0) - 97}`,
        ),
      }),
    ),
    {
      members: ["a", "b", "c", "d"],
      statuses: { a: "input", b: "input", c: "input", d: "working" },
    },
  );
  const [a, b, c, d] = ["a", "b", "c", "d"].map(key) as [string, string, string, string];
  const putOff = (keys: ReadonlyArray<string>) =>
    keys.map((entry) => ({
      key: entry,
      since: sessions.find((session) => session.key === entry)!.since,
    }));

  it("starts with the oldest and ends with the ones put off", () => {
    expect(questionLine(sessions, [])).toEqual([b, a, c]);
    expect(questionLine(sessions, putOff([c, b, d]))).toEqual([a, c, b]);
  });

  it.each<[string, ReadonlyArray<string>, string | undefined, string | null]>([
    ["the first one", [], undefined, b],
    ["the one after it", [], b, a],
    ["around the end", [], c, b],
    ["from one that was just put off", [b], b, a],
    ["from one that was answered elsewhere", [b], d, a],
    ["nothing while all are put off", [a, b, c], undefined, null],
  ])("gives %s", (_, later, after, expected) => {
    expect(nextQuestion(sessions, putOff(later), after)).toBe(expected);
  });

  it("puts off the question, not all later ones of its session", () => {
    const before = [{ key: b, since: clock("09:00") }];
    expect(questionLine(sessions, before)).toEqual([b, a, c]);
    expect(nextQuestion(sessions, before)).toBe(b);
  });

  it("gives nothing after the only question", () => {
    const only = sessions.filter((session) => session.key === a);
    expect(nextQuestion(only, putOff([a]), a)).toBeNull();
  });
});

it("offers the open sessions that are not on the map", () => {
  const view = buildInboxView({
    threads: [
      shell("done"),
      shell("busy"),
      shell("mapped"),
      shell("settled", { settledOverride: "settled" }),
      shell("snoozed", { snoozedAt: at("11:00"), snoozedUntil: at("18:00") }),
    ],
    statusOf: (thread) => (thread.id === "busy" ? "working" : null),
    projectOrderByEnvironment: new Map(),
    now: Date.parse(clock("12:00")),
  });
  expect(openSessionKeys(view, new Set([key("mapped")]))).toEqual([key("done"), key("busy")]);
});

describe("a question that the coordinator reads", () => {
  const ask = (state: CoordinatorAsk["state"], askId = "request-10:20"): CoordinatorAsk => ({
    threadId: ThreadId.make("main"),
    askId,
    at: clock("10:20"),
    state,
    needsUser: true,
    cards: [],
  });
  const waiting = shell("main", { pendingRuntimeRequest: request("user_input", "10:20") });
  const built = (asks: ReadonlyArray<CoordinatorAsk>) =>
    build([waiting], { statuses: { main: "input" }, asks });

  it.each<[string, ReadonlyArray<CoordinatorAsk>, string, string, number]>([
    ["being read", [ask("reading")], "reading", "The coordinator reads it", 0],
    ["ready", [ask("ready")], "ask", "Needs you", 1],
    ["left in its own words", [ask("raw")], "ask", "Needs you", 1],
    ["an older one being read", [ask("reading", "request-09:00")], "ask", "Needs you", 1],
    ["not known", [], "ask", "Needs you", 1],
  ])("%s", (_name, asks, mood, label, inLine) => {
    const sessions = built(asks);
    expect(sessions).toMatchObject([{ mood, label, since: clock("10:20") }]);
    expect(questionLine(sessions, [])).toHaveLength(inLine);
  });
});

describe("a finished session that only says what could come next", () => {
  const offers = (id: string, more: Partial<OrchestrationV2ThreadShell> = {}) =>
    shell(id, {
      latestReport: { ...report({ asksUser: true }), headline: "Done: the repair is ready" },
      ...more,
    });
  const waits = (id: string) =>
    shell(id, { pendingRuntimeRequest: request("user_input", "10:50") });
  const members = ["main", "asks"];
  const statuses = { asks: "input" as const };

  it("looks finished, keeps its question, and stands behind the ones that need the user", () => {
    const sessions = build([offers("main"), waits("asks")], { members, statuses });
    expect(sessions).toMatchObject([
      { mood: "ask", offers: false },
      { mood: "done", label: "What next?", offers: true, since: clock("10:29") },
    ]);
    expect(sessions.map(hasQuestion)).toEqual([true, true]);
    expect(questionLine(sessions, [])).toEqual([key("asks"), key("main")]);
    expect(nextQuestion(sessions, [], key("asks"))).toBe(key("main"));
  });

  it("can be put later and snoozed", () => {
    const sessions = build([offers("main"), waits("asks")], { members, statuses });
    const { since } = sessions[1]!;
    expect(nextQuestion(sessions, [{ key: key("main"), since }])).toBe(key("asks"));
    const snoozed = offers("main", { snoozedAt: at("11:00"), snoozedUntil: at("18:00") });
    expect(build([snoozed])).toEqual([]);
  });
});

describe("a session whose work is checked", () => {
  const fault = (what: string) => ({ what, how: "Press it" });
  const check = (
    state: CoordinatorCheck["state"],
    more: Partial<CoordinatorCheck> = {},
  ): CoordinatorCheck => ({
    threadId: ThreadId.make("main"),
    runId: "run-main",
    since: "message",
    after: "2026-12-31T00:00:00.000Z",
    goodFrom: null,
    round: 1,
    state,
    checkerId: null,
    at: clock("10:31"),
    summary: "",
    proof: [],
    pictures: [],
    faults: [],
    earlier: [],
    ...more,
  });
  const checkerId = ThreadId.make("checker");
  const two = [fault("The button is dead"), fault("The price is wrong")];
  const asking = { latestReport: { ...report({ asksUser: true }), headline: "Which one?" } };
  const reading: CoordinatorAsk = {
    threadId: ThreadId.make("main"),
    askId: "run-main",
    at: clock("10:30"),
    state: "reading",
    needsUser: true,
    cards: [],
  };
  const looks = "A checker looks at the result";
  const mending = { ...running, latestReport: report() };
  const lastRound = { round: 3, faults: two };

  it.each<
    [
      string,
      Partial<OrchestrationV2ThreadShell>,
      InboxThreadStatus,
      CoordinatorCheck,
      Partial<MapSession>,
    ]
  >([
    [
      "waits for a checker",
      {},
      null,
      check("waiting"),
      { mood: "checking", label: "Checking", summary: "Waits for a free checker", checkerId: null },
    ],
    [
      "is checked",
      {},
      null,
      check("checking", { checkerId }),
      { mood: "checking", summary: looks, checkerId, since: clock("10:31"), isChecked: false },
    ],
    [
      "is checked before its question is read",
      asking,
      null,
      check("checking"),
      { mood: "checking", summary: looks, offers: false },
    ],
    [
      "failed, whatever the check says",
      { status: "failed" },
      "failed",
      check("checking"),
      { mood: "failed" },
    ],
    [
      "works again, and the check is old",
      running,
      "working",
      check("checking", { runId: "old" }),
      { mood: "working", checkerId: null },
    ],
    [
      "still has faults after the last round",
      {},
      null,
      check("stuck", lastRound),
      {
        mood: "ask",
        label: "Needs you",
        summary: "Still 2 faults after 3 rounds",
        since: clock("10:31"),
      },
    ],
    [
      "still has faults, also while its question is read",
      asking,
      null,
      check("stuck", { round: 3, faults: [two[0]!] }),
      { mood: "ask", summary: "Still 1 fault after 3 rounds" },
    ],
    [
      "is good",
      { latestReport: report() },
      null,
      check("good"),
      { mood: "done", summary: report().line, isChecked: true },
    ],
    [
      "is checked while a sub-agent needs a permission",
      {},
      "approval",
      check("checking", { checkerId }),
      { mood: "ask", label: "Permission", checkerId },
    ],
    [
      "still has faults, but a sub-agent needs a permission first",
      {},
      "approval",
      check("stuck", lastRound),
      { mood: "ask", label: "Permission", summary: "Wants your approval" },
    ],
    ["could not be checked", {}, null, check("unsure"), { mood: "done", isChecked: false }],
    [
      "mends the faults",
      mending,
      "working",
      check("faults", { runId: "old", faults: two }),
      { mood: "working", summary: "Mends 2 faults that the checker found" },
    ],
    [
      "works on newer words of the user, not on the faults",
      { ...mending, latestUserAuthoredMessageAt: at("10:40") },
      "working",
      check("faults", { runId: "old", faults: two }),
      { mood: "working", summary: "" },
    ],
  ])("%s", (_name, source, status, found, expected) => {
    const sessions = build([shell("main", source)], {
      statuses: { main: status },
      asks: [reading],
      checks: [found],
    });
    expect(sessions).toMatchObject([expected]);
    expect(questionLine(sessions, [])).toHaveLength(expected.mood === "ask" ? 1 : 0);
  });
});
