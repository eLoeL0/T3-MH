import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as SnoozeAlarmWorker from "./SnoozeAlarmWorker.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const startMs = Date.parse("2026-12-14T08:00:00.000Z");
const threadId = ThreadId.make("thread:alarm");
const alarm: ProjectionStore.ProjectionSnoozeAlarm = {
  threadId,
  projectId: ProjectId.make("project:alarm"),
  snoozedUntil: DateTime.makeUnsafe(startMs + 60_000),
  snoozedAt: DateTime.makeUnsafe(startMs - 1_000),
  message: "Check the deploy.",
};
const identity = `${threadId}:2026-12-14T07:59:59.000Z`;

const workerLayer = (input: {
  readonly queries: Queue.Queue<number>;
  readonly sent: Queue.Queue<ThreadManagement.ThreadManagementSendInput>;
  readonly dispatched: Queue.Queue<OrchestrationV2ServerCommand>;
  readonly sendFails: boolean;
}) => {
  let armed = true;
  return SnoozeAlarmWorker.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Scheduler.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getSnoozeAlarms: () =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(input.queries, nowMs - startMs)),
              Effect.map(() => (armed ? [alarm] : [])),
            ),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          sendToThread: (send) =>
            input.sendFails
              ? Effect.fail(new ThreadManagement.ThreadManagementThreadArchivedError({ threadId }))
              : Queue.offer(input.sent, send).pipe(
                  // The user message unsnoozes the thread, which disarms the alarm.
                  Effect.andThen(Effect.sync(() => (armed = false))),
                  Effect.as({} as ThreadManagement.ThreadManagementSendResult),
                ),
          dispatch: (command) =>
            Queue.offer(input.dispatched, command).pipe(
              Effect.andThen(Effect.sync(() => (armed = false))),
              Effect.as({ sequence: 1 } as never),
            ),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.never as Stream.Stream<OrchestrationV2DomainEvent>,
        }),
      ),
    ),
  );
};

it.effect("sends the alarm message as the user once, at the wake time", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(startMs);
    const queries = yield* Queue.unbounded<number>();
    const sent = yield* Queue.unbounded<ThreadManagement.ThreadManagementSendInput>();
    const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Idle ticks before the wake time skip SQL; the wake tick sends.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      const send = yield* Queue.take(sent);
      assert.deepInclude(send, {
        projectId: alarm.projectId,
        threadId,
        text: "Check the deploy.",
        mode: "queue",
        createdBy: "user",
        creationSource: "server",
      });
      assert.equal(send.commandId, `snooze-alarm:${identity}`);
      assert.equal(send.messageId, `snooze-alarm:${identity}`);
      yield* TestClock.adjust("5 seconds");
      assert.equal(yield* Queue.take(queries), 65_000);
      yield* TestClock.adjust("1 hour");
      assert.equal(yield* Queue.size(sent), 0);
      assert.equal(yield* Queue.size(dispatched), 0);
    }).pipe(Effect.provide(workerLayer({ queries, sent, dispatched, sendFails: false })));
  }),
);

it.effect("wakes the thread without the message when the send fails", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(startMs + 120_000);
    const queries = yield* Queue.unbounded<number>();
    const sent = yield* Queue.unbounded<ThreadManagement.ThreadManagementSendInput>();
    const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
    yield* Effect.gen(function* () {
      // An alarm overdue at startup fires on the first sweep.
      assert.equal(yield* Queue.take(queries), 120_000);
      assert.deepEqual(yield* Queue.take(dispatched), {
        type: "thread.unsnooze",
        commandId: `snooze-alarm-disarm:${identity}`,
        threadId,
        reason: "user",
      } as OrchestrationV2ServerCommand);
    }).pipe(Effect.provide(workerLayer({ queries, sent, dispatched, sendFails: true })));
  }),
);
