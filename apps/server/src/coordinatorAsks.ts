import {
  CommandId,
  type EnvironmentId,
  type ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  CoordinatorAsk,
  CoordinatorDecision,
  CoordinatorNotes as Notebook,
} from "@t3tools/contracts/coordinatorNotes";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  answerWords,
  asksWhatNext,
  type AskAnswer,
  type AskOutcome,
  PurposeReading,
  purposePrompt,
  readAsk,
  type SessionAsk,
} from "@t3tools/shared/coordinatorAsk";
import { isFinished } from "@t3tools/shared/coordinatorCheck";
import {
  answeredByCoordinator,
  withAsk,
  withDecision,
  withStrictNote,
} from "@t3tools/shared/coordinatorNotes";
import {
  readCommand,
  strictOutcome,
  strictPrompt,
  StrictReading,
} from "@t3tools/shared/coordinatorStrict";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { createModelSelection } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import {
  formAnswers,
  isOutOfReach,
  type OpenAsk,
  openAskOf,
  picturesIn,
  plainWords,
  reportQuestion,
  userWordsIn,
} from "./coordinatorAskInput.ts";
import * as CoordinatorChat from "./coordinatorChat.ts";
import * as CoordinatorNotes from "./coordinatorNotes.ts";
import * as CoordinatorSessions from "./coordinatorSessions.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as MilestoneHub from "./milestones/MilestoneHub.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "./provider/ProviderInstanceRegistry.ts";
import { isUsersWord } from "./pushLock.ts";
import { forkParked } from "./serverActivation.ts";
import * as TextGeneration from "./textGeneration/TextGeneration.ts";

const READS_AT_ONCE = 2;
const ONE_QUESTION_TAKES = "5 minutes";
/** After that many answers without a word of the user, the user has to look again. */
const ANSWERS_IN_A_ROW = 3;
const EARLIER_ANSWERS = 12;
const MAX_WORDS = 300;

/** Reads what the sessions on the user's map ask, and answers what the user's words decide. */
export class CoordinatorAsks extends Context.Service<
  CoordinatorAsks,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Brings the notebook in line with what the session waits for now. */
    readonly look: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/coordinatorAsks") {}

export interface CoordinatorAsksOptions {
  readonly environmentId: EnvironmentId;
  readonly threads: Pick<
    ThreadManagement.ThreadManagementService["Service"],
    "dispatch" | "sendToThread"
  >;
  readonly textGeneration: Pick<
    TextGeneration.TextGeneration["Service"],
    "generateStructuredAnswer"
  >;
  readonly projectOf: (
    projectId: ProjectId,
  ) => Effect.Effect<{ readonly title: string; readonly folder: string }>;
  readonly isClaude: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>;
}

const isAsk = (threadId: ThreadId, askId: string) => (ask: CoordinatorAsk) =>
  ask.threadId === threadId && ask.askId === askId;

const isReading = ({ asks }: Notebook, threadId: ThreadId, askId: string) =>
  asks.find(isAsk(threadId, askId))?.state === "reading";

const withoutAsk = (notes: Notebook, threadId: ThreadId, askId: string): Notebook => ({
  ...notes,
  asks: notes.asks.filter((ask) => !isAsk(threadId, askId)(ask)),
});

const withDecisions = (notes: Notebook, made: ReadonlyArray<CoordinatorDecision>) =>
  made
    .filter(({ id }) => notes.decisions.every((known) => known.id !== id))
    .reduce(withDecision, notes);

