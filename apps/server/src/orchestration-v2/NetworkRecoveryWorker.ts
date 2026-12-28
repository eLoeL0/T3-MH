import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { isNetworkProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ConnectivityProbe from "./ConnectivityProbe.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const RECENT_FAILURE_MS = 24 * 60 * 60 * 1000;
const MIN_PROBE_BACKOFF_MS = 5_000;
const MAX_PROBE_BACKOFF_MS = 60_000;

export function networkRecoveryCommand(
  candidate: ProjectionStore.ProjectionNetworkRecoveryCandidate,
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> | null {
  if (!isNetworkProviderFailure(candidate.failure)) return null;
  const identity = `${candidate.threadId}:${candidate.runId}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`network-resume:${identity}`),
    messageId: MessageId.make(`network-resume:${identity}`),
    threadId: candidate.threadId,
    networkContinuationOfRunId: candidate.runId,
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or stop it from being one; streaming items cannot.
const affectsNetworkRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const probe = yield* ConnectivityProbe.ConnectivityProbe;
  const due = DueHint.make();
  // Each failed run is resumed at most once per process; the orchestrator rejects stale resumes.
  let attempted = new Set<string>();
  let backoffMs = MIN_PROBE_BACKOFF_MS;
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsNetworkRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("NetworkRecoveryWorker.sweep")(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = preferences.autoResumeAfterNetworkLoss
      ? yield* projections.getNetworkRecoveryCandidates(
          DateTime.subtract(now, { milliseconds: RECENT_FAILURE_MS }),
        )
      : [];
    const commands = candidates.flatMap((candidate) => {
      const command = networkRecoveryCommand(candidate);
      return command === null ? [] : [command];
    });
    attempted = new Set(
      commands.flatMap((command) => (attempted.has(command.commandId) ? [command.commandId] : [])),
    );
    const pending = commands.filter((command) => !attempted.has(command.commandId));
    if (pending.length === 0) {
      backoffMs = MIN_PROBE_BACKOFF_MS;
      yield* due.record(readVersion, Infinity, nowMs);
      return;
    }
    if (!(yield* probe.isOnline)) {
      yield* due.record(readVersion, nowMs + backoffMs, nowMs);
      backoffMs = Math.min(backoffMs * 2, MAX_PROBE_BACKOFF_MS);
      return;
    }
    backoffMs = MIN_PROBE_BACKOFF_MS;
    for (const command of pending) {
      attempted.add(command.commandId);
      yield* threads.dispatch(command).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.network-recovery.dispatch-failed", {
            threadId: command.threadId,
            cause,
          }),
        ),
      );
    }
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("network-recovery", sweep());
  }),
);
