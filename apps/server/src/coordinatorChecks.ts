import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { CHECKER_WORKFLOW } from "@t3tools/contracts/coordinatorMap";
import type {
  CoordinatorCheck,
  CoordinatorDecision,
  CoordinatorNotes as Notebook,
} from "@t3tools/contracts/coordinatorNotes";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { toJsonSchemaObject } from "@t3tools/provider-core/server/textGenerationUtils";
import {
  type Care,
  careOf,
  CHECK_ROUNDS,
  type ChangedFile,
  type CheckCase,
  CheckReading,
  checkPrompt,
  faultsMessage,
  goOnMessage,
  isFinished,
  judgeCheck,
} from "@t3tools/shared/coordinatorCheck";
import { isOpenCheck, withCheck, withDecision } from "@t3tools/shared/coordinatorNotes";
import { agentReportWaitsOnWork, parseAgentReport } from "@t3tools/shared/inbox";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { createModelSelection } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import {
  isOrder,
  isOutOfReach,
  isPutAway,
  openAskOf,
  plainWords,
  standsStill,
  userWordsIn,
} from "./coordinatorAskInput.ts";
import * as CoordinatorChat from "./coordinatorChat.ts";
import * as CoordinatorNotes from "./coordinatorNotes.ts";
import * as CoordinatorSessions from "./coordinatorSessions.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "./orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "./provider/ProviderInstanceRegistry.ts";
import { forkParked } from "./serverActivation.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";

const CHECKS_AT_ONCE = 2;
const ONE_CHECK_TAKES = Duration.minutes(45);
/** A checker can end its turn while a test still runs, and hand in the result when that wakes it. */
const LATE_RESULT_TAKES = Duration.minutes(10);
const DAY = Duration.hours(24);
const MOST_PICTURES = 3;
const PICTURE = /\.(?:png|jpe?g|webp)$/i;
/** evals/coordinator-asks measured the same for reading: more effort only where a miss is dear. */
const EFFORT: Record<Care, string> = { quick: "low", normal: "high", strict: "xhigh" };

/** A session starts or ends a turn, or the user takes it back into their list. */
const LOOK_AFTER: ReadonlySet<string> = new Set([
  "run.created",
  "run.updated",
  "thread.unsnoozed",
  "thread.unignored",
]);

const CHECKER = "check:";
const STOPPED = "The check was stopped before it had a result.";
const ASKS_FIRST = "It has a question for you first.";
const NO_RESULT = "The checker stopped without a result.";
const TOO_LONG = "The check took too long.";
const NEEDS_YOU = "The checker needed a permission that only you can give.";
const TOUCHED = "Files changed during the check, so its result does not count.";
const NOT_SENT = "It found faults, but they did not get through to the session.";

/** Has finished work checked by an agent that never saw the chat, and sends its faults back. */
export class CoordinatorChecks extends Context.Service<
  CoordinatorChecks,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Brings the notebook in line with what the session did last. */
    readonly look: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/coordinatorChecks") {}

export interface CoordinatorChecksOptions {
  readonly environmentId: EnvironmentId;
  readonly threads: Pick<
    ThreadManagement.ThreadManagementService["Service"],
    | "sendToThread"
    | "waitForThread"
    | "interruptThread"
    | "hasUnsettledCheckpointCapture"
    | "streamReactorEvents"
  >;
  readonly launches: Pick<ThreadLaunch.ThreadLaunchService["Service"], "launch">;
  readonly projectTitle: (projectId: ProjectId) => Effect.Effect<string>;
  readonly isClaude: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>;
  /** Changes when somebody edits, commits or switches the branch in that folder. */
  readonly stateOf: (folder: string) => Effect.Effect<string>;
}

type Outcome =
  | { readonly type: "result"; readonly reading: CheckReading }
  | { readonly type: "lost" }
  | { readonly type: "stopped"; readonly why: string | null };

const LOST: Outcome = { type: "lost" };
const stopped = (why: string | null): Outcome => ({ type: "stopped", why });

