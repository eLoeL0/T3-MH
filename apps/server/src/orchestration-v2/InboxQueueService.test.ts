import { assert, describe, it } from "@effect/vitest";
import {
  applyInboxUpdate,
  inboxSummaryOf,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InboxPriority,
  type OrchestrationV2ThreadInboxUpdate,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings as ContractServerSettings,
} from "@t3tools/contracts/settings";
import { EventId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { INBOX_BRIEF_CONTEXT_KIND } from "@t3tools/shared/inbox";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as InboxQueueService from "./InboxQueueService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";

const NOW = "2026-10-30T09:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const PROJECT_A = ProjectId.make("project:inbox-a");
const PROJECT_B = ProjectId.make("project:inbox-b");
const PROJECT_DETACHED = ProjectId.make("project:inbox-detached");
const PROJECT_PLAIN = ProjectId.make("project:inbox-plain");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

type RunState = "running" | "completed";
interface Task {
  readonly thread: OrchestrationV2AppThread;
  readonly run: RunState | null;
}

const at = (offsetMs: number) => DateTime.makeUnsafe(NOW_MS + offsetMs);

function makeThread(
  name: string,
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread {
  const id = ThreadId.make(`thread:inbox:${name}`);
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: PROJECT_A,
    title: name,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: at(-60_000),
    updatedAt: at(-60_000),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

/** A task filed `filedMinutesAgo` minutes ago and still waiting for a slot. */
function heldTask(
  name: string,
  options: {
    readonly priority?: OrchestrationV2InboxPriority | null;
    readonly filedMinutesAgo?: number;
    readonly projectId?: ProjectId;
    readonly workspace?: "worktree" | "root";
    readonly startNow?: boolean;
    readonly run?: RunState | null;
    readonly thread?: Partial<OrchestrationV2AppThread>;
  } = {},
): Task {
  return {
    thread: makeThread(name, {
      projectId: options.projectId ?? PROJECT_A,
      inbox: {
        priority: options.priority ?? null,
        filedAt: DateTime.formatIso(at(-(options.filedMinutesAgo ?? 1) * 60_000)),
        hold: {
          text: `Do ${name}`,
          workspace: options.workspace ?? "root",
          ...(options.startNow === true ? { startNow: true } : {}),
        },
      },
      ...options.thread,
    }),
    run: options.run ?? null,
  };
}

/** A filed task that already left the queue and runs. */
function runningTask(name: string): Task {
  return {
    thread: makeThread(name, {
      inbox: { priority: null, filedAt: DateTime.formatIso(at(-3_600_000)), hold: null },
    }),
    run: "running",
  };
}

function shellOf(task: Task): OrchestrationV2ThreadShell {
  const { inbox, ...thread } = task.thread;
  const runId = task.run === null ? null : RunId.make(`run:${thread.id}`);
  return {
    ...thread,
    inbox: inboxSummaryOf(inbox),
    activeRunId: task.run === "running" ? runId : null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    linkedPullRequest: null,
    status: task.run === null ? "idle" : task.run,
    activityRunStatus: task.run === "running" ? "running" : null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: runId,
    latestRunRequestedAt: task.run === null ? null : at(0),
    latestRunStartedAt: task.run === null ? null : at(0),
    latestRunCompletedAt: task.run === "completed" ? at(0) : null,
    latestUserMessageAt: task.run === null ? null : at(0),
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozedAt: thread.snoozedAt ?? null,
    pinnedAt: null,
  };
}

function runEnded(threadId: ThreadId): OrchestrationV2DomainEvent {
  const runId = RunId.make(`run:${threadId}`);
  return {
    id: EventId.make(`event:${runId}:completed`),
    type: "run.updated",
    threadId,
    runId,
    occurredAt: at(0),
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId: null,
      activeAttemptId: null,
      status: "completed",
      requestedAt: at(0),
      startedAt: at(0),
      completedAt: at(0),
      checkpointId: null,
      contextHandoffId: null,
    },
  };
}

type InboxUpdateCommand = Extract<OrchestrationV2Command, { type: "thread.metadata.update" }>;

const makeHarness = Effect.fn("makeInboxQueueHarness")(function* (options: {
  readonly tasks: ReadonlyArray<Task>;
  readonly settings?: Partial<ContractServerSettings>;
  readonly failLaunch?: (input: ThreadLaunchService.ThreadLaunchInput) => boolean;
  /** The user's own message starts this thread after the pass read its snapshot. */
  readonly startsMidPass?: ThreadId;
}) {
  const tasks = yield* Ref.make(new Map(options.tasks.map((task) => [task.thread.id, task])));
  const settings = yield* Ref.make<ContractServerSettings>({
    ...DEFAULT_SERVER_SETTINGS,
    ...options.settings,
  });
  const settingsChanges = yield* PubSub.unbounded<ContractServerSettings>();
  const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const passes = yield* Queue.unbounded<void>();
  const launches = yield* Ref.make<ReadonlyArray<ThreadLaunchService.ThreadLaunchInput>>([]);
  const inboxCommands = yield* Ref.make<ReadonlyArray<InboxUpdateCommand>>([]);

  const updateTask = (threadId: ThreadId, update: (task: Task) => Task) =>
    Ref.update(tasks, (current) => {
      const next = new Map(current);
      next.set(threadId, update(current.get(threadId)!));
      return next;
    });
  const applyInbox = (threadId: ThreadId, inbox: OrchestrationV2ThreadInboxUpdate) =>
    updateTask(threadId, (task) => ({
      ...task,
      thread: { ...task.thread, inbox: applyInboxUpdate(task.thread.inbox, inbox) },
    }));
  const readTask = (threadId: ThreadId) =>
    Ref.get(tasks).pipe(Effect.map((current) => current.get(threadId)!));

  const serverSettings = ServerSettings.ServerSettingsService.of({
    start: Effect.void,
    ready: Effect.void,
    getSettings: Ref.get(settings),
    updateSettings: () => Effect.die("Unexpected settings update"),
    updateProjectMcpServer: () => Effect.die("Unexpected MCP server update"),
    updateProjectSettingsOverrides: () => Effect.die("Unexpected project settings update"),
    updateProviderInstance: () => Effect.die("Unexpected provider mutation"),
    withSettingsSnapshot: (use) => Ref.get(settings).pipe(Effect.flatMap(use)),
    streamChanges: Stream.fromPubSub(settingsChanges),
    subscribeChanges: PubSub.subscribe(settingsChanges).pipe(
      Effect.map((subscription) => Stream.fromSubscription(subscription)),
    ),
  });

  const layerDependencies = Layer.mergeAll(
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamDomainEvents: Stream.fromPubSub(domainEvents),
      getShellSnapshot: () =>
        Effect.gen(function* () {
          const threads = [...(yield* Ref.get(tasks)).values()]
            .filter((task) => task.thread.archivedAt === null)
            .map(shellOf);
          yield* Queue.offer(passes, undefined);
          if (options.startsMidPass !== undefined) {
            yield* updateTask(options.startsMidPass, (task) => ({ ...task, run: "running" }));
          }
          return { schemaVersion: 1, snapshotSequence: 0, threads, archivedThreads: [] };
        }),
      getThreadRecords: (threadId) =>
        readTask(threadId).pipe(
          Effect.map(
            (task) =>
              ({
                thread: task.thread,
                runs: task.run === null ? [] : [{ id: RunId.make(`run:${threadId}`) }],
              }) as never,
          ),
        ),
      getMessageCount: (threadId) =>
        readTask(threadId).pipe(Effect.map((task) => (task.run === null ? 0 : 1))),
      dispatch: (command) => {
        if (command.type !== "thread.metadata.update" || command.inbox === undefined) {
          return Effect.die(new Error(`Unexpected command: ${command.type}`));
        }
        return Ref.update(inboxCommands, (recorded) => [...recorded, command]).pipe(
          Effect.andThen(applyInbox(command.threadId, command.inbox)),
          Effect.as({ sequence: 1, storedEvents: [] }),
        );
      },
    }),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({
      launch: (input) =>
        Effect.gen(function* () {
          yield* Ref.update(launches, (recorded) => [...recorded, input]);
          if (options.failLaunch?.(input) === true) {
            return yield* new ThreadLaunchService.ThreadLaunchError({
              operation: "dispatch-message",
              commandId: input.commandId,
              projectId: input.projectId,
              threadId: input.threadId,
              cause: "The provider rejected the model.",
            });
          }
          yield* updateTask(input.threadId!, (task) => ({ ...task, run: "running" }));
          return { threadId: input.threadId!, projection: {} as never, resumed: false };
        }),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      getShell: (projectId) =>
        Effect.succeedSome({
          id: projectId,
          title: projectId,
          workspaceRoot: `/repo/${projectId}`,
          defaultModelSelection: null,
          scripts: [],
          createdAt: NOW,
          updatedAt: NOW,
        }),
    }),
    Layer.mock(GitWorkflow.GitWorkflowService)({
      localStatus: ({ cwd }) =>
        Effect.succeed({
          isRepo: cwd !== `/repo/${PROJECT_PLAIN}`,
          hasPrimaryRemote: false,
          isDefaultRef: true,
          refName: cwd === `/repo/${PROJECT_DETACHED}` ? null : "main",
          hasWorkingTreeChanges: false,
          workingTree: { files: [], insertions: 0, deletions: 0 },
        }),
    }),
    Layer.mock(GitVcsDriver.GitVcsDriver)({
      resolveCommit: () => Effect.succeed({ commitSha: "0123abcd" }),
    }),
    Layer.succeed(ServerSettings.ServerSettingsService, serverSettings),
  );

  const launchedIds = Ref.get(launches).pipe(
    Effect.map((recorded) => recorded.map((input) => input.threadId)),
  );

  return {
    launches,
    launchedIds,
    inboxCommands,
    readTask,
    /** Waits for the pass a trigger caused, then for every queued pass to finish. */
    awaitPass: Effect.fn("awaitInboxPass")(function* (
      service: InboxQueueService.InboxQueueService["Service"],
    ) {
      yield* Queue.take(passes);
      yield* service.drain;
    }),
    endRun: (threadId: ThreadId) =>
      updateTask(threadId, (task) => ({ ...task, run: "completed" })).pipe(
        Effect.andThen(PubSub.publish(domainEvents, runEnded(threadId))),
      ),
    /** What a client's `thread.metadata.update` does, with the event it emits. */
    userUpdate: (threadId: ThreadId, inbox: OrchestrationV2ThreadInboxUpdate) =>
      applyInbox(threadId, inbox).pipe(
        Effect.andThen(readTask(threadId)),
        Effect.flatMap((task) =>
          PubSub.publish(domainEvents, {
            id: EventId.make(`event:${threadId}:user-update`),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: at(0),
            payload: task.thread,
          }),
        ),
      ),
    layer: InboxQueueService.layer.pipe(Layer.provide(layerDependencies)),
  };
});

