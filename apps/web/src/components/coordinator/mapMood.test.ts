import type { InboxReason, InboxRow } from "@t3tools/client-runtime/state/inbox";
import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorAsk, CoordinatorCheck } from "@t3tools/contracts/coordinatorNotes";
import { emptyCoordinatorNotes } from "@t3tools/shared/coordinatorNotes";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { askIdOf, askOf, isBeingChecked, isWaitingRow, needsUser, type OpenNotes } from "./mapMood";

type Thread = InboxRow["thread"];

function row(reason: InboxReason | null, thread: Partial<Thread> = {}): InboxRow {
  return {
    key: "environment:thread",
    thread: makeThreadFixture(thread),
    tab: reason === null ? "in-progress" : "needs-you",
    reason,
    activity: reason === null ? "working" : null,
    urgent: false,
    score: 0,
    unread: false,
    filed: false,
    queuePosition: null,
    summary: "",
  };
}

const report = { headline: "Done", line: "Done", at: "2026-11-03T10:00:00.000Z" };
const asks = { latestReport: { ...report, asksUser: true as const } };

describe("isWaitingRow", () => {
  it.each<[string, InboxRow, boolean]>([
    ["a permission", row("approval"), true],
    ["a question", row("input"), true],
    ["a guest message", row("guest"), true],
    ["a plan", row("plan"), true],
    ["a report that asks", row("finished", asks), true],
    ["an unseen report that asks", row("completed", asks), true],
    ["a finished thread that awaits the user", row("completed", { awaitsUser: true }), true],
    ["a finished report", row("finished", { latestReport: report }), false],
    ["a failed run, even after a question", row("failed", asks), false],
    ["a usage limit", row("limited"), false],
    ["a thread at work after an old question", row(null, asks), false],
  ])("%s", (_name, input, expected) => {
    expect(isWaitingRow(input)).toBe(expected);
  });
});

const requested = (id: string): Partial<Thread> => ({
  source: {
    ...makeThreadFixture().source,
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(id),
      kind: "command",
      createdAt: DateTime.makeUnsafe("2026-11-03T10:00:00.000Z"),
    },
  },
});
const ran = (id: string): Partial<Thread> => ({
  latestRun: {
    runId: RunId.make(id),
    status: "completed",
    requestedAt: "2026-11-03T09:00:00.000Z",
    startedAt: "2026-11-03T09:00:00.000Z",
    completedAt: "2026-11-03T10:00:00.000Z",
    assistantMessageId: null,
  },
});

describe("askIdOf", () => {
  it.each<[string, InboxRow, string | null]>([
    ["a permission is its request", row("approval", requested("request-1")), "request-1"],
    ["a form is its request", row("input", requested("request-2")), "request-2"],
    // The request belongs to the sub-agent, and nobody reads that one.
    ["a request of a sub-agent", row("approval"), null],
    ["a report is its run", row("finished", { ...asks, ...ran("run-1") }), "run-1"],
    ["a finished report", row("finished", { latestReport: report, ...ran("run-1") }), null],
    ["a guest message", row("guest", requested("request-1")), null],
    ["a plan", row("plan", ran("run-1")), null],
    ["a session at work", row(null, { ...asks, ...ran("run-1") }), null],
  ])("%s", (_name, input, expected) => {
    expect(askIdOf(input)).toBe(expected);
  });
});

describe("askOf", () => {
  const waiting = row("finished", { ...asks, ...ran("run-1") });
  const { environmentId, id: threadId } = waiting.thread;
  const ask = (more: Partial<CoordinatorAsk> = {}): CoordinatorAsk => ({
    threadId,
    askId: "run-1",
    at: "2026-11-03T10:00:00.000Z",
    state: "reading",
    needsUser: true,
    cards: [],
    ...more,
  });
  const open = (one: CoordinatorAsk) => ({
    environmentId,
    notes: { ...emptyCoordinatorNotes, asks: [one] },
  });

  it("finds the question that the session holds now, and nothing else", () => {
    expect(askOf(open(ask()), waiting)).toEqual(ask());
    expect(askOf(null, waiting)).toBeNull();
    expect(askOf(open(ask({ askId: "run-0" })), waiting)).toBeNull();
    expect(askOf(open(ask({ threadId: ThreadId.make("other") })), waiting)).toBeNull();
    expect(
      askOf({ ...open(ask()), environmentId: EnvironmentId.make("other-computer") }, waiting),
    ).toBeNull();
  });

  it("forgets every question while the user has the reading switched off", () => {
    const { environmentId: place, notes } = open(ask());
    expect(askOf({ environmentId: place, notes: { ...notes, reads: false } }, waiting)).toBeNull();
  });
});

