import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, ProviderSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ClaudeAccountWatcher from "./ClaudeAccountWatcher.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const instanceId = ProviderInstanceId.make("claudeAgent");
const threadId = ThreadId.make("thread-account-switch");
const runId = RunId.make("run-account-switch");
const epoch = DateTime.makeUnsafe(0);
const resetAt = "1970-01-01T05:00:00.000Z";

const limitedThread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
  id: threadId,
  providerInstanceId: instanceId,
  status: "failed",
  lastErrorClass: "usage_limit",
  latestRunId: runId,
  usageLimitResetAt: resetAt,
  archivedAt: null,
  settledOverride: null,
  pendingRuntimeRequest: null,
  latestRunCompletedAt: epoch,
  updatedAt: epoch,
  limitRecovery: null,
  snoozedUntil: null,
};
const limitedRun = { id: runId, requestedAt: epoch, startedAt: epoch };
const accountSwitch: ClaudeAccountWatcher.AccountSwitch = {
  instanceId,
  switchedAt: DateTime.makeUnsafe(60_000),
  key: "switch",
};
const resumeInput = {
  thread: limitedThread,
  threadInstanceId: instanceId,
  run: limitedRun,
  accountSwitch,
  nowMs: 60_000,
};

const expectedResume = {
  type: "message.dispatch",
  commandId: CommandId.make("account-resume:switch:run-account-switch"),
  threadId,
  manualContinuationOfRunId: runId,
  text: "Continue where you left off.",
  dispatchMode: { type: "start_immediately" },
} as const;

it("resumes a limited thread with no limit-recovery record", () => {
  const command = ClaudeAccountWatcher.accountSwitchResumeCommand(resumeInput);
  assert.deepInclude(command, expectedResume);
});

it("resumes a limited thread that opted into auto-resume", () => {
  const command = ClaudeAccountWatcher.accountSwitchResumeCommand({
    ...resumeInput,
    thread: { ...limitedThread, limitRecovery: { runId, resetAt, autoResume: true } },
  });
  assert.deepInclude(command, expectedResume);
});

it("leaves threads alone when opted out, snoozed, after the reset, or started after the switch", () => {
  const skipped = [
    {
      ...resumeInput,
      thread: { ...limitedThread, limitRecovery: { runId, resetAt, autoResume: false } },
    },
    {
      ...resumeInput,
      thread: { ...limitedThread, snoozedUntil: DateTime.makeUnsafe(Date.parse(resetAt)) },
    },
    { ...resumeInput, nowMs: Date.parse(resetAt) },
    { ...resumeInput, run: { ...limitedRun, startedAt: DateTime.makeUnsafe(120_000) } },
    { ...resumeInput, threadInstanceId: ProviderInstanceId.make("claudeWork") },
  ];
  for (const input of skipped) {
    assert.isNull(ClaudeAccountWatcher.accountSwitchResumeCommand(input));
  }
});

const writeAccount = (file: string, accountUuid: string, startups: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(
      file,
      JSON.stringify({
        numStartups: startups,
        oauthAccount: { accountUuid, organizationUuid: "org", emailAddress: `${accountUuid}@x` },
      }),
    );
  });

it.effect("acts only when the signed-in account changes", () =>
  Effect.gen(function* () {
    const actions = yield* Ref.make<ReadonlyArray<string>>([]);
    const record = (action: string) => Ref.update(actions, (current) => [...current, action]);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(yield* fs.makeTempDirectoryScoped(), ".claude.json");
    const instance = {
      instanceId,
      accountConfigPath: file,
      invalidateCaches: record("invalidate"),
    };

    const watcher = yield* ClaudeAccountWatcher.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            refreshInstance: () => record("refresh").pipe(Effect.as([])),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            releaseInstanceWhenIdle: () => record("release"),
            isLive: () => Effect.succeed(false),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: (options) =>
              options.autoResume
                ? Effect.succeed([{ ...limitedThread, latestRunModel: "claude-opus-4-5" }])
                : Effect.die("account-switch resume must list unarmed threads"),
            getThreadRecords: () =>
              Effect.succeed({
                thread: { providerInstanceId: instanceId },
                runs: [limitedRun],
                providerSessions: [
                  { id: ProviderSessionId.make("session-old"), providerInstanceId: instanceId },
                ],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              record(`dispatch:${command.commandId}`).pipe(Effect.as({ sequence: 1 } as never)),
          }),
        ),
      ),
    );

    yield* writeAccount(file, "first", 1);
    yield* watcher.observe(instance);
    yield* writeAccount(file, "first", 2);
    yield* watcher.observe(instance);
    assert.deepEqual(yield* Ref.get(actions), []);

    yield* TestClock.adjust("1 minute");
    yield* writeAccount(file, "second", 3);
    yield* watcher.observe(instance);
    assert.deepEqual(yield* Ref.get(actions), [
      "invalidate",
      "refresh",
      "release",
      "dispatch:account-resume:claudeAgent:second:org:60000:run-account-switch",
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
