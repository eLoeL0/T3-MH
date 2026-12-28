import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { routineSpan } from "@t3tools/shared/observability";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const due = DueHint.make();
  // Only a snooze arms an alarm; every other thread change can only disarm one.
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      event.type === "thread.snoozed" ? due.invalidate : Effect.void,
    ),
  );

  const fire = Effect.fn("SnoozeAlarmWorker.fire")(function* (
    alarm: ProjectionStore.ProjectionSnoozeAlarm,
  ) {
    const identity = `${alarm.threadId}:${DateTime.formatIso(alarm.snoozedAt)}`;
    // A message the user sends ends the snooze, which disarms the alarm in the same commit.
    yield* threads
      .sendToThread({
        projectId: alarm.projectId,
        commandId: CommandId.make(`snooze-alarm:${identity}`),
        threadId: alarm.threadId,
        messageId: MessageId.make(`snooze-alarm:${identity}`),
        text: alarm.message,
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.snooze-alarm.send-failed", {
            threadId: alarm.threadId,
            cause,
          }).pipe(
            // Wake the thread without the message so the alarm cannot retry every tick.
            Effect.andThen(
              threads.dispatch({
                type: "thread.unsnooze",
                commandId: CommandId.make(`snooze-alarm-disarm:${identity}`),
                threadId: alarm.threadId,
                reason: "user",
              }),
            ),
          ),
        ),
      );
  });

  return Effect.fn("SnoozeAlarmWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const alarms = yield* projections.getSnoozeAlarms();
    const dueAlarms = alarms.filter((alarm) => DateTime.toEpochMillis(alarm.snoozedUntil) <= nowMs);
    for (const alarm of dueAlarms) {
      yield* fire(alarm).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.snooze-alarm.disarm-failed", {
            threadId: alarm.threadId,
            cause,
          }),
        ),
      );
    }
    // A sweep that fired, or failed to, re-checks on the next tick.
    if (dueAlarms.length > 0) return;
    const next = alarms[0];
    yield* due.record(
      readVersion,
      next === undefined ? Infinity : DateTime.toEpochMillis(next.snoozedUntil),
      nowMs,
    );
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("snooze-alarm", sweep());
  }),
);
