import type { InboxReason } from "@t3tools/client-runtime/state/inbox";
import { RunId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorAsk } from "@t3tools/contracts/coordinatorNotes";
import { emptyCoordinatorNotes } from "@t3tools/shared/coordinatorNotes";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { createAnnouncementHold, NEWS_MS } from "./announcementHold";
import type { OpenNotes, WaitingRow } from "./mapMood";

function fakeTimers(): Disposable {
  vi.useFakeTimers();
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

const asking = (
  run = "run-1",
  headline = "Which one?",
  reason: InboxReason | null = "finished",
): WaitingRow => ({
  reason,
  thread: makeThreadFixture({
    latestReport: { headline, line: headline, at: "2026-11-03T10:00:00.000Z", asksUser: true },
    latestRun: {
      runId: RunId.make(run),
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: null,
      assistantMessageId: null,
    },
  }),
});
const done: WaitingRow = {
  reason: "finished",
  thread: makeThreadFixture({ latestRun: asking().thread.latestRun }),
};
const { environmentId, id: threadId } = asking().thread;

const notes = (state?: CoordinatorAsk["state"], needsUser = true): OpenNotes => ({
  environmentId,
  notes: {
    ...emptyCoordinatorNotes,
    asks:
      state === undefined
        ? []
        : [
            {
              threadId,
              askId: "run-1",
              at: "2026-11-03T10:00:00.000Z",
              state,
              needsUser,
              cards: [],
            },
          ],
  },
});

function setup(open: OpenNotes | null, first: WaitingRow = asking(), isArmed = false) {
  const registry = AtomRegistry.make();
  const openAtom = Atom.make<OpenNotes | null>(open).pipe(Atom.keepAlive);
  const said = vi.fn();
  let row: WaitingRow | null = first;
  const hold = createAnnouncementHold(registry, openAtom);
  hold.announce({ key: "thread", rowNow: () => row, isArmed, say: said });
  return {
    said,
    put: (next: OpenNotes | null) => registry.set(openAtom, next),
    move: (next: WaitingRow | null) => {
      row = next;
    },
    hold,
    [Symbol.dispose]: () => {
      hold.clear();
      registry.dispose();
    },
  };
}

describe("when a session on the map calls the user", () => {
  it.each<[string, OpenNotes | null, WaitingRow, number]>([
    ["a server that reads no questions", null, asking(), 1],
    ["the words are ready", notes("ready"), asking(), 1],
    ["its own words", notes("raw"), asking(), 1],
    ["a failed run", notes(), asking("run-1", "Which one?", "failed"), 1],
    ["a usage limit", notes(), asking("run-1", "Which one?", "limited"), 1],
    ["a finished session without options", notes(), done, 1],
    ["a guest message", notes(), asking("run-1", "Which one?", "guest"), 1],
    ["only offers what could come next", notes("ready", false), asking(), 0],
    ["the same without a coordinator", null, asking("run-1", "Done: it is ready"), 0],
  ])("at once or never: %s", (_name, open, row, calls) => {
    using _timers = fakeTimers();
    using app = setup(open, row);
    expect(app.said).toHaveBeenCalledTimes(calls);
    vi.advanceTimersByTime(NEWS_MS * 2);
    expect(app.said).toHaveBeenCalledTimes(calls);
  });

  it("rings the alarm that the user set, also when nothing is needed", () => {
    using app = setup(null, asking("run-1", "Done: it is ready"), true);
    expect(app.said).toHaveBeenCalledOnce();
  });

  it("waits while the coordinator reads, and calls when the question is for the user", () => {
    using _timers = fakeTimers();
    using app = setup(notes("reading"));
    vi.advanceTimersByTime(60_000);
    expect(app.said).not.toHaveBeenCalled();
    app.put(notes("ready"));
    app.put(notes("raw"));
    expect(app.said).toHaveBeenCalledOnce();
  });

  it("does not call when the coordinator answered it", () => {
    using _timers = fakeTimers();
    using app = setup(notes("reading"));
    // The answer is written down before the session shows that it goes on.
    app.put(notes());
    expect(app.said).not.toHaveBeenCalled();
    app.move({ ...asking(), reason: null });
    vi.advanceTimersByTime(NEWS_MS);
    expect(app.said).not.toHaveBeenCalled();
  });

  it("gives the coordinator a moment to take a new question, and calls when it does not", () => {
    using _timers = fakeTimers();
    using app = setup(notes());
    expect(app.said).not.toHaveBeenCalled();
    vi.advanceTimersByTime(NEWS_MS);
    expect(app.said).toHaveBeenCalledOnce();
  });

  it("leaves a newer question to its own call", () => {
    using _timers = fakeTimers();
    using app = setup(notes("reading"));
    app.move(asking("run-2"));
    app.put(notes("ready"));
    vi.advanceTimersByTime(NEWS_MS);
    expect(app.said).not.toHaveBeenCalled();
  });

  it("calls at once when the user switches the reading off", () => {
    using _timers = fakeTimers();
    using app = setup(notes("reading"));
    app.put({ environmentId, notes: { ...emptyCoordinatorNotes, reads: false } });
    expect(app.said).toHaveBeenCalledOnce();
  });
});