const withQueue = <A, E>(
  harness: Effect.Success<ReturnType<typeof makeHarness>>,
  body: (service: InboxQueueService.InboxQueueService["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const service = yield* InboxQueueService.InboxQueueService;
    yield* service.start();
    yield* harness.awaitPass(service);
    return yield* body(service);
  }).pipe(Effect.provide(harness.layer), Effect.scoped);

const id = (name: string) => ThreadId.make(`thread:inbox:${name}`);

describe("InboxQueueService", () => {
  it.effect("keeps filed tasks beyond the cap waiting", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const harness = yield* makeHarness({
        tasks: [
          heldTask("first", { filedMinutesAgo: 30 }),
          heldTask("second", { filedMinutesAgo: 20 }),
          heldTask("third", { filedMinutesAgo: 10 }),
        ],
        settings: { inboxMaxConcurrent: 2 },
      });
      yield* withQueue(harness, () =>
        Effect.gen(function* () {
          assert.deepEqual(yield* harness.launchedIds, [id("first"), id("second")]);
          assert.isNull((yield* harness.readTask(id("first"))).thread.inbox?.hold);
          assert.isNotNull((yield* harness.readTask(id("third"))).thread.inbox?.hold);
        }),
      );
    }),
  );

  it.effect("starts the next task by score when a run ends", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const harness = yield* makeHarness({
        tasks: [
          runningTask("busy"),
          heldTask("medium-new", { priority: "medium", filedMinutesAgo: 5 }),
          heldTask("medium-old", { priority: "medium", filedMinutesAgo: 50 }),
          heldTask("high", { priority: "high", filedMinutesAgo: 1 }),
          heldTask("ranked-low", { priority: "low", filedMinutesAgo: 1, projectId: PROJECT_B }),
        ],
        settings: { inboxMaxConcurrent: 1, inboxProjectOrder: [PROJECT_B] },
      });
      yield* withQueue(harness, (service) =>
        Effect.gen(function* () {
          assert.deepEqual(yield* harness.launchedIds, []);
          // Project order beats priority, priority beats age, and equal scores go oldest first.
          for (const [ending, next] of [
            ["busy", "ranked-low"],
            ["ranked-low", "high"],
            ["high", "medium-old"],
            ["medium-old", "medium-new"],
          ] as const) {
            yield* harness.endRun(id(ending));
            yield* harness.awaitPass(service);
            assert.equal((yield* harness.launchedIds).at(-1), id(next));
          }
          assert.lengthOf(yield* harness.launchedIds, 4);
        }),
      );
    }),
  );

  it.effect("starts Urgent and Start now tasks without a free slot", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const harness = yield* makeHarness({
        tasks: [
          runningTask("busy"),
          heldTask("normal", { priority: "high", filedMinutesAgo: 60 }),
          heldTask("urgent", { priority: "urgent" }),
          heldTask("start-now", { priority: "low", startNow: true }),
        ],
        settings: { inboxMaxConcurrent: 1 },
      });
      yield* withQueue(harness, () =>
        Effect.gen(function* () {
          assert.deepEqual(yield* harness.launchedIds, [id("urgent"), id("start-now")]);
          assert.isNotNull((yield* harness.readTask(id("normal"))).thread.inbox?.hold);
        }),
      );
    }),
  );

  it.effect("records a failed start once and retries only after the user clears it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const attempts = { failing: true };
      const harness = yield* makeHarness({
        tasks: [heldTask("flaky")],
        failLaunch: () => attempts.failing,
      });
      yield* withQueue(harness, (service) =>
        Effect.gen(function* () {
          const failed = (yield* harness.readTask(id("flaky"))).thread.inbox?.hold;
          assert.equal(failed?.error, "The provider rejected the model. (dispatch message)");
          assert.deepEqual(
            (yield* Ref.get(harness.inboxCommands)).map((command) => command.commandId),
            [`server:inbox-error:${id("flaky")}:0`],
          );

          yield* TestClock.adjust("30 seconds");
          yield* harness.awaitPass(service);
          assert.lengthOf(yield* Ref.get(harness.launches), 1);

          attempts.failing = false;
          yield* harness.userUpdate(id("flaky"), { holdError: null });
          yield* harness.awaitPass(service);
          assert.deepEqual(
            (yield* Ref.get(harness.launches)).map((input) => input.commandId),
            [`server:inbox-start:${id("flaky")}:0`, `server:inbox-start:${id("flaky")}:1`],
          );
          assert.isNull((yield* harness.readTask(id("flaky"))).thread.inbox?.hold);
        }),
      );
    }),
  );

  it.effect("clears the hold of a task that already runs without launching it again", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const harness = yield* makeHarness({
        tasks: [heldTask("typed-in", { run: "running" }), heldTask("typed-mid-pass")],
        startsMidPass: id("typed-mid-pass"),
      });
      yield* withQueue(harness, () =>
        Effect.gen(function* () {
          assert.deepEqual(yield* harness.launchedIds, []);
          assert.deepEqual(
            (yield* Ref.get(harness.inboxCommands)).map((command) => ({
              commandId: command.commandId as string,
              inbox: command.inbox,
            })),
            [
              { commandId: `server:inbox-started:${id("typed-in")}:0`, inbox: { hold: null } },
              {
                commandId: `server:inbox-started:${id("typed-mid-pass")}:0`,
                inbox: { hold: null },
              },
            ],
          );
        }),
      );
    }),
  );

  it.effect("never starts archived, settled, or snoozed tasks", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const harness = yield* makeHarness({
        tasks: [
          heldTask("archived", { thread: { archivedAt: at(-1_000) } }),
          heldTask("settled", { thread: { settledOverride: "settled", settledAt: at(-1_000) } }),
          heldTask("snoozed", { thread: { snoozedUntil: at(60_000), snoozedAt: at(-1_000) } }),
          heldTask("woke", { thread: { snoozedUntil: at(-1_000), snoozedAt: at(-60_000) } }),
        ],
        settings: { inboxMaxConcurrent: 5 },
      });
      yield* withQueue(harness, () =>
        Effect.gen(function* () {
          assert.deepEqual(yield* harness.launchedIds, [id("woke")]);
        }),
      );
    }),
  );

  it.effect("starts a task as its own thread, with the brief, in the resolved workspace", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const harness = yield* makeHarness({
        tasks: [
          heldTask("branch", { workspace: "worktree", filedMinutesAgo: 4 }),
          heldTask("detached", {
            workspace: "worktree",
            projectId: PROJECT_DETACHED,
            filedMinutesAgo: 3,
          }),
          heldTask("plain", {
            workspace: "worktree",
            projectId: PROJECT_PLAIN,
            filedMinutesAgo: 2,
          }),
          heldTask("root", { workspace: "root", filedMinutesAgo: 1 }),
        ],
        settings: {
          inboxMaxConcurrent: 4,
          projectSettingsOverrides: { [PROJECT_A]: { newWorktreesStartFromOrigin: true } },
        },
      });
      yield* withQueue(harness, () =>
        Effect.gen(function* () {
          const launches = yield* Ref.get(harness.launches);
          assert.deepEqual(
            launches.map((input) => input.workspaceStrategy),
            [
              { type: "worktree", baseRef: "main", startFromOrigin: true },
              { type: "worktree", baseRef: "0123abcd", startFromOrigin: false },
              { type: "root" },
              { type: "root" },
            ],
          );
          const first = launches[0]!;
          assert.equal(first.reuseExistingThread, true);
          assert.equal(first.title, "branch");
          assert.equal(first.createdBy, "user");
          assert.equal(first.creationSource, "web");
          assert.isTrue(first.initialMessage?.text.startsWith("Do branch"));
          assert.equal(first.initialMessage?.context?.records[0]?.kind, INBOX_BRIEF_CONTEXT_KIND);
          assert.deepEqual(first.initialMessage?.attachments, []);
          const madeFrom = launches.map((input) =>
            JSON.stringify(input.initialMessage?.context).includes("Your worktree was made from"),
          );
          assert.deepEqual(madeFrom, [true, false, false, false]);
          assert.include(
            JSON.stringify(first.initialMessage?.context),
            "Your worktree was made from `main`.",
          );
        }),
      );
    }),
  );
});
