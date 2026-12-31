import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  CoordinatorCheck,
  CoordinatorDecision,
  CoordinatorNotes,
} from "@t3tools/contracts/coordinatorNotes";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { emptyCoordinatorNotes } from "@t3tools/shared/coordinatorNotes";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { mapMessages, noteMessages } from "./mapMessages";
import { buildMapSessions } from "./mapModel";

type Source = Partial<OrchestrationV2ThreadShell>;

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
/** Seconds before now. */
const ago = (seconds: number) => DateTime.makeUnsafe(NOW - seconds * 1_000);
const env = EnvironmentId.make("env");
const key = (id: string) => `env:${id}`;

function shell(id: string, source: Source = {}): EnvironmentThreadShell {
  return presentThreadShell(env, {
    ...makeThreadFixture({ id: ThreadId.make(id), title: id }).source,
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: ago(600),
    latestRunStartedAt: ago(600),
    ...running,
    createdAt: ago(900),
    updatedAt: ago(1),
    latestUserMessageAt: ago(600),
    latestUserAuthoredMessageAt: ago(600),
    ...source,
  });
}

const running: Source = {
  status: "running",
  activeRunId: RunId.make("run-1"),
  activityRunStatus: "running",
  activityRunStartedAt: ago(600),
  latestRunCompletedAt: null,
};
const ended = (status: "completed" | "interrupted" | "failed", seconds = 2): Source => ({
  status,
  activeRunId: null,
  activityRunStatus: null,
  activityRunStartedAt: null,
  latestRunCompletedAt: ago(seconds),
});
const asks = (seconds: number, id = "request"): Source => ({
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make(id),
    kind: "command",
    createdAt: ago(seconds),
  },
});
const child = (source: Source = {}): EnvironmentThreadShell =>
  shell("child", {
    lineage: {
      rootThreadId: ThreadId.make("main"),
      parentThreadId: ThreadId.make("main"),
      relationshipToParent: "subagent",
    },
    createdAt: ago(300),
    latestUserAuthoredMessageAt: null,
    ...source,
  });

const mapOf = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  new Map(threads.map((thread) => [key(thread.id), thread]));

function sessionsOf(threads: ReadonlyMap<string, EnvironmentThreadShell>) {
  const members = [...threads.values()].filter(
    (thread) => thread.lineage.relationshipToParent === null,
  );
  const rows = members
    .filter((thread) => thread.hasPendingApprovals)
    .map((thread): InboxRow => ({
      key: key(thread.id),
      thread,
      tab: "needs-you",
      reason: "approval",
      activity: null,
      urgent: false,
      score: 0,
      unread: false,
      filed: false,
      queuePosition: null,
      summary: "",
    }));
  return buildMapSessions({
    map: {
      members: members.map((thread) => ({ key: key(thread.id), addedAt: thread.createdAt })),
    },
    rows: new Map(rows.map((row) => [row.key, row])),
    threads,
    projectOf: () => null,
    localServers: new Map(),
    heldKeys: new Set(),
    open: null,
    now: NOW,
    lastVisitedAt: () => undefined,
  });
}

const told = (messages: ReturnType<typeof mapMessages>) =>
  messages.map(
    ({ node, up, ask }) =>
      `${node.replaceAll("env:", "")} ${up ? "up" : "down"}${ask ? " ask" : ""}`,
  );

function messages(
  before: ReadonlyArray<EnvironmentThreadShell>,
  after: ReadonlyArray<EnvironmentThreadShell>,
) {
  const threads = mapOf(after);
  return told(mapMessages(mapOf(before), threads, sessionsOf(threads), NOW));
}

describe("a session", () => {
  it.each<[string, Source, Source, ReadonlyArray<string>]>([
    ["nothing new", {}, { title: "Other title" }, []],
    ["the user writes", {}, { latestUserAuthoredMessageAt: ago(1) }, ["main down"]],
    ["an agent or a timer writes", {}, { latestUserMessageAt: ago(1) }, []],
    ["the user answers", asks(300), {}, ["main down"]],
    [
      "the user answers with a message",
      asks(300),
      { latestUserAuthoredMessageAt: ago(1) },
      ["main down"],
    ],
    [
      "the message of the answer was seen first",
      { ...asks(300), latestUserAuthoredMessageAt: ago(1) },
      { latestUserAuthoredMessageAt: ago(1) },
      [],
    ],
    ["a stop takes the question away", asks(300), ended("interrupted"), []],
    ["the run completes", {}, ended("completed"), ["main up"]],
    ["the run is stopped", {}, ended("interrupted"), []],
    ["the run fails", {}, ended("failed"), []],
    ["a check with nothing to say", {}, { ...ended("completed"), latestRunQuiet: true }, []],
    ["the same end moves in time", ended("completed", 9), ended("completed", 1), []],
    ["a new permission", {}, asks(1), ["main up ask"]],
    ["the same permission again", asks(5), { ...asks(5), title: "Other title" }, []],
  ])("%s", (_, before, after, expected) => {
    expect(messages([shell("main", before)], [shell("main", after)])).toEqual(expected);
  });
});

