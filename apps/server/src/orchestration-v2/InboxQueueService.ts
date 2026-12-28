import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2InboxWorkspace,
  OrchestrationV2ThreadInboxUpdate,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import { compareInboxQueue, inboxBriefMessage, inboxScore } from "@t3tools/shared/inbox";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";

const HOLD_ERROR_MAX_CHARS = 300;
const ENDED_RUN_STATUSES: ReadonlyArray<string> = [
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
];

export class InboxQueueService extends Context.Service<
  InboxQueueService,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/InboxQueueService") {}

function queueSettingsKey(settings: ServerSettingsValue): string {
  return JSON.stringify([settings.inboxMaxConcurrent, settings.inboxProjectOrder]);
}

/** A held task waits only while nobody has put it away or asked it to wait. */
function isWaiting(thread: OrchestrationV2ThreadShell, nowMs: number): boolean {
  return (
    thread.inbox?.held === true &&
    thread.inbox.holdError === null &&
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    thread.settledOverride !== "settled" &&
    thread.settledAt === null &&
    (thread.snoozedUntil == null || DateTime.toEpochMillis(thread.snoozedUntil) <= nowMs)
  );
}

function causeText(cause: unknown): string | null {
  if (cause instanceof Error) return cause.message;
  return typeof cause === "string" ? cause : null;
}