const outputSchema = toJsonSchemaObject(CheckReading) as Readonly<Record<string, Schema.Json>>;
const decodeReading = Schema.decodeUnknownOption(CheckReading);

const checkOf = ({ checks }: Notebook, id: ThreadId) =>
  checks.find(({ threadId }) => threadId === id);

const startedToday = ({ checking }: Notebook, now: DateTime.Utc) => {
  const dayAgo = DateTime.formatIso(DateTime.subtractDuration(now, DAY));
  return checking.started.filter((at) => at > dayAgo);
};

export const make = Effect.fn("CoordinatorChecks.make")(function* (
  options: CoordinatorChecksOptions,
) {
  const { environmentId, threads, launches } = options;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const notebook = yield* CoordinatorNotes.CoordinatorNotesService;
  const random = yield* SecureRandom.SecureRandom;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const pictureRoot = path.join(stateDir, "coordinator-checks");

  const chat = CoordinatorChat.make(projections, threads);
  const sessions = yield* CoordinatorSessions.make(environmentId);
  const runner = yield* KeyedLock.makeRunner<string>();
  const nextPump = yield* FiberHandle.make<void, never>();
  /** The checkers that this process waits for. Another one in the notebook is from before a restart. */
  const inHand = new Set<ThreadId>();

  /** Only while nobody else wrote about this session. Says whether it did. */
  const update = (known: CoordinatorCheck, next: Partial<CoordinatorCheck>) =>
    notebook.modify((notes) =>
      notes.checks.includes(known)
        ? [true, withCheck(notes, { ...known, ...next })]
        : [false, notes],
    );

  const openTasksOf = Effect.fn("CoordinatorChecks.openTasksOf")(function* (
    threadId: ThreadId,
    runId: string,
  ) {
    const { plans } = yield* projections.getThreadRecords(threadId, ["plans"]);
    const list = plans.findLast(
      (plan) =>
        plan.kind === "todo_list" &&
        plan.status !== "superseded" &&
        (plan.reportedByRunId ?? plan.runId) === runId,
    );
    return list?.kind === "todo_list"
      ? list.steps.filter(({ status }) => status !== "completed").map(({ text }) => text)
      : [];
  });

  const changedSince = Effect.fn("CoordinatorChecks.changedSince")(function* (
    threadId: ThreadId,
    since: string,
  ) {
    const { checkpoints } = yield* projections.getThreadRecords(threadId, ["checkpoints"]);
    const files = new Map<string, ChangedFile>();
    for (const checkpoint of checkpoints) {
      const { status, runId, capturedAt } = checkpoint;
      if (status !== "ready" || runId === null || DateTime.formatIso(capturedAt) <= since) continue;
      for (const { path, additions, deletions } of checkpoint.files) {
        const before = files.get(path);
        files.set(path, {
          path,
          additions: additions + (before?.additions ?? 0),
          deletions: deletions + (before?.deletions ?? 0),
        });
      }
    }
    return Array.from(files.values());
  });

  const decide = (
    { id: threadId, projectId, title }: OrchestrationV2ThreadShell,
    decision: Pick<CoordinatorDecision, "id" | "at" | "asked" | "what" | "why" | "others"> & {
      readonly step: NonNullable<CoordinatorDecision["step"]>;
    },
  ): CoordinatorDecision => ({
    ...decision,
    threadId,
    projectId,
    title,
    by: "coordinator",
    changed: null,
  });

  const dropDecision = (id: string) =>
    notebook.modify((notes) => [
      undefined,
      { ...notes, decisions: notes.decisions.filter((decision) => decision.id !== id) },
    ]);

  /**
   * A session that stopped in the middle hears once per order what is still open. Until it runs
   * again, a server stop could have taken the message, so it goes out again.
   */
  const goOn = Effect.fn("CoordinatorChecks.goOn")(function* (
    shell: OrchestrationV2ThreadShell,
    report: string,
    since: string,
    endedAt: string,
  ) {
    const now = yield* DateTime.now;
    const { status } = parseAgentReport(report);
    const { taskProgress: tasks } = shell;
    const openTasks =
      tasks == null || tasks.done >= tasks.total || shell.latestRunId === null
        ? []
        : yield* openTasksOf(shell.id, shell.latestRunId);
    if (
      openTasks.length === 0 ||
      isPutAway(shell, now) ||
      // A card can wait for the user after its run, and a message would take it away.
      shell.pendingRuntimeRequest !== null ||
      openAskOf(shell, now) !== null ||
      status === "blocked" ||
      status === "decide" ||
      agentReportWaitsOnWork(report) ||
      shell.latestRunStopRequested === true ||
      (shell.runningSubagentCount ?? 0) > 0
    ) {
      return;
    }
    const id = `${shell.id}:go-on:${since}`;
    const decision = decide(shell, {
      id,
      at: DateTime.formatIso(now),
      asked: "It stopped, and its own list was not finished.",
      what: `Go on with what is left: ${openTasks.join(", ").slice(0, 200)}`,
      why: "It asked nothing, so nothing had to wait for you.",
      others: [{ label: "Leave it", happens: "The session stays where it is." }],
      step: "go-on",
    });
    const isOpen = yield* notebook.modify((notes) => {
      const known = notes.decisions.find((made) => made.id === id);
      if (known !== undefined) return [known.at >= endedAt, notes];
      return notes.checking.on ? [true, withDecision(notes, decision)] : [false, notes];
    });
    if (!isOpen) return;
    yield* chat
      .tell(shell, `coordinator-go-on:${id}`, goOnMessage(openTasks))
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("sending a session on failed", { threadId: shell.id, cause }).pipe(
            Effect.andThen(dropDecision(id)),
          ),
        ),
      );
  });

  const lookNow = Effect.fn("CoordinatorChecks.lookNow")(function* (threadId: ThreadId) {
    const notes = yield* notebook.get;
    const { on, from } = notes.checking;
    if (!on || from === null) return;
    const known = checkOf(notes, threadId);
    const shell = yield* sessions.shellOf(threadId);
    const runId = shell?.latestRunId;
    if (shell === null || runId == null || isOutOfReach(shell) || !standsStill(shell)) {
      if (known !== undefined && isOpenCheck(known)) {
        yield* update(known, { state: "unsure", summary: STOPPED });
      }
      return;
    }
    if (known?.runId === runId) {
      if (known.state !== "faults") return;
      const ready = yield* readiness(notes, known);
      return ready.type === "ready" ? yield* sendFaults(ready.shell, known) : undefined;
    }
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], { runIds: [runId] });
    const run = runs.find(({ id }) => id === runId);
    if (run?.completedAt == null || DateTime.formatIso(run.completedAt) <= from) return;
    const since = userWordsIn(yield* sessions.usersMessages(threadId), isOrder).last?.id ?? "";
    const isSameOrder = known?.since === since;
    // The user has the faults of the last round. Until they say something, no new round helps.
    if (known?.state === "stuck" && isSameOrder) {
      yield* update(known, { runId });
      return;
    }
    // The files of a run can still be on their way. It changes once more when they are known.
    const hasFiles =
      run.checkpointId !== null || !(yield* threads.hasUnsettledCheckpointCapture(threadId));
    // A good result covers all before it, and so does one that the user took as it is.
    const isOver = known?.state === "good" || known?.state === "accepted";
    const unchecked = isOver ? known.at : (known?.after ?? from);
    const after = unchecked > from ? unchecked : from;
    const isChanged = hasFiles && (yield* changedSince(threadId, after)).length > 0;
    if (isOver && hasFiles && !isChanged) {
      yield* update(known, { runId, at: DateTime.formatIso(yield* DateTime.now) });
    }
    const report = yield* sessions.lastReport(threadId, runId);
    if (!isFinished(report)) {
      if (known !== undefined && isOpenCheck(known)) {
        yield* update(known, { state: "unsure", summary: STOPPED });
      }
      return yield* goOn(shell, report, since, DateTime.formatIso(run.completedAt));
    }
    if (!isChanged) return;
    const goesOn = isSameOrder && !isOver;
    const check: CoordinatorCheck = {
      threadId,
      runId,
      since,
      after,
      goodFrom:
        known === undefined || known.state === "accepted" || after === from
          ? null
          : known.state === "good"
            ? (known.goodFrom ?? known.after)
            : known.goodFrom,
      round: !goesOn ? 1 : known.state === "faults" ? known.round + 1 : known.round,
      state: "waiting",
      checkerId: null,
      at: DateTime.formatIso(yield* DateTime.now),
      summary: "",
      proof: [],
      pictures: [],
      faults: [],
      earlier: !goesOn
        ? []
        : known.state === "faults"
          ? [...known.earlier, { summary: known.summary, faults: known.faults }]
          : known.earlier,
    };
    yield* notebook.modify((now) => [
      undefined,
      now.checking.on && checkOf(now, threadId) === known ? withCheck(now, check) : now,
    ]);
  });

  /** Whether the work still stands there as it did, and nothing else comes first. */
  const readiness = Effect.fn("CoordinatorChecks.readiness")(function* (
    notes: Notebook,
    { threadId, runId }: CoordinatorCheck,
  ) {
    const shell = yield* sessions.shellOf(threadId);
    if (
      shell === null ||
      isOutOfReach(shell) ||
      !standsStill(shell) ||
      shell.latestRunId !== runId
    ) {
      return { type: "over", why: STOPPED } as const;
    }
    const now = yield* DateTime.now;
    if (isPutAway(shell, now)) {
      const { snoozedUntil: until } = shell;
      // An old snooze stays on the session, and a wait until then would start over at once.
      const at = until != null && DateTime.isGreaterThan(until, now) ? until : null;
      return { type: "later", at } as const;
    }
    const open = notes.reads ? openAskOf(shell, now) : null;
    const ask = open && notes.asks.find((a) => a.threadId === threadId && a.askId === open.askId);
    // The coordinator may answer it, and then the session goes on.
    if (ask === undefined || ask?.state === "reading") return { type: "later", at: null } as const;
    // A request goes away as soon as the session gets a message. The question of finished work, such
    // as "merge it?", waits instead: the user answers it better with the result beside it.
    return shell.pendingRuntimeRequest !== null
      ? ({ type: "over", why: ASKS_FIRST } as const)
      : ({ type: "ready", shell } as const);
  });

  const caseOf = Effect.fn("CoordinatorChecks.caseOf")(function* (
    shell: OrchestrationV2ThreadShell,
    check: CoordinatorCheck,
    pictureFolder: string,
  ) {
    const { threadId, runId, earlier } = check;
    const notes = yield* notebook.get;
    const messages = yield* sessions.usersMessages(threadId);
    const { words } = userWordsIn(messages, isOrder);
    return {
      project: yield* options.projectTitle(shell.projectId),
      session: shell.title,
      purpose: notes.purposes[threadId] ?? null,
      // Another agent started it, so its order is the only word that says what the session is for.
      userWords: words.length > 0 ? words : messages.slice(0, 1).map(plainWords),
      rules: notes.rules.filter(({ off }) => !off).map(({ text }) => text),
      report: yield* sessions.lastReport(threadId, runId),
      files: yield* changedSince(threadId, check.after),
      openTasks: yield* openTasksOf(threadId, runId),
      earlier,
      pictureFolder,
    } satisfies CheckCase;
  });

  const modelFor = Effect.fn("CoordinatorChecks.modelFor")(function* (care: Care) {
    const chosen = yield* chat.model;
    return (yield* options.isClaude(chosen.instanceId))
      ? createModelSelection(chosen.instanceId, chosen.model, [
          { id: "effort", value: EFFORT[care] },
        ])
      : chosen;
  });

  const picturesOf = (checkerId: ThreadId) =>
    path.join(pictureRoot, checkerId.slice(CHECKER.length));

  /** The same check starts only one checker, so a server start finds the old one here. */
  const askChecker = Effect.fn("CoordinatorChecks.askChecker")(function* (
    shell: OrchestrationV2ThreadShell,
    check: CoordinatorCheck,
    checkerId: ThreadId,
  ) {
    const { projectId, worktreePath } = shell;
    const pictureFolder = picturesOf(checkerId);
    yield* fs.makeDirectory(pictureFolder, { recursive: true });
    const work = yield* caseOf(shell, check, pictureFolder);
    const messageId = MessageId.make(checkerId);
    const launched = yield* launches.launch({
      commandId: CommandId.make(`server:${checkerId}`),
      threadId: checkerId,
      projectId,
      title: `Check: ${shell.title}`,
      titleRenamed: true,
      modelSelection: yield* modelFor(careOf(work.files)),
      runtimeMode: shell.runtimeMode,
      interactionMode: "default",
      workspaceStrategy:
        worktreePath === null ? { type: "root" } : { type: "existing_worktree", worktreePath },
      initialMessage: { messageId, text: checkPrompt(work), attachments: [], outputSchema },
      createdBy: "system",
      creationSource: "server",
      launchedFrom: { threadId: shell.id, title: shell.title },
      workflowRun: {
        environmentId,
        runId: checkerId,
        workflow: CHECKER_WORKFLOW,
        step: `round ${check.round}`,
      },
    });
    const run = launched.projection.runs.find(({ userMessageId }) => userMessageId === messageId);
    if (run === undefined) return LOST;
    const wait = { projectId, threadId: checkerId, runId: run.id };
    let ended = (yield* threads.waitForThread({
      ...wait,
      timeoutMs: Duration.toMillis(ONE_CHECK_TAKES),
    })).run;
    if (ended?.status === "completed" && ended.output === undefined) {
      ended = (yield* threads.waitForThread({
        ...wait,
        untilOutput: true,
        timeoutMs: Duration.toMillis(LATE_RESULT_TAKES),
      })).run;
    }
    return Option.match(decodeReading(ended?.output?.value), {
      onNone: () => LOST,
      onSome: (reading): Outcome => ({ type: "result", reading }),
    });
  });

  /** Nobody waits for this checker any more, or nobody can help it. */
  const endsEarly = (check: CoordinatorCheck, checkerId: ThreadId): Effect.Effect<Outcome> =>
    notebook.subscribe().pipe(
      Stream.filter(({ checks }) => !checks.includes(check)),
      Stream.map((): string | null => null),
      Stream.merge(
        threads.streamReactorEvents("lifecycle").pipe(
          Stream.filter(
            (event) =>
              event.type === "runtime-request.updated" &&
              event.threadId === checkerId &&
              event.payload.status === "pending",
          ),
          Stream.map(() => NEEDS_YOU),
          Stream.catchCause(() => Stream.never),
        ),
      ),
      Stream.runHead,
      Effect.map((why) => stopped(Option.getOrNull(why))),
    );

  const stopChecker = (projectId: ProjectId, checkerId: ThreadId) =>
    random.uuidV4().pipe(
      Effect.flatMap((id) =>
        threads.interruptThread({
          projectId,
          threadId: checkerId,
          commandId: CommandId.make(`server:stop-check:${id}`),
          reason: "The coordinator does not need this check any more",
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("stopping a checker failed", { threadId: checkerId, cause }),
      ),
    );

  const picturesIn = Effect.fn("CoordinatorChecks.picturesIn")(function* (
    checkerId: ThreadId,
    said: ReadonlyArray<string>,
  ) {
    const folder = `${picturesOf(checkerId)}${path.sep}`;
    const real = yield* Effect.filter(
      said.map((picture) => path.resolve(folder, picture)),
      (picture) =>
        picture.startsWith(folder) && PICTURE.test(picture)
          ? fs.exists(picture).pipe(Effect.orElseSucceed(() => false))
          : Effect.succeed(false),
    );
    return real.slice(0, MOST_PICTURES);
  });

  const faultsDecisionId = ({ threadId, checkerId }: CoordinatorCheck) =>
    `${threadId}:faults:${checkerId}`;

  /** The same faults arrive only once, so this can run again until the session goes on. */
  const sendFaults = (shell: OrchestrationV2ThreadShell, check: CoordinatorCheck) =>
    chat.tell(shell, `coordinator-${check.checkerId}`, faultsMessage(check.faults)).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("sending faults to a session failed", {
          threadId: shell.id,
          cause,
        }).pipe(
          Effect.andThen(dropDecision(faultsDecisionId(check))),
          Effect.andThen(update(check, { state: "unsure", summary: NOT_SENT })),
        ),
      ),
    );

  /** The faults and the decision to send them back stand in the notebook before the message goes. */
  const sendBack = Effect.fn("CoordinatorChecks.sendBack")(function* (
    shell: OrchestrationV2ThreadShell,
    check: CoordinatorCheck,
    result: Pick<CoordinatorCheck, "summary" | "proof" | "pictures" | "faults" | "at">,
  ) {
    const { faults, at } = result;
    const count = `${faults.length} ${faults.length === 1 ? "fault" : "faults"}`;
    const decision = decide(shell, {
      id: faultsDecisionId(check),
      at,
      asked: `A checker found ${count} in the finished work.`,
      what: `Mend ${faults.length === 1 ? "it" : "them"}: ${faults.map(({ what }) => what).join(" ")}`,
      why: `Round ${check.round} of ${CHECK_ROUNDS}. After that you decide.`,
      others: [{ label: "Leave it as it is", happens: "The faults stay in the result." }],
      step: "faults",
    });
    const sent: CoordinatorCheck = { ...check, ...result, state: "faults" };
    const isMine = yield* notebook.modify((notes) =>
      notes.checks.includes(check)
        ? [true, withDecision(withCheck(notes, sent), decision)]
        : [false, notes],
    );
    if (isMine) yield* sendFaults(shell, sent);
  });

  const settle = Effect.fn("CoordinatorChecks.settle")(function* (
    check: CoordinatorCheck,
    checkerId: ThreadId,
    outcome: Outcome,
    isResumed: boolean,
  ) {
    const at = DateTime.formatIso(yield* DateTime.now);
    if (outcome.type === "stopped") {
      if (outcome.why !== null) yield* update(check, { state: "unsure", summary: outcome.why, at });
      return;
    }
    if (outcome.type === "lost") {
      yield* update(
        check,
        isResumed
          ? { state: "waiting", checkerId: null }
          : { state: "unsure", summary: NO_RESULT, at },
      );
      return;
    }
    const shell = yield* sessions.shellOf(check.threadId);
    if (
      shell === null ||
      isOutOfReach(shell) ||
      !standsStill(shell) ||
      shell.latestRunId !== check.runId
    ) {
      yield* update(check, { state: "unsure", summary: STOPPED, at });
      return;
    }
    const { state, ...said } = judgeCheck(outcome.reading);
    const result = {
      ...said,
      pictures: yield* picturesIn(checkerId, outcome.reading.pictures),
      at,
    };
    if (state === "faults" && check.round < CHECK_ROUNDS) {
      const ready = yield* readiness(yield* notebook.get, check);
      if (ready.type === "ready") return yield* sendBack(ready.shell, check, result);
      yield* update(
        check,
        ready.type === "over"
          ? { state: "unsure", summary: ready.why, at }
          : { state: "waiting", checkerId: null },
      );
      return;
    }
    yield* update(check, { ...result, state: state === "faults" ? "stuck" : state });
  }, Effect.uninterruptible);

  const runCheck = Effect.fn("CoordinatorChecks.runCheck")(function* (
    check: CoordinatorCheck,
    checkerId: ThreadId,
    isResumed: boolean,
  ) {
    const shell = yield* projections.getThreadShell(check.threadId);
    if (shell === null) return yield* settle(check, checkerId, LOST, false);
    // In the project's own folder others work too, so a change there says nothing.
    const folder = isResumed ? null : shell.worktreePath;
    const before = folder === null ? "" : yield* options.stateOf(folder);
    const outcome = yield* askChecker(shell, check, checkerId).pipe(
      Effect.timeoutOption(ONE_CHECK_TAKES),
      Effect.map(Option.getOrElse(() => stopped(TOO_LONG))),
      Effect.catchCause((cause) =>
        Effect.logWarning("checking the work of a session failed", {
          threadId: check.threadId,
          cause,
        }).pipe(Effect.as(LOST)),
      ),
      Effect.raceFirst(endsEarly(check, checkerId)),
    );
    if (outcome.type === "stopped") yield* stopChecker(shell.projectId, checkerId);
    const isTouched =
      outcome.type === "result" && folder !== null && (yield* options.stateOf(folder)) !== before;
    yield* settle(check, checkerId, isTouched ? stopped(TOUCHED) : outcome, isResumed);
  });

  const begin = (check: CoordinatorCheck, checkerId: ThreadId, isResumed: boolean) => {
    inHand.add(checkerId);
    return runner.run(
      checkerId,
      runCheck(check, checkerId, isResumed).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("ending a check failed", { threadId: check.threadId, cause }).pipe(
            Effect.andThen(update(check, { state: "unsure", summary: NO_RESULT })),
            Effect.ignore({ log: true }),
          ),
        ),
        Effect.andThen(Effect.sync(() => inHand.delete(checkerId))),
        Effect.andThen(Effect.suspend(() => pump)),
      ),
    );
  };

  /** False when all checkers are busy, so that the next one in the row does not overtake this one. */
  const claim = Effect.fn("CoordinatorChecks.claim")(function* (waiting: CoordinatorCheck) {
    const now = yield* DateTime.now;
    const at = DateTime.formatIso(now);
    const checkerId = ThreadId.make(`${CHECKER}${yield* random.uuidV4()}`);
    const check: CoordinatorCheck = { ...waiting, state: "checking", checkerId, at };
    const claimed = yield* notebook.modify((notes) => {
      if (notes.checks.filter(({ state }) => state === "checking").length >= CHECKS_AT_ONCE) {
        return ["full", notes];
      }
      if (!notes.checking.on || !notes.checks.includes(waiting)) return ["gone", notes];
      const started = startedToday(notes, now);
      if (started.length >= notes.checking.perDay) {
        return [
          "held",
          waiting.state === "held" ? notes : withCheck(notes, { ...waiting, state: "held" }),
        ];
      }
      const checking = { ...notes.checking, started: [...started, at] };
      return ["mine", withCheck({ ...notes, checking }, check)];
    });
    if (claimed === "mine") yield* begin(check, checkerId, false);
    return claimed !== "full";
  });

  const pumpNow = Effect.fn("CoordinatorChecks.pump")(function* () {
    const { checks } = yield* notebook.get;
    const again: Array<DateTime.Utc> = [];
    for (const check of checks) {
      if (check.state === "checking" && check.checkerId !== null && !inHand.has(check.checkerId)) {
        yield* begin(check, check.checkerId, true);
      }
      if (check.state !== "waiting" && check.state !== "held") continue;
      const ready = yield* readiness(yield* notebook.get, check);
      if (ready.type === "over") yield* update(check, { state: "unsure", summary: ready.why });
      if (ready.type === "later" && ready.at !== null) again.push(ready.at);
      if (ready.type === "ready" && !(yield* claim(check))) break;
    }
    const notes = yield* notebook.get;
    const now = yield* DateTime.now;
    const started = startedToday(notes, now);
    const next = started[started.length - notes.checking.perDay];
    if (next !== undefined && notes.checks.some(({ state }) => state === "held")) {
      again.push(DateTime.addDuration(DateTime.makeUnsafe(next), DAY));
    }
    if (again.length === 0) return yield* FiberHandle.clear(nextPump);
    yield* FiberHandle.run(
      nextPump,
      Effect.sleep(DateTime.distance(now, again.reduce(DateTime.min))).pipe(
        Effect.andThen(Effect.suspend(() => pump)),
      ),
    );
  });

  /** Starts the checks that wait, as far as there is room. */
  const pump: Effect.Effect<void> = Effect.suspend(() =>
    runner.run(
      "pump",
      pumpNow().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("starting the next check failed", { cause }),
        ),
      ),
    ),
  );

  const look: CoordinatorChecks["Service"]["look"] = Effect.fn("CoordinatorChecks.look")(
    function* (threadId) {
      yield* runner.run(
        threadId,
        lookNow(threadId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("looking at finished work for the coordinator failed", {
              threadId,
              cause,
            }),
          ),
          Effect.andThen(pump),
        ),
      );
    },
  );

  const lookAtAll = Effect.gen(function* () {
    const open = (yield* notebook.get).checks.filter(isOpenCheck).map(({ threadId }) => threadId);
    yield* Effect.forEach(new Set([...(yield* sessions.members), ...open]), look, {
      discard: true,
    });
  });

  const dropOldPictures = Effect.gen(function* () {
    if (!(yield* fs.exists(pictureRoot))) return;
    const { checks } = yield* notebook.get;
    const kept = new Set(checks.map(({ checkerId }) => checkerId));
    for (const name of yield* fs.readDirectory(pictureRoot)) {
      if (!kept.has(ThreadId.make(`${CHECKER}${name}`))) {
        yield* fs.remove(path.join(pictureRoot, name), { recursive: true });
      }
    }
  });

  const start: CoordinatorChecks["Service"]["start"] = Effect.fn("CoordinatorChecks.start")(
    function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      // Work that was finished before this server knew checks stays as it is.
      yield* notebook
        .modify((notes) => [
          undefined,
          notes.checking.from === null
            ? { ...notes, checking: { ...notes.checking, from: now } }
            : notes,
        ])
        .pipe(Effect.ignore({ log: true }));
      yield* dropOldPictures.pipe(Effect.ignore({ log: true }));
      yield* forkParked(
        threads.streamReactorEvents("lifecycle").pipe(
          Stream.filter(({ type }) => LOOK_AFTER.has(type)),
          Stream.runForEach(({ threadId }) => look(threadId)),
          Effect.catchCause((cause) =>
            Effect.logWarning("watching the sessions for finished work ended", { cause }),
          ),
        ),
      );
      yield* sessions.onChange(lookAtAll, look);
      yield* forkParked(notebook.subscribe().pipe(Stream.runForEach(() => pump)));
    },
  );

  return CoordinatorChecks.of({ start, look });
});