describe("a sub-agent", () => {
  const native: Source = { creationSource: "provider", latestRunId: null, activeRunId: null };
  it.each<[string, Source | null, Source, ReadonlyArray<string>]>([
    ["is new", null, { createdAt: ago(1) }, ["main/child down"]],
    [
      "gets its first message after its summary",
      { createdAt: ago(3), latestUserMessageAt: null },
      { createdAt: ago(3), latestUserMessageAt: ago(1) },
      [],
    ],
    ["gets the next task", {}, { latestUserMessageAt: ago(1) }, ["main/child down"]],
    [
      "gets a message of the user",
      {},
      { latestUserMessageAt: ago(1), latestUserAuthoredMessageAt: ago(1) },
      [],
    ],
    ["completes", {}, ended("completed"), ["main/child up"]],
    ["is stopped", {}, ended("interrupted"), []],
    ["asks", {}, asks(1), ["main/child up ask"]],
    [
      "of the provider ends without a run",
      native,
      { ...native, ...ended("completed"), status: "idle" },
      ["main/child up"],
    ],
  ])("%s", (_, before, after, expected) => {
    const main = shell("main");
    expect(messages(before ? [main, child(before)] : [main], [main, child(after)])).toEqual(
      expected,
    );
  });

  it("gives no light when a stop of the session ends it", () => {
    const over = { ...native, ...ended("completed"), status: "idle" } as const;
    expect(
      messages([shell("main"), child(native)], [shell("main", ended("interrupted")), child(over)]),
    ).toEqual([]);
  });
});

describe("after a reconnect", () => {
  const many = (source: (index: number) => Source) =>
    Array.from({ length: 300 }, (_, index) => shell(`s${index}`, source(index)));

  it("gives nothing for changes older than 20 seconds", () => {
    expect(
      messages(
        many(() => ({})),
        many((index) => (index % 2 ? ended("completed", 21 + index) : asks(21 + index))),
      ),
    ).toEqual([]);
  });

  it("gives nothing for sessions that were not known before", () => {
    expect(messages([], [shell("main", ended("completed")), child({ createdAt: ago(1) })])).toEqual(
      [],
    );
  });

  it("keeps the newest 12 of many fresh ones, the oldest of them first", () => {
    const found = messages(
      many(() => ({})),
      many((index) => ended("completed", 1 + index / 100)),
    );
    expect(found).toEqual(Array.from({ length: 12 }, (_, index) => `s${11 - index} up`));
  });
});

describe("the notebook", () => {
  const main = ThreadId.make("main");
  const when = (seconds: number) => DateTime.formatIso(ago(seconds));
  const check = (
    state: CoordinatorCheck["state"],
    seconds = 1,
    threadId = main,
  ): Partial<CoordinatorNotes> => ({
    checks: [
      {
        threadId,
        runId: "run-1",
        since: "message",
        after: "2026-12-31T00:00:00.000Z",
        goodFrom: null,
        round: 1,
        state,
        checkerId: state === "checking" ? ThreadId.make("checker") : null,
        at: when(seconds),
        summary: "",
        proof: [],
        pictures: [],
        faults: [],
        earlier: [],
      },
    ],
  });
  const decided = (more: Partial<CoordinatorDecision> = {}): Partial<CoordinatorNotes> => ({
    decisions: [
      {
        id: "main:run-1",
        threadId: main,
        projectId: ProjectId.make("project"),
        title: "main",
        at: when(1),
        by: "coordinator",
        asked: "",
        what: "",
        why: "",
        others: [],
        changed: null,
        ...more,
      },
    ],
  });
  const step = { id: "main:step", step: "faults" as const };

  it.each<[string, Partial<CoordinatorNotes>, Partial<CoordinatorNotes>, ReadonlyArray<string>]>([
    ["a checker starts", check("waiting", 3), check("checking"), ["@checker/main down"]],
    ["a check waits", {}, check("waiting"), []],
    ["a checker is still there", check("checking"), check("checking"), []],
    ["a checker started long ago", {}, check("checking", 21), []],
    ["a checker of a session that is not here", {}, check("checking", 1, ThreadId.make("x")), []],
    ["the faults go to the session", check("checking"), decided(step), ["main down"]],
    ["the coordinator answers a report", {}, decided(), ["main down"]],
    // The summary of the session tells this answer already.
    ["the coordinator answers a request", {}, decided({ id: "main:request" }), []],
    ["the user decides", {}, decided({ by: "user" }), []],
    ["a decision that is known", decided(step), decided(step), []],
    ["an old decision", {}, decided({ ...step, at: when(21) }), []],
  ])("%s", (_name, before, after, expected) => {
    const sessions = sessionsOf(mapOf([shell("main", ended("completed"))]));
    const notes = (more: Partial<CoordinatorNotes>) => ({ ...emptyCoordinatorNotes, ...more });
    expect(told(noteMessages(notes(before), notes(after), sessions, NOW))).toEqual(expected);
  });
});