export const make = Effect.fn("CoordinatorAsks.make")(function* (options: CoordinatorAsksOptions) {
  const { threads, textGeneration } = options;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const notebook = yield* CoordinatorNotes.CoordinatorNotesService;
  const hub = yield* MilestoneHub.MilestoneHub;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  // Empty, so that no project's instruction files change how a provider answers.
  const cwd = path.join(stateDir, "coordinator-reading");
  yield* fs.makeDirectory(cwd, { recursive: true }).pipe(Effect.ignore({ log: true }));

  const chat = CoordinatorChat.make(projections, threads);
  const sessions = yield* CoordinatorSessions.make(options.environmentId);
  const { usersMessages, lastReport } = sessions;
  const runner = yield* KeyedLock.makeRunner<string>();
  const slots = yield* Semaphore.make(READS_AT_ONCE);
  /** What this process reads. An ask in state `reading` that is not here is from before a restart. */
  const inHand = new Set<string>();
  /** What this process answered. The session can take a moment to go on. */
  const answered = new Set<string>();
  /** The user's newest message at the last try to find a purpose. */
  const purposeTried = new Map<ThreadId, string>();

  /** The session as the map holds it, and what it waits for. */
  const sessionNow = Effect.fn("CoordinatorAsks.sessionNow")(function* (threadId: ThreadId) {
    const shell = yield* sessions.shellOf(threadId);
    return { shell, open: shell && openAskOf(shell, yield* DateTime.now) };
  });

  const requestOf = Effect.fn("CoordinatorAsks.requestOf")(function* (
    threadId: ThreadId,
    askId: string,
  ) {
    const requestId = RuntimeRequestId.make(askId);
    const request = yield* projections.getRuntimeRequest(threadId, requestId);
    if (request === undefined) return null;
    const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemRequestIds: [requestId],
    });
    return {
      request,
      form: turnItems.find((item) => item.type === "user_input_request"),
      permission: turnItems.find((item) => item.type === "approval_request"),
    };
  });

  /** Null when a model cannot help: the user then reads the session's own words. */
  const questionsOf = Effect.fn("CoordinatorAsks.questionsOf")(function* (
    threadId: ThreadId,
    { askId, kind }: OpenAsk,
  ) {
    if (kind === "report") {
      const message = yield* lastReport(threadId, askId);
      return message === ""
        ? null
        : { message, questions: [reportQuestion(message)], command: null };
    }
    const asked = yield* requestOf(threadId, askId);
    if (
      asked === null ||
      asked.request.status !== "pending" ||
      asked.request.responseCapability.type === "not_resumable"
    ) {
      return null;
    }
    const message = yield* lastReport(threadId);
    if (kind === "question") {
      const questions = asked.form?.questions ?? [];
      return questions.length === 0 || questions.some((question) => question.options.length === 0)
        ? null
        : {
            message,
            questions: questions.map(({ id, question, options, multiSelect }) => ({
              id,
              text: question,
              options: options.map(({ label, description }) => ({ label, description })),
              multiSelect: multiSelect === true,
            })),
            command: null,
          };
    }
    const { permission } = asked;
    if (!permission?.prompt) return null;
    const { prompt, reason, requestKind, pushHooks } = permission;
    return {
      message,
      questions: [
        {
          id: null,
          text: reason ?? `Permission: ${requestKind}`,
          options: ["Allow it once", "Do not allow it"].map((label) => ({
            label,
            description: "",
          })),
          multiSelect: false,
        },
      ],
      command: [
        prompt,
        ...(pushHooks?.files ?? []),
        ...(pushHooks?.commands ?? []).map(({ command }) => command),
      ].join("\n"),
    };
  });

  const describe = Effect.fn("CoordinatorAsks.describe")(function* (
    shell: OrchestrationV2ThreadShell,
    open: OpenAsk,
  ) {
    const asked = yield* questionsOf(shell.id, open);
    if (asked === null) return null;
    const notes = yield* notebook.get;
    const { words, last } = userWordsIn(yield* usersMessages(shell.id));
    const since = last === undefined ? "" : DateTime.formatIso(last.createdAt);
    const inARow = notes.decisions.filter(
      ({ threadId, by, at, step }) =>
        threadId === shell.id && by === "coordinator" && at > since && step === undefined,
    ).length;
    const mine = notes.decisions.filter(({ by }) => by === "user");
    return {
      ...asked,
      kind: open.kind,
      project: (yield* options.projectOf(shell.projectId)).title,
      session: shell.title,
      purpose: notes.purposes[shell.id] ?? null,
      userWords: words,
      // The server's summary of a session only counts its tasks.
      tasks: [],
      rules: notes.rules.filter(({ off }) => !off).map(({ text }) => text),
      earlier: [
        ...mine.filter(({ projectId }) => projectId === shell.projectId),
        ...mine.filter(({ projectId }) => projectId !== shell.projectId),
      ]
        .slice(0, EARLIER_ANSWERS)
        .map(({ asked, what }) => ({ asked, what })),
      images: picturesIn(asked.message),
      mayAnswer:
        notes.answers &&
        open.kind !== "permission" &&
        words.length > 0 &&
        inARow < ANSWERS_IN_A_ROW,
      isChecked: notes.checking.on && open.kind === "report" && isFinished(asked.message),
    } satisfies SessionAsk;
  });

  const pickModels = Effect.fn("CoordinatorAsks.pickModels")(function* () {
    const chosen = yield* chat.model;
    if (!(yield* options.isClaude(chosen.instanceId))) {
      return { read: chosen, check: chosen, strict: chosen };
    }
    // evals/coordinator-asks: a higher effort reads no better, and it is slower and dearer.
    const pick = (model: string, effort: string) =>
      createModelSelection(chosen.instanceId, model, [{ id: "effort", value: effort }]);
    return {
      read: pick(chosen.model, "low"),
      check: pick(CoordinatorChat.SMALL_CLAUDE_MODEL, "low"),
      strict: pick(chosen.model, "high"),
    };
  });

  const readNow = Effect.fn("CoordinatorAsks.readNow")(function* (
    threadId: ThreadId,
    askId: string,
  ) {
    const { shell, open } = yield* sessionNow(threadId);
    const ask = shell && open?.askId === askId ? yield* describe(shell, open) : null;
    if (ask === null) return null;
    const models = yield* pickModels();
    const outcome = yield* readAsk(ask, ({ role, prompt, outputSchema }) =>
      textGeneration.generateStructuredAnswer({
        cwd,
        prompt,
        outputSchema,
        modelSelection: models[role],
      }),
    );
    return { ask, outcome };
  });

  const giveAnswer = Effect.fn("CoordinatorAsks.giveAnswer")(function* (
    shell: OrchestrationV2ThreadShell,
    askId: string,
    ask: SessionAsk,
    answer: AskAnswer,
  ) {
    const key = `coordinator-answer:${shell.id}:${askId}`;
    if (ask.kind === "report") return yield* chat.tell(shell, key, answerWords(ask, answer));
    const form = (yield* requestOf(shell.id, askId))?.form;
    yield* threads.dispatch({
      commandId: CommandId.make(`server:${key}`),
      threadId: shell.id,
      createdBy: "agent",
      creationSource: "server",
      type: "runtime-request.respond",
      requestId: RuntimeRequestId.make(askId),
      answers: formAnswers(form?.questions ?? [], answer),
    });
  });

  /** What the user said to a permission. Null while it waits, or when nobody answered it. */
  const usersVerdict = Effect.fn("CoordinatorAsks.usersVerdict")(function* (
    threadId: ThreadId,
    askId: string,
  ) {
    const decision = (yield* requestOf(threadId, askId))?.request.decision;
    if (decision === undefined) return null;
    return decision.startsWith("accept") ? ("allowed" as const) : ("refused" as const);
  });

  /**
   * The trial of the strict check. It writes down what it would do with a permission, beside what
   * the user does, and it never answers one.
   */
  const tryStrict = Effect.fn("CoordinatorAsks.tryStrict")(function* (
    { id: threadId, projectId, worktreePath }: OrchestrationV2ThreadShell,
    askId: string,
  ) {
    const id = `${threadId}:${askId}`;
    const asked = yield* questionsOf(threadId, { askId, kind: "permission" });
    if (asked?.command == null || (yield* notebook.get).strict.some((note) => note.id === id)) {
      return;
    }
    const { message, command } = asked;
    const { title: project, folder: root } = yield* options.projectOf(projectId);
    const folder = worktreePath ?? root;
    const reading = yield* textGeneration
      .generateStructuredAnswer({
        cwd,
        prompt: strictPrompt({ project, folder, command, message }),
        outputSchema: StrictReading,
        modelSelection: (yield* pickModels()).strict,
      })
      .pipe(Effect.timeout(ONE_QUESTION_TAKES));
    const at = DateTime.formatIso(yield* DateTime.now);
    const { what, why } = reading;
    const would = strictOutcome(reading, readCommand(command, folder));
    // The user can answer while it reads. With the session's key, `close` does not run in between.
    yield* runner.run(
      threadId,
      usersVerdict(threadId, askId).pipe(
        Effect.flatMap((user) =>
          notebook.modify((notes) => [
            undefined,
            withStrictNote(notes, { id, threadId, at, what, would, why, user }),
          ]),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("keeping a strict check failed", { threadId, cause }),
        ),
      ),
    );
  });

  /** Only while it still reads: after that the ask is the user's. */
  const setState = (
    threadId: ThreadId,
    askId: string,
    next: Partial<Pick<CoordinatorAsk, "needsUser" | "cards">> & Pick<CoordinatorAsk, "state">,
  ) =>
    notebook.modify((notes) => {
      const ask = notes.asks.find(isAsk(threadId, askId));
      return [undefined, ask?.state === "reading" ? withAsk(notes, { ...ask, ...next }) : notes];
    });

  /** What the user answered to a question that is not open any more. Empty when nobody did. */
  const usersAnswers = Effect.fn("CoordinatorAsks.usersAnswers")(function* (
    threadId: ThreadId,
    { askId, cards }: CoordinatorAsk,
  ) {
    const asked = yield* requestOf(threadId, askId);
    const titleOf = (id: string | null) => cards.find(({ questionId }) => questionId === id)?.title;
    if (asked?.request.decision !== undefined) {
      const { permission, request } = asked;
      return [
        {
          id: null,
          asked: titleOf(null) ?? permission?.prompt ?? permission?.reason ?? "Permission",
          // Two words on purpose: a quote needs three, so a "yes" to one command decides nothing else.
          what: request.decision?.startsWith("accept") ? "Allowed" : "Not allowed",
        },
      ];
    }
    const messages = yield* usersMessages(threadId);
    if (asked !== null) {
      const reply = messages.find(({ id }) => id === `async-answer:${askId}`);
      if (reply === undefined || !isUsersWord(reply)) return [];
      return (asked.form?.questions ?? []).flatMap(({ id, question, options }) => {
        const what = [asked.request.answers?.[id]]
          .flat()
          .filter((value) => typeof value === "string" && value.trim() !== "")
          .map(
            (value) =>
              options.find((option) => (option.value ?? option.label) === value)?.label ?? value,
          )
          .join(", ");
        return what === "" ? [] : [{ id, asked: titleOf(id) ?? question, what }];
      });
    }
    const {
      runs: [run],
    } = yield* projections.getThreadRecords(threadId, ["runs"], { runIds: [RunId.make(askId)] });
    const ended = run?.completedAt;
    if (ended == null) return [];
    const reply = messages.find(({ createdAt }) => DateTime.isGreaterThan(createdAt, ended));
    const what =
      reply !== undefined && isUsersWord(reply)
        ? plainWords(reply).replace(/^Option \d+: /, "")
        : "";
    return what === ""
      ? []
      : [
          {
            id: null,
            asked: titleOf(null) ?? reportQuestion(yield* lastReport(threadId, askId)).text,
            what,
          },
        ];
  });

  const close = Effect.fn("CoordinatorAsks.close")(function* (
    ask: CoordinatorAsk,
    shell: OrchestrationV2ThreadShell | null,
  ) {
    const { threadId, askId } = ask;
    const answers =
      shell === null
        ? []
        : yield* usersAnswers(threadId, ask).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("reading the user's own answer failed", { threadId, cause }).pipe(
                Effect.as([]),
              ),
            ),
          );
    const at = DateTime.formatIso(yield* DateTime.now);
    const user = shell === null ? null : yield* usersVerdict(threadId, askId);
    yield* notebook.modify((notes) => {
      const note = notes.strict.find(({ id }) => id === `${threadId}:${askId}`);
      return [undefined, note === undefined ? notes : withStrictNote(notes, { ...note, user })];
    });
    yield* notebook.modify((notes) => [
      undefined,
      withDecisions(
        withoutAsk(notes, threadId, askId),
        shell === null
          ? []
          : answers.map(({ id, asked, what }) => ({
              id: [threadId, askId, ...(id === null ? [] : [id])].join(":"),
              threadId,
              projectId: shell.projectId,
              title: shell.title,
              at,
              by: "user" as const,
              asked: asked.slice(0, MAX_WORDS),
              what: what.slice(0, MAX_WORDS),
              why: "",
              others: [],
              changed: null,
            })),
      ),
    ]);
  });

  /** The answer did not reach the session, so the user has to give it. */
  const takeBack = (ask: Omit<CoordinatorAsk, "state" | "cards">) =>
    notebook.modify((notes) => {
      const given = answeredByCoordinator(notes, ask);
      const decisions = notes.decisions.filter((decision) => decision !== given);
      return [undefined, withAsk({ ...notes, decisions }, { ...ask, state: "raw", cards: [] })];
    });

  const settle = Effect.fn("CoordinatorAsks.settle")(function* (
    threadId: ThreadId,
    askId: string,
    read: { readonly ask: SessionAsk; readonly outcome: AskOutcome } | null,
  ) {
    const { shell, open } = yield* sessionNow(threadId);
    const notes = yield* notebook.get;
    // The world changed while it read, so the answer is for a question that nobody asks now.
    if (shell === null || open?.askId !== askId || !isReading(notes, threadId, askId)) {
      return yield* lookNow(threadId);
    }
    if (read?.outcome.type === "ask") {
      const { needsUser, cards } = read.outcome;
      return yield* setState(threadId, askId, { state: "ready", needsUser, cards });
    }
    if (read?.outcome.type === "raw") {
      const { needsUser } = read.outcome;
      return yield* setState(threadId, askId, { state: "raw", needsUser });
    }
    if (read === null) return yield* setState(threadId, askId, { state: "raw" });
    const { answer, asked } = read.outcome;
    const { what, why, others } = answer;
    const at = DateTime.formatIso(yield* DateTime.now);
    // One step decides who answers: from here on, the user's `mine` is refused.
    const claimed = yield* notebook.modify((now) => {
      const ask = now.asks.find(isAsk(threadId, askId));
      if (ask?.state !== "reading" || !now.answers) return [null, now];
      const decision: CoordinatorDecision = {
        id: `${threadId}:${askId}`,
        threadId,
        projectId: shell.projectId,
        title: shell.title,
        at,
        by: "coordinator",
        asked,
        what,
        why,
        others,
        changed: null,
      };
      return [ask, withDecision(withoutAsk(now, threadId, askId), decision)];
    });
    if (claimed === null) return yield* setState(threadId, askId, { state: "raw" });
    yield* giveAnswer(shell, askId, read.ask, answer).pipe(
      Effect.andThen(Effect.sync(() => answered.add(`${threadId}:${askId}`))),
      Effect.catchCause((cause) =>
        Effect.logWarning("answering a session for the user failed", { threadId, cause }).pipe(
          Effect.andThen(takeBack(claimed)),
        ),
      ),
    );
  }, Effect.uninterruptible);

  const read = Effect.fn("CoordinatorAsks.read")(function* (threadId: ThreadId, askId: string) {
    const nobodyWaits = notebook.subscribe().pipe(
      Stream.filter((notes) => !isReading(notes, threadId, askId)),
      Stream.runHead,
      Effect.as(null),
    );
    const result = yield* slots
      .withPermit(readNow(threadId, askId).pipe(Effect.timeout(ONE_QUESTION_TAKES)))
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("reading the question of a session failed", { threadId, cause }).pipe(
            Effect.as(null),
          ),
        ),
        Effect.raceFirst(nobodyWaits),
      );
    if (result?.outcome.type === "raw") {
      yield* Effect.logInfo("a question of a session stays in its own words", {
        threadId,
        faults: result.outcome.faults.length,
      });
    }
    yield* runner.run(
      threadId,
      Effect.sync(() => inHand.delete(`${threadId}:${askId}`)).pipe(
        Effect.andThen(settle(threadId, askId, result)),
        Effect.catchCause((cause) =>
          Effect.logWarning("ending the reading of a session failed", { threadId, cause }).pipe(
            Effect.andThen(setState(threadId, askId, { state: "raw" })),
            Effect.ignore({ log: true }),
          ),
        ),
      ),
    );
  });

  const writePurpose = Effect.fn("CoordinatorAsks.writePurpose")(function* (
    shell: OrchestrationV2ThreadShell,
    userWords: ReadonlyArray<string>,
  ) {
    const { found, ...purpose } = yield* textGeneration.generateStructuredAnswer({
      cwd,
      prompt: purposePrompt({
        project: (yield* options.projectOf(shell.projectId)).title,
        session: shell.title,
        userWords,
      }),
      outputSchema: PurposeReading,
      modelSelection: (yield* pickModels()).check,
    });
    if (!found) return;
    yield* notebook.modify((notes) => [
      undefined,
      notes.purposes[shell.id] === undefined
        ? { ...notes, purposes: { ...notes.purposes, [shell.id]: purpose } }
        : notes,
    ]);
  });

  const findPurpose = Effect.fn("CoordinatorAsks.findPurpose")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    if (isOutOfReach(shell) || (yield* notebook.get).purposes[shell.id] !== undefined) return;
    const messages = yield* usersMessages(shell.id);
    const { words, last } = userWordsIn(messages);
    // Another agent started it, so its order is the only word that says what the session is for.
    const userWords = words.length > 0 ? words : messages.slice(0, 1).map(plainWords);
    const newest = last?.id ?? "";
    if (userWords.length === 0 || purposeTried.get(shell.id) === newest) return;
    purposeTried.set(shell.id, newest);
    yield* runner.run(
      "purposes",
      writePurpose(shell, userWords).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("finding the purpose of a session failed", {
            threadId: shell.id,
            cause,
          }),
        ),
      ),
    );
  });

  // `lookNow` runs only while it holds the session's key, so nothing else writes its ask but `mine`.
  const lookNow: (threadId: ThreadId) => Effect.Effect<void> = Effect.fn("CoordinatorAsks.lookNow")(
    function* (threadId) {
      const notes = yield* notebook.get;
      if (!notes.reads) return;
      const { shell, open } = yield* sessionNow(threadId);
      const known = notes.asks.find((ask) => ask.threadId === threadId);
      if (known !== undefined && known.askId !== open?.askId) yield* close(known, shell);
      if (shell !== null && open !== null) {
        const { askId } = open;
        const key = `${threadId}:${askId}`;
        const at = DateTime.formatIso(yield* DateTime.now);
        if (answeredByCoordinator(notes, { threadId, askId }) !== undefined) {
          // The server stopped between the decision and the message, so the session still waits.
          if (!answered.has(key)) yield* takeBack({ threadId, askId, at, needsUser: true });
        } else if (known?.askId !== askId) {
          const ask = yield* describe(shell, open).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("preparing the question of a session failed", {
                threadId,
                cause,
              }).pipe(Effect.as(null)),
            ),
          );
          const state = ask === null ? "raw" : "reading";
          const needsUser = ask === null || !asksWhatNext(ask);
          // The user can take the question or turn the reading off in between, and that wins.
          yield* notebook.modify((now) => [
            undefined,
            !now.reads || now.asks.some(isAsk(threadId, askId))
              ? now
              : withAsk(now, { threadId, askId, at, state, needsUser, cards: [] }),
          ]);
        }
        if (known?.askId !== askId && open.kind === "permission") {
          yield* runner.run(
            `strict:${key}`,
            tryStrict(shell, askId).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("the strict check of a permission failed", { threadId, cause }),
              ),
            ),
          );
        }
        if (isReading(yield* notebook.get, threadId, askId) && !inHand.has(key)) {
          inHand.add(key);
          yield* runner.run(`read:${key}`, read(threadId, askId));
        }
      }
      if (shell !== null) yield* findPurpose(shell);
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("looking at a session for the coordinator failed", { threadId, cause }),
        ),
      ),
  );

  const look: CoordinatorAsks["Service"]["look"] = Effect.fn("CoordinatorAsks.look")(
    function* (threadId) {
      yield* runner.run(threadId, lookNow(threadId));
    },
  );

  const lookAtAll = Effect.gen(function* () {
    const { asks } = yield* notebook.get;
    const all = new Set([...(yield* sessions.members), ...asks.map(({ threadId }) => threadId)]);
    yield* Effect.forEach(all, look, { discard: true });
  });

  const start: CoordinatorAsks["Service"]["start"] = Effect.fn("CoordinatorAsks.start")(
    function* () {
      // Before the first look, so that no question falls between the two.
      const milestones = yield* hub.subscribe({
        types: ["thread.needs_input", "thread.run_settled", "thread.input_resolved"],
      });
      yield* forkParked(
        milestones.pipe(
          Stream.runForEach(({ threadId }) => (threadId === null ? Effect.void : look(threadId))),
        ),
      );
      yield* sessions.onChange(lookAtAll, look);
      let reads = true;
      yield* forkParked(
        notebook.subscribe().pipe(
          Stream.runForEach((notes) => {
            if (notes.reads === reads) return Effect.void;
            reads = notes.reads;
            return reads
              ? lookAtAll
              : notebook
                  .modify((now) => [
                    undefined,
                    now.reads || now.asks.length === 0 ? now : { ...now, asks: [] },
                  ])
                  .pipe(Effect.ignore({ log: true }));
          }),
        ),
      );
    },
  );

  return CoordinatorAsks.of({ start, look });
});

export const layer = Layer.effect(
  CoordinatorAsks,
  Effect.gen(function* () {
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    return yield* make({
      environmentId: yield* environment.getEnvironmentId,
      threads: yield* ThreadManagement.ThreadManagementService,
      textGeneration: yield* TextGeneration.TextGeneration,
      projectOf: Effect.fn("CoordinatorAsks.projectOf")(function* (projectId) {
        const project = yield* projects.get(projectId).pipe(Effect.orElseSucceed(Option.none));
        return Option.isSome(project)
          ? { title: project.value.title, folder: project.value.workspaceRoot }
          : { title: "", folder: "" };
      }),
      isClaude: Effect.fn("CoordinatorAsks.isClaude")(function* (instanceId) {
        return (yield* providers.getInstance(instanceId))?.driverKind === CoordinatorChat.CLAUDE;
      }),
    });
  }),
);