function holdErrorText(error: Option.Option<{ readonly _tag: string; readonly message: string }>) {
  const text = Option.match(error, {
    onNone: () => "Start failed unexpectedly.",
    onSome: (failure) => {
      if (!ThreadLaunchService.isThreadLaunchError(failure)) return failure.message;
      const detail = causeText(failure.cause);
      const stage = failure.operation.replaceAll("-", " ");
      return detail === null ? `Start failed during ${stage}.` : `${detail} (${stage})`;
    },
  });
  return text.length > HOLD_ERROR_MAX_CHARS ? `${text.slice(0, HOLD_ERROR_MAX_CHARS - 1)}…` : text;
}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const gitWorkflow = yield* GitWorkflow.GitWorkflowService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  // Threads that hold a slot, so a run ending there wakes the queue without reading every run.
  let slotThreadIds = new Set<ThreadId>();
  let passQueued = false;

  const updateInbox = (
    threadId: ThreadId,
    commandId: string,
    inbox: OrchestrationV2ThreadInboxUpdate,
  ) =>
    orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(commandId),
      threadId,
      inbox,
    });

  const hasStarted = Effect.fn("InboxQueueService.hasStarted")(function* (threadId: ThreadId) {
    const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
    return runs.length > 0 || (yield* orchestrator.getMessageCount(threadId)) > 0;
  });

  const resolveWorkspace = Effect.fn("InboxQueueService.resolveWorkspace")(function* (
    thread: OrchestrationV2AppThread,
    workspace: OrchestrationV2InboxWorkspace,
  ) {
    const root = { workspaceStrategy: { type: "root" }, baseBranch: null } as const;
    if (workspace === "root") return root;
    const project = yield* projects.getShell(thread.projectId);
    // A missing project falls through to launch, which reports it on the task.
    if (Option.isNone(project)) return root;
    const cwd = project.value.workspaceRoot;
    const status = yield* gitWorkflow.localStatus({ cwd });
    if (!status.isRepo) return root;
    if (status.refName === null) {
      const head = yield* git.resolveCommit({ cwd, revision: "HEAD" });
      return {
        workspaceStrategy: { type: "worktree", baseRef: head.commitSha, startFromOrigin: false },
        baseBranch: null,
      } as const;
    }
    const settings = yield* settingsService.getSettings;
    return {
      workspaceStrategy: {
        type: "worktree",
        baseRef: status.refName,
        startFromOrigin: resolveProjectSettings(settings, thread.projectId).settings
          .newWorktreesStartFromOrigin,
      },
      baseBranch: status.refName,
    } as const;
  });

  /** Returns whether the task now holds a slot. */
  const startTask = Effect.fn("InboxQueueService.startTask")(function* (threadId: ThreadId) {
    const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
    const hold = thread.inbox?.hold;
    if (
      hold == null ||
      hold.error != null ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null
    ) {
      return false;
    }
    const attempt = hold.attempt ?? 0;
    const clearHold = updateInbox(threadId, `server:inbox-started:${threadId}:${attempt}`, {
      hold: null,
    });
    // The user may have typed into the empty thread, so the task already runs.
    if (yield* hasStarted(threadId)) {
      yield* clearHold;
      return true;
    }
    const launched = yield* resolveWorkspace(thread, hold.workspace).pipe(
      Effect.flatMap(({ workspaceStrategy, baseBranch }) => {
        const brief = inboxBriefMessage(hold.text, { baseBranch });
        return launcher.launch({
          commandId: CommandId.make(`server:inbox-start:${threadId}:${attempt}`),
          threadId,
          reuseExistingThread: true,
          projectId: thread.projectId,
          title: thread.title,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          workspaceStrategy,
          initialMessage: { text: brief.text, context: brief.context, attachments: [] },
          createdBy: thread.createdBy,
          creationSource: thread.creationSource,
        });
      }),
      Effect.exit,
    );
    if (Exit.isSuccess(launched) || (yield* hasStarted(threadId))) {
      yield* clearHold;
      return true;
    }
    if (Cause.hasInterruptsOnly(launched.cause)) return yield* Effect.interrupt;
    yield* Effect.logWarning("Inbox task failed to start", {
      threadId,
      attempt,
      cause: Cause.pretty(launched.cause),
    });
    // No retry until the user clears the error, which bumps the attempt and its command ids.
    yield* updateInbox(threadId, `server:inbox-error:${threadId}:${attempt}`, {
      holdError: holdErrorText(Cause.findErrorOption(launched.cause)),
    });
    return false;
  });

  const tryStart = (threadId: ThreadId) =>
    startTask(threadId).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("Inbox queue could not start a task", {
            threadId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(false)),
      ),
    );

  const pass = Effect.fn("InboxQueueService.pass")(function* () {
    passQueued = false;
    const settings = yield* settingsService.getSettings;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const { threads } = yield* orchestrator.getShellSnapshot({
      location: "active",
      inboxQueue: true,
    });
    // A held thread whose run already started still takes a slot.
    const running = threads.filter(
      (thread) => thread.inbox?.filedAt != null && thread.activityRunStatus != null,
    );
    slotThreadIds = new Set(running.map((thread) => thread.id));
    const waiting = threads.filter((thread) => isWaiting(thread, nowMs));
    for (const thread of waiting) {
      if (thread.latestRunId !== null || thread.latestUserMessageAt !== null) {
        yield* tryStart(thread.id);
      }
    }
    const line = waiting
      .filter((thread) => thread.latestRunId === null && thread.latestUserMessageAt === null)
      .map((thread) => ({
        thread,
        rank: {
          score: inboxScore(
            { projectId: thread.projectId, priority: thread.inbox?.priority },
            settings.inboxProjectOrder,
          ),
          urgent: thread.inbox?.priority === "urgent",
          at: Date.parse(thread.inbox?.filedAt ?? DateTime.formatIso(thread.createdAt)),
        },
      }))
      .toSorted((left, right) => compareInboxQueue(left.rank, right.rank));
    const bypassesCap = (entry: (typeof line)[number]) =>
      entry.rank.urgent || entry.thread.inbox?.startNow === true;
    let freeSlots = settings.inboxMaxConcurrent - running.length;
    // Urgent and Start now never wait, but they still take a slot from the tasks behind them.
    const ordered = [...line.filter(bypassesCap), ...line.filter((entry) => !bypassesCap(entry))];
    for (const entry of ordered) {
      if (!bypassesCap(entry) && freeSlots <= 0) break;
      if (yield* tryStart(entry.thread.id)) {
        freeSlots -= 1;
        slotThreadIds.add(entry.thread.id);
      }
    }
  });

  const worker = yield* makeDrainableWorker(() =>
    pass().pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) => Effect.logWarning("Inbox queue pass failed", { cause: Cause.pretty(cause) }),
      ),
    ),
  );
  // One pass at a time; triggers that arrive while a pass waits share it.
  const trigger = Effect.suspend(() => {
    if (passQueued) return Effect.void;
    passQueued = true;
    return worker.enqueue(undefined).pipe(Effect.asVoid);
  });

  const handleEvent = (event: OrchestrationV2DomainEvent) => {
    switch (event.type) {
      case "run.updated":
        return slotThreadIds.has(event.threadId) &&
          ENDED_RUN_STATUSES.includes(event.payload.status)
          ? trigger
          : Effect.void;
      case "thread.created":
      case "thread.metadata-updated":
      case "thread.archived":
      case "thread.unarchived":
      case "thread.deleted":
      case "thread.unsettled":
      case "thread.unsnoozed":
        return event.payload.inbox?.hold != null || slotThreadIds.has(event.threadId)
          ? trigger
          : Effect.void;
      default:
        return Effect.void;
    }
  };

  const start: InboxQueueService["Service"]["start"] = Effect.fn("InboxQueueService.start")(
    function* () {
      const settingsChanges = yield* settingsService.subscribeChanges;
      let lastSettings = queueSettingsKey(yield* settingsService.getSettings.pipe(Effect.orDie));
      yield* forkParked(
        Stream.runForEach(orchestrator.streamDomainEvents, handleEvent).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Inbox queue event stream failed", { cause }),
          ),
        ),
      );
      yield* forkParked(
        Stream.runForEach(settingsChanges, (settings) => {
          const key = queueSettingsKey(settings);
          if (key === lastSettings) return Effect.void;
          lastSettings = key;
          return trigger;
        }),
      );
      // The sweep also wakes snoozed tasks and recovers a trigger lost to a failed pass.
      yield* forkParked(trigger.pipe(Effect.repeat(Schedule.spaced("30 seconds")), Effect.asVoid));
    },
  );

  return InboxQueueService.of({ start, drain: worker.drain });
});

export const layer = Layer.effect(InboxQueueService, make);
