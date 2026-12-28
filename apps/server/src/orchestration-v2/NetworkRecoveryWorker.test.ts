import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ConnectivityProbe from "./ConnectivityProbe.ts";
import * as NetworkRecoveryWorker from "./NetworkRecoveryWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const candidates: ReadonlyArray<ProjectionStore.ProjectionNetworkRecoveryCandidate> = [
  {
    threadId: ThreadId.make("thread:offline"),
    runId: RunId.make("run:offline"),
    failure: {
      class: "provider_error",
      message: "API Error: Connection error.",
      code: "api_error",
      retryable: null,
    },
  },
  {
    threadId: ThreadId.make("thread:crashed"),
    runId: RunId.make("run:crashed"),
    failure: {
      class: "transport_error",
      message: "The provider event stream closed unexpectedly.",
      code: null,
      retryable: null,
    },
  },
];

it.effect("resumes only the network-failed run, once, after the connection is back", () =>
  Effect.gen(function* () {
    const online = yield* Ref.make(false);
    const probes = yield* Queue.unbounded<boolean>();
    const queries = yield* Queue.unbounded<void>();
    const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = NetworkRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getNetworkRecoveryCandidates: () =>
              Queue.offer(queries, undefined).pipe(Effect.as(candidates)),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) => Queue.offer(dispatched, command).pipe(Effect.as({} as never)),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({ autoResumeAfterNetworkLoss: true } as never),
            streamChanges: Stream.never,
          }),
          Layer.succeed(ConnectivityProbe.ConnectivityProbe, {
            isOnline: Ref.get(online).pipe(Effect.tap((value) => Queue.offer(probes, value))),
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      // Startup sweep: one resume waits, so it probes and backs off 5s, then 10s.
      yield* Queue.take(queries);
      assert.isFalse(yield* Queue.take(probes));
      yield* TestClock.adjust("5 seconds");
      assert.isFalse(yield* Queue.take(probes));
      yield* Ref.set(online, true);
      yield* TestClock.adjust("10 seconds");
      assert.isTrue(yield* Queue.take(probes));
      const resume = yield* Queue.take(dispatched);
      assert.equal(resume.type, "message.dispatch");
      assert.equal(
        resume.type === "message.dispatch" ? resume.networkContinuationOfRunId : undefined,
        RunId.make("run:offline"),
      );
      // The next sweeps see the same failed runs but never probe or dispatch them again.
      yield* TestClock.adjust("5 seconds");
      yield* Queue.take(queries);
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      yield* Queue.take(queries);
      assert.equal(yield* Queue.size(probes), 0);
      assert.equal(yield* Queue.size(dispatched), 0);
    }).pipe(Effect.provide(layer));
  }),
);
