import { type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CoordinatorCheck,
  CoordinatorNotes,
  CoordinatorNotesChange,
} from "@t3tools/contracts/coordinatorNotes";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  applyCoordinatorNotesChange,
  emptyCoordinatorNotes,
} from "@t3tools/shared/coordinatorNotes";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { answerRpc, dispatchedCommands } from "../../../test/fakeEnvironment";

export const NOTES_NOW = "2026-03-17T19:30:00.000Z";

/** What a server that reads the questions says it can do. */
export const withNotes = {
  acceptCommands: true,
  capabilities: { coordinatorMap: true, coordinatorNotes: true },
};

/** The check of a session's run. */
export const checkOfRun = (
  thread: { readonly id: string; readonly runs: ReadonlyArray<{ readonly id: RunId }> },
  state: CoordinatorCheck["state"],
  more: Partial<CoordinatorCheck> = {},
): CoordinatorCheck => ({
  threadId: ThreadId.make(thread.id),
  runId: thread.runs.at(-1)!.id,
  since: "message-1",
  after: "2026-01-01T00:00:00.000Z",
  goodFrom: null,
  round: 1,
  state,
  checkerId: null,
  at: NOTES_NOW,
  summary: "",
  proof: [],
  pictures: [],
  faults: [],
  earlier: [],
  ...more,
});

// The app stays subscribed from one test to the next, so the server outlives them too.
let notes: CoordinatorNotes = emptyCoordinatorNotes;
let changes: Array<CoordinatorNotesChange & { readonly commandsBefore: number }> = [];
const queues = new Set<Queue.Queue<CoordinatorNotes>>();

function put(next: Partial<CoordinatorNotes>) {
  notes = { ...notes, ...next, revision: notes.revision + 1 };
  for (const queue of queues) Queue.offerUnsafe(queue, notes);
}

answerRpc(WS_METHODS.coordinatorNotesSubscribe, () =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<CoordinatorNotes>();
      yield* Queue.offer(queue, notes);
      queues.add(queue);
      yield* Effect.addFinalizer(() => Effect.sync(() => queues.delete(queue)));
      return Stream.fromQueue(queue);
    }),
  ),
);
answerRpc(WS_METHODS.coordinatorNotesChange, (change: CoordinatorNotesChange) =>
  Effect.sync(() => {
    changes.push({ ...change, commandsBefore: dispatchedCommands().length });
    put(
      applyCoordinatorNotesChange(notes, change, {
        now: NOTES_NOW,
        id: `made-${changes.length}`,
      }),
    );
    return notes;
  }),
);

/** A server that keeps these notes. `changes` has what the app asked it to change. */
export function serveNotes(start: Partial<CoordinatorNotes> = {}) {
  changes = [];
  put({ ...emptyCoordinatorNotes, ...start, revision: notes.revision });
  return { changes, put };
}