/** New files stay out: a test that the checker runs can leave some behind. */
export const makeStateOf = (vcs: VcsProcess.VcsProcess["Service"]) => (folder: string) => {
  const git = (...args: ReadonlyArray<string>) =>
    vcs
      .run({
        operation: "CoordinatorChecks.git",
        command: "git",
        args: ["--no-optional-locks", ...VcsProcess.WORKSPACE_GIT_HARDENED_CONFIG_ARGS, ...args],
        cwd: folder,
        allowNonZeroExit: true,
      })
      .pipe(Effect.map(({ stdout }) => stdout));
  return Effect.all([
    git("rev-parse", "HEAD"),
    git("symbolic-ref", "--quiet", "HEAD"),
    // The words of a long diff are cut off, its numbers are not.
    git("diff", "HEAD", "--numstat"),
    git("diff", "HEAD", "--no-ext-diff", "--unified=0"),
  ]).pipe(
    Effect.map((parts) => parts.join("\n")),
    Effect.orElseSucceed(() => ""),
  );
};

export const layer = Layer.effect(
  CoordinatorChecks,
  Effect.gen(function* () {
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const vcs = yield* VcsProcess.VcsProcess;
    return yield* make({
      environmentId: yield* environment.getEnvironmentId,
      threads: yield* ThreadManagement.ThreadManagementService,
      launches: yield* ThreadLaunch.ThreadLaunchService,
      projectTitle: Effect.fn("CoordinatorChecks.projectTitle")(function* (projectId) {
        const project = yield* projects.get(projectId).pipe(Effect.orElseSucceed(Option.none));
        return Option.isSome(project) ? project.value.title : "";
      }),
      isClaude: Effect.fn("CoordinatorChecks.isClaude")(function* (instanceId) {
        return (yield* providers.getInstance(instanceId))?.driverKind === CoordinatorChat.CLAUDE;
      }),
      stateOf: makeStateOf(vcs),
    });
  }),
);