describe("needsUser", () => {
  const ended = (headline: string | null) =>
    row("finished", { latestReport: { ...asks.latestReport, headline }, ...ran("run-1") });
  const known = (ask: Partial<CoordinatorAsk>) => ({
    environmentId: ended(null).thread.environmentId,
    notes: {
      ...emptyCoordinatorNotes,
      asks: [
        {
          threadId: ended(null).thread.id,
          askId: "run-1",
          at: "2026-11-03T10:00:00.000Z",
          state: "ready" as const,
          needsUser: true,
          cards: [],
          ...ask,
        },
      ],
    },
  });
  const off = { ...known({}), notes: { ...known({}).notes, reads: false } };
  it.each<[string, OpenNotes | null, InboxRow, boolean]>([
    ["a permission", null, row("approval", requested("request-1")), true],
    ["a form", null, row("input", requested("request-1")), true],
    ["a guest message", null, row("guest"), true],
    ["a plan", null, row("plan"), true],
    [
      "a permission, whatever the ask says",
      known({ askId: "request-1", needsUser: false }),
      row("approval", requested("request-1")),
      true,
    ],
    ["a report that is being read", known({ state: "reading" }), ended("Which one?"), false],
    [
      "a permission that is being read",
      known({ askId: "request-1", state: "reading" }),
      row("approval", requested("request-1")),
      false,
    ],
    ["a stuck session", known({ needsUser: true }), ended("Done: it is ready"), true],
    ["a finished session with offers", known({ needsUser: false }), ended("Which one?"), false],
    [
      "the same in its own words",
      known({ state: "raw", needsUser: false }),
      ended("Which one?"),
      false,
    ],
    ["nobody read it, and it is done", null, ended("Done: it is ready"), false],
    ["nobody read it, and it is only news", null, ended("FYI: the disk is full"), false],
    ["nobody read it, and it asks", null, ended("Decide: which one?"), true],
    ["nobody read it, and it does not say", null, ended("Which one?"), true],
    ["no headline", null, ended(null), true],
    ["the reading is off", off, ended("Done: it is ready"), false],
    ["a finished report without options", null, row("finished", { latestReport: report }), false],
  ])("%s", (_name, open, input, expected) => {
    expect(needsUser(open, input)).toBe(expected);
  });
});

describe("a check of finished work", () => {
  const done = row("finished", { latestReport: report, ...ran("run-1") });
  const asking = row("finished", { ...asks, ...ran("run-1") });
  const { environmentId, id: threadId } = done.thread;
  const checked = (state: CoordinatorCheck["state"], runId = "run-1", on = true): OpenNotes => ({
    environmentId,
    notes: {
      ...emptyCoordinatorNotes,
      checking: { ...emptyCoordinatorNotes.checking, on },
      checks: [
        {
          threadId,
          runId,
          since: "message-1",
          after: "2026-12-31T00:00:00.000Z",
          goodFrom: null,
          round: 1,
          state,
          checkerId: null,
          at: "2026-11-03T10:00:00.000Z",
          summary: "",
          proof: [],
          pictures: [],
          faults: [],
          earlier: [],
        },
      ],
    },
  });
  it.each<[string, OpenNotes, InboxRow, { checked: boolean; needed: boolean }]>([
    ["waits for a free checker", checked("waiting"), asking, { checked: true, needed: false }],
    ["is being checked", checked("checking"), asking, { checked: true, needed: false }],
    ["found faults after the last round", checked("stuck"), done, { checked: false, needed: true }],
    ["is good", checked("good"), done, { checked: false, needed: false }],
    // The day's checks are used up, so the question must not wait until tomorrow.
    ["has no check left today", checked("held"), asking, { checked: false, needed: true }],
    ["checked older work", checked("stuck", "run-0"), done, { checked: false, needed: false }],
    // A sub-agent can ask for a permission after the session has ended its own work.
    [
      "is being checked, and a sub-agent needs a permission",
      checked("checking"),
      row("approval", { ...requested("request-1"), ...ran("run-1") }),
      { checked: false, needed: true },
    ],
    [
      "is switched off",
      checked("checking", "run-1", false),
      asking,
      { checked: false, needed: true },
    ],
  ])("%s", (_name, open, input, expected) => {
    expect({ checked: isBeingChecked(open, input), needed: needsUser(open, input) }).toEqual(
      expected,
    );
  });
});
