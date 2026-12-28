import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  orchestrationV2RunWorkStartedAt,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
// The candidate query compares reset and snooze times with `now`; this bound lists every armed thread.
const END_OF_TIME = DateTime.makeUnsafe("9999-12-31T23:59:59.999Z");

const ClaudeAccountConfig = Schema.Struct({
  oauthAccount: Schema.optional(
    Schema.Struct({
      accountUuid: Schema.optional(Schema.String),
      organizationUuid: Schema.optional(Schema.String),
      emailAddress: Schema.optional(Schema.String),
    }),
  ),
});
const decodeClaudeAccountConfig = Schema.decodeEffect(Schema.fromJsonString(ClaudeAccountConfig));

export interface AccountSwitch {
  readonly instanceId: ProviderInstanceId;
  readonly switchedAt: DateTime.Utc;
  readonly key: string;
}

export type WatchedClaudeInstance = Pick<
  ProviderInstance,
  "instanceId" | "accountConfigPath" | "invalidateCaches"
>;

export function accountSwitchResumeCommand(input: {
  readonly thread: ProjectionStore.ProjectionLimitRecoveryCandidate;
  readonly threadInstanceId: ProviderInstanceId;
  readonly run: Pick<OrchestrationV2Run, "id" | "workStartedAt" | "startedAt" | "requestedAt">;
  readonly accountSwitch: AccountSwitch;
  readonly nowMs: number;
}): OrchestrationV2Command | null {
  const { thread, run, accountSwitch, nowMs } = input;
  const recovery = thread.limitRecovery;
  const resetMs = thread.usageLimitResetAt ? Date.parse(thread.usageLimitResetAt) : Number.NaN;
  // A new account lifts the limit, so resume without the per-thread opt-in unless the user opted out.
  const optedOut =
    recovery?.runId === run.id &&
    recovery.resetAt === thread.usageLimitResetAt &&
    recovery.autoResume === false;
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    thread.latestRunId !== run.id ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null ||
    optedOut ||
    // A reset that already passed belongs to UsageLimitRecoveryWorker.
    !Number.isFinite(resetMs) ||
    resetMs <= nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs) ||
    input.threadInstanceId !== accountSwitch.instanceId ||
    !DateTime.isLessThan(orchestrationV2RunWorkStartedAt(run), accountSwitch.switchedAt)
  )
    return null;
  const identity = `${accountSwitch.key}:${run.id}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`account-resume:${identity}`),
    messageId: MessageId.make(`account-resume:${identity}`),
    threadId: thread.id,
    manualContinuationOfRunId: run.id,
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "server",
  };
}

export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const identities = yield* Ref.make(new Map<ProviderInstanceId, string>());
  const switches = yield* Ref.make(new Map<ProviderInstanceId, AccountSwitch>());

  const resumeThread = Effect.fn("ClaudeAccountWatcher.resumeThread")(function* (
    thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
    nowMs: number,
  ) {
    const records = yield* projections.getThreadRecords(thread.id, ["runs", "providerSessions"]);
    const accountSwitch = (yield* Ref.get(switches)).get(records.thread.providerInstanceId);
    const run = records.runs.find((candidate) => candidate.id === thread.latestRunId);
    if (accountSwitch === undefined || run === undefined) return;
    const command = accountSwitchResumeCommand({
      thread,
      threadInstanceId: records.thread.providerInstanceId,
      run,
      accountSwitch,
      nowMs,
    });
    if (command === null) return;
    // A process from before the switch still holds the old login until its turn ends.
    for (const session of records.providerSessions) {
      if (
        session.providerInstanceId === accountSwitch.instanceId &&
        (yield* sessions.isLive(session.id))
      )
        return;
    }
    yield* threads.dispatch(command);
  });

  const resume = Effect.fn("ClaudeAccountWatcher.resume")(function* () {
    if ((yield* Ref.get(switches)).size === 0) return;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now: END_OF_TIME,
      autoResume: true,
      snooze: false,
    });
    for (const thread of candidates) {
      yield* resumeThread(thread, nowMs).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.account-switch.resume-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
  });

  const observe = Effect.fn("ClaudeAccountWatcher.observe")(function* (
    instance: WatchedClaudeInstance,
  ) {
    if (instance.accountConfigPath === undefined) return;
    const read = yield* fileSystem
      .readFileString(instance.accountConfigPath)
      .pipe(Effect.flatMap(decodeClaudeAccountConfig), Effect.result);
    if (read._tag === "Failure") {
      // A half-written file must not look like a switch; keep the last identity.
      return yield* Effect.logWarning("orchestration-v2.account-switch.read-failed", {
        instanceId: instance.instanceId,
        cause: read.failure,
      });
    }
    const account = read.success.oauthAccount;
    if (account?.accountUuid === undefined) return;
    const identity = `${account.accountUuid}:${account.organizationUuid ?? ""}`;
    const previous = (yield* Ref.getAndUpdate(identities, (current) =>
      new Map(current).set(instance.instanceId, identity),
    )).get(instance.instanceId);
    // Claude Code rewrites this file often; only a new account or organization is a switch.
    if (previous === undefined || previous === identity) return;
    yield* Effect.logInfo("orchestration-v2.account-switch.detected", {
      instanceId: instance.instanceId,
      email: account.emailAddress,
    });
    yield* instance.invalidateCaches ?? Effect.void;
    yield* providers.refreshInstance(instance.instanceId);
    yield* sessions.releaseInstanceWhenIdle(instance.instanceId);
    const switchedAt = yield* DateTime.now;
    yield* Ref.update(switches, (current) =>
      new Map(current).set(instance.instanceId, {
        instanceId: instance.instanceId,
        switchedAt,
        key: `${instance.instanceId}:${identity}:${DateTime.toEpochMillis(switchedAt)}`,
      }),
    );
    yield* resume();
  });

  return { observe, resume };
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const watcher = yield* make;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const scheduler = yield* Scheduler.Scheduler;
    // A turn that was busy at the switch can hit the limit later, so every tick checks again.
    yield* scheduler.register("claude-account-resume", watcher.resume());

    // Watch the directory, because an atomic rename replaces the file a file watch holds.
    const watchAccount = (instance: ProviderInstance, accountConfigPath: string) =>
      Stream.make(undefined).pipe(
        Stream.concat(
          fileSystem.watch(path.dirname(accountConfigPath)).pipe(
            Stream.filter(
              (event) => path.basename(event.path) === path.basename(accountConfigPath),
            ),
            Stream.debounce(Duration.millis(200)),
          ),
        ),
        Stream.mapEffect(() =>
          watcher.observe(instance).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.account-switch.observe-failed", {
                instanceId: instance.instanceId,
                cause,
              }),
            ),
          ),
        ),
        Stream.ignore({ log: true }),
      );

    const changes = yield* instances.subscribeChanges;
    yield* Stream.make(undefined).pipe(
      Stream.concat(Stream.fromSubscription(changes)),
      Stream.mapEffect(() => instances.listInstances),
      Stream.switchMap((current) =>
        Stream.mergeAll(
          current.flatMap((instance) =>
            instance.driverKind === CLAUDE_DRIVER &&
            instance.enabled &&
            instance.accountConfigPath !== undefined
              ? [watchAccount(instance, instance.accountConfigPath)]
              : [],
          ),
          { concurrency: "unbounded" },
        ),
      ),
      Stream.runDrain,
      Effect.forkScoped,
    );
  }),
);
