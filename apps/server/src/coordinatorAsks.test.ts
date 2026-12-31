import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { makeCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import type {
  CoordinatorCard,
  CoordinatorDecision,
  CoordinatorNotes as Notebook,
  CoordinatorNotesError,
} from "@t3tools/contracts/coordinatorNotes";
import { TextGenerationError } from "@t3tools/contracts/git";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ServerCommand,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type AskAnswer,
  AskReading,
  AskSecondLook,
  type PurposeReading,
} from "@t3tools/shared/coordinatorAsk";
import { withAsk, withDecision } from "@t3tools/shared/coordinatorNotes";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  makeMessage,
  makeNode,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "./config.ts";
import * as CoordinatorAsks from "./coordinatorAsks.ts";
import * as CoordinatorMap from "./coordinatorMap.ts";
import * as CoordinatorNotes from "./coordinatorNotes.ts";
import * as MilestoneHub from "./milestones/MilestoneHub.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import type * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";

const NOW = Date.parse("2026-12-31T10:00:00.000Z");
const ago = (minutes: number) => DateTime.makeUnsafe(NOW - minutes * 60_000);
const HERE = EnvironmentId.make("here");
const SHOP = ProjectId.make("project:shop");
const SESSION = ThreadId.make("session");
const COORDINATOR = makeCoordinatorThreadId("chat");
const CLAUDE = ProviderInstanceId.make("claude_work");
const RUN = RunId.make("run-1");
const REQUEST = RuntimeRequestId.make("request-1");
const TASK = "Test the import with all six banks, please.";
const REPORT = `**Decide: go on with the other four banks?**

![The list](/work/list.png)

## Options
1. Go on with all six (recommended)
2. Stop after two`;

const FINISHED = `**Done: all six banks work.** <sure proven>Six tests passed</sure>

## Options
1. Merge it (recommended)
2. Leave it`;

const card = (over: Partial<CoordinatorCard> = {}): CoordinatorCard => ({
  questionId: null,
  title: "Test the other four banks too?",
  lines: ["Two of six banks work."],
  catch: null,
  picture: null,
  options: [1, 2].map((original) => ({
    original,
    reply: null,
    label: original === 1 ? "Yes, all six" : "No, two are enough",
    happens: "You know it tonight.",
    recommended: original === 1,
    final: null,
  })),
  verdict: null,
  facts: [],
  why: "You asked for all of them.",
  meanwhile: "It waits.",
  ...over,
});

const reading = (over: Partial<AskReading> = {}): AskReading => ({
  asked: "Should it test the other four banks?",
  touches: [],
  needsUser: true,
  answer: null,
  cards: [card()],
  ...over,
});

const answering = (over: Partial<AskAnswer> = {}): AskReading =>
  reading({
    cards: [],
    answer: {
      answers: [{ questionId: null, options: [1], reply: null }],
      what: "Test all six banks.",
      why: "You asked for all of them.",
      quote: "with all six banks",
      undoable: true,
      others: [{ label: "Stop after two", happens: "Four banks stay untested." }],
      ...over,
    },
  });

const question = (
  id: string,
  labels: ReadonlyArray<string>,
  over: Partial<OrchestrationV2UserInputQuestion> = {},
): OrchestrationV2UserInputQuestion => ({
  id,
  header: id,
  question: `Which ${id}?`,
  options: labels.map((label) => ({ label, description: label, value: `${id}:${label}` })),
  ...over,
});

const decision = (over: Partial<CoordinatorDecision>): CoordinatorDecision => ({
  id: "earlier",
  threadId: SESSION,
  projectId: SHOP,
  title: "Import",
  at: DateTime.formatIso(ago(5)),
  by: "coordinator",
  asked: "Go on?",
  what: "Yes",
  why: "",
  others: [],
  changed: null,
  ...over,
});

interface Model {
  /** What the thinking model gives back, by the number of the try. */
  readonly read?: (round: number) => Effect.Effect<AskReading, TextGenerationError>;
  readonly purpose?: typeof PurposeReading.Type;
  /** Runs once after the last word of the models, when the server looks into the notebook. */
  readonly onAnswer?: (notes: Desk["notes"]) => Effect.Effect<void>;
  /** Runs while the answer is on its way to the session. */
  readonly onSend?: (desk: Pick<Desk, "asks" | "notes">) => Effect.Effect<void>;
}

const noModel = new TextGenerationError({ operation: "generateStructuredAnswer", detail: "Gone." });

interface Desk {
  readonly asks: CoordinatorAsks.CoordinatorAsks["Service"];
  readonly notes: CoordinatorNotes.CoordinatorNotesService["Service"];
  readonly map: CoordinatorMap.CoordinatorMapService["Service"];
  readonly hub: MilestoneHub.MilestoneHub["Service"];
  readonly calls: ReadonlyArray<{
    readonly kind: "read" | "check" | "purpose";
    readonly prompt: string;
    readonly model: ModelSelection;
  }>;
  readonly sent: ReadonlyArray<ThreadManagement.ThreadManagementSendInput>;
  readonly commands: ReadonlyArray<OrchestrationV2ServerCommand>;
  /** Looks at the session and waits until nothing is left to do. */
  readonly looked: (threadId?: ThreadId) => Effect.Effect<Notebook>;
  readonly until: (is: (notes: Notebook) => boolean) => Effect.Effect<Notebook>;
  readonly thread: (
    id: ThreadId,
    over?: Partial<OrchestrationV2AppThread>,
  ) => Effect.Effect<ThreadId>;
  readonly says: (
    text: string,
    minutes: number,
    by?: "user" | "agent",
    run?: RunId | null,
  ) => Effect.Effect<void>;
  /** A turn that ends with this message. */
  readonly ends: (
    text: string,
    minutes: number,
    run?: RunId,
    status?: "completed" | "failed" | "running" | "interrupted",
  ) => Effect.Effect<void>;
  readonly form: (
    questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
    over?: Partial<OrchestrationV2RuntimeRequest>,
  ) => Effect.Effect<void>;
  readonly permission: (over?: Partial<OrchestrationV2RuntimeRequest>) => Effect.Effect<void>;
}

/** A server with one session of the user on the map. No provider, no money. */
const withDesk = <E, R>(
  model: Model,
  body: (desk: Desk) => Effect.Effect<void, E, R | Scope.Scope>,
) => {
  const quiescence = Quiescence.makeController();
  const calls: Array<Desk["calls"][number]> = [];
  const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const commands: Array<OrchestrationV2ServerCommand> = [];
  let round = 0;
  const generate = (input: {
    readonly outputSchema: unknown;
    readonly prompt: string;
    readonly modelSelection: ModelSelection;
  }): Effect.Effect<
    AskReading | typeof AskSecondLook.Type | typeof PurposeReading.Type,
    TextGenerationError
  > =>
    Effect.gen(function* () {
      const kind =
        input.outputSchema === AskReading
          ? "read"
          : input.outputSchema === AskSecondLook
            ? "check"
            : "purpose";
      calls.push({ kind, prompt: input.prompt, model: input.modelSelection });
      if (kind === "read") return yield* model.read?.(++round) ?? Effect.fail(noModel);
      if (kind === "check") return { problems: [] };
      return model.purpose ?? { found: false, why: "", motto: "", doneWhen: "" };
    });
  const layerWorld = Layer.mergeAll(
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    CoordinatorMap.layer,
    CoordinatorNotes.layer,
    MilestoneHub.layer,
  ).pipe(
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "coordinator-asks-" })),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const notes = yield* CoordinatorNotes.CoordinatorNotesService;
    let isAnswering = false;
    const get = notes.get.pipe(
      Effect.tap(() => {
        if (isAnswering || !calls.some(({ kind }) => kind === "check")) return Effect.void;
        isAnswering = true;
        return model.onAnswer?.(notes) ?? Effect.void;
      }),
    );
    const asks: Desk["asks"] = yield* CoordinatorAsks.make({
      environmentId: HERE,
      projectTitle: () => Effect.succeed("Shop"),
      isClaude: (instanceId) => Effect.succeed(instanceId === CLAUDE),
      textGeneration: { generateStructuredAnswer: (input) => generate(input) as never },
      threads: {
        sendToThread: (input) =>
          Effect.suspend(() => {
            sent.push(input);
            return model.onSend?.({ asks, notes }) ?? Effect.void;
          }).pipe(Effect.as({} as ThreadManagement.ThreadManagementSendResult)),
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command as OrchestrationV2ServerCommand);
            return { sequence: 1 } as never;
          }),
      },
    }).pipe(Effect.provideService(CoordinatorNotes.CoordinatorNotesService, { ...notes, get }));
    const map = yield* CoordinatorMap.CoordinatorMapService;
    const hub = yield* MilestoneHub.MilestoneHub;
    let made = 0;
    const next = (kind: string) => `${kind}:${++made}`;
    const apply = (event: OrchestrationV2DomainEvent) => store.apply(event).pipe(Effect.orDie);

    const says: Desk["says"] = (text, minutes, by = "user", run = null) =>
      apply(
        messageUpdatedEvent(
          next("said"),
          makeMessage(SESSION, MessageId.make(next("message")), ago(minutes), {
            role: "user",
            text,
            runId: run,
            createdBy: by,
            creationSource: by === "user" ? "web" : "mcp",
          }),
        ),
      );
    const request = Effect.fnUntraced(function* (
      kind: OrchestrationV2RuntimeRequest["kind"],
      over: Partial<OrchestrationV2RuntimeRequest> = {},
    ) {
      yield* apply({
        id: EventId.make(next("request")),
        type: "runtime-request.updated",
        threadId: SESSION,
        occurredAt: ago(1),
        payload: {
          id: REQUEST,
          nodeId: NodeId.make("node-1"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind,
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("provider-1"),
          },
          createdAt: ago(1),
          resolvedAt: null,
          ...over,
        },
      });
    });
    const ends: Desk["ends"] = Effect.fnUntraced(function* (
      text,
      minutes,
      run = RUN,
      status = "completed",
    ) {
      yield* apply(
        runEvent(
          next("run"),
          "run.updated",
          makeRun(SESSION, run, ago(minutes), { status, ordinal: ++made }),
        ),
      );
      yield* apply(
        messageUpdatedEvent(
          next("report"),
          makeMessage(SESSION, MessageId.make(next("message")), ago(minutes), { text, runId: run }),
        ),
      );
    });
    const asksInRun = Effect.fnUntraced(function* () {
      yield* ends("I need one thing from you.", 2, RUN, "running");
      yield* apply(
        nodeUpdatedEvent(
          next("node"),
          makeNode(SESSION, NodeId.make("node-1"), ago(1), { runId: RUN }),
        ),
      );
    });
    const desk: Desk = {
      asks,
      notes,
      map,
      hub,
      calls,
      sent,
      commands,
      looked: (threadId = SESSION) =>
        asks.look(threadId).pipe(
          Effect.andThen(quiescence.awaitIdle),
          // `awaitIdle` resumes inside its own notify loop, which would release the next waiter too.
          Effect.andThen(Effect.yieldNow),
          Effect.andThen(notes.get),
        ),
      until: (is) =>
        notes.subscribe().pipe(Stream.filter(is), Stream.runHead, Effect.map(Option.getOrThrow)),
      thread: (id, over) =>
        apply(
          threadCreatedEvent(
            next("thread"),
            makeThread(id, ago(60), { projectId: SHOP, title: "Import", ...over }),
          ),
        ).pipe(
          Effect.andThen(map.change({ type: "add", keys: [`${HERE}:${id}`] })),
          Effect.orDie,
          Effect.as(id),
        ),
      says,
      ends,
      form: Effect.fnUntraced(function* (questions, over) {
        yield* asksInRun();
        yield* apply(
          turnItemUpdatedEvent(
            next("item"),
            makeTurnItem(SESSION, TurnItemId.make("item-1"), ago(1), {
              type: "user_input_request",
              requestId: REQUEST,
              questions,
              runId: RUN,
              nodeId: NodeId.make("node-1"),
              status: "waiting",
            }),
          ),
        );
        yield* request("user_input", over);
      }),
      permission: Effect.fnUntraced(function* (over) {
        yield* asksInRun();
        yield* apply(
          turnItemUpdatedEvent(
            next("item"),
            makeTurnItem(SESSION, TurnItemId.make("item-1"), ago(1), {
              type: "approval_request",
              requestId: REQUEST,
              requestKind: "command",
              prompt: "rm -rf /work/old-tests",
              runId: RUN,
              nodeId: NodeId.make("node-1"),
              status: "waiting",
            }),
          ),
        );
        yield* request("command", over);
      }),
    };
    yield* body(desk);
  }).pipe(
    Effect.scoped,
    Effect.provide(layerWorld),
    Effect.provideService(Quiescence.Quiescence, quiescence.tracker),
  );
};

const succeed =
  (...rounds: ReadonlyArray<AskReading>) =>
  (round: number) =>
    Effect.succeed(rounds[Math.min(round, rounds.length) - 1]!);

const stateOf = ({ asks }: Notebook) => asks.map(({ askId, state }) => [askId, state]);

it.effect("answers a report alone when the user's own words decide it, and only once", () =>
  withDesk({ read: succeed(answering()) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(COORDINATOR, {
        modelSelection: {
          instanceId: CLAUDE,
          model: "big",
          options: [{ id: "effort", value: "high" }],
        },
      });
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.ends(REPORT, 2);
      const notes = yield* desk.looked();
      assert.deepEqual(notes.asks, []);
      assert.deepInclude(notes.decisions[0], {
        by: "coordinator",
        threadId: SESSION,
        projectId: SHOP,
        title: "Import",
        asked: "Should it test the other four banks?",
        what: "Test all six banks.",
        others: [{ label: "Stop after two", happens: "Four banks stay untested." }],
      });
      const [message] = desk.sent;
      assert.deepInclude(message, {
        threadId: SESSION,
        projectId: SHOP,
        senderThreadId: COORDINATOR,
        mode: "auto",
        createdBy: "agent",
        creationSource: "server",
      });
      assert.match(message!.text, /^Option 1: Go on with all six\n\nThe user's coordinator/);
      assert.deepEqual(
        message!.context?.records.map(({ kind }) => kind as string),
        ["inbox-brief"],
      );
      assert.deepEqual(
        desk.calls.filter(({ kind }) => kind !== "purpose").map(({ kind, model }) => [kind, model]),
        [
          ["read", { instanceId: CLAUDE, model: "big", options: [{ id: "effort", value: "low" }] }],
          [
            "check",
            {
              instanceId: CLAUDE,
              model: "claude-sonnet-5-6",
              options: [{ id: "effort", value: "low" }],
            },
          ],
        ],
      );
      const { prompt } = desk.calls.find(({ kind }) => kind === "read")!;
      assert.include(prompt, "/work/list.png");
      assert.include(prompt, TASK);

      // The session goes on. Nobody but the coordinator answered.
      yield* desk.says("Option 1: Go on with all six", 1, "agent", RunId.make("run-2"));
      yield* desk.ends("Done.", 0, RunId.make("run-2"));
      const later = yield* desk.looked();
      assert.lengthOf(desk.sent, 1);
      assert.lengthOf(later.decisions, 1);
    }),
  ),
);

it.effect("answers every question of a form in the words that its provider reads", () =>
  withDesk(
    {
      read: succeed(
        answering({
          answers: [
            { questionId: "banks", options: [1, 3], reply: null },
            { questionId: "order", options: [2], reply: null },
          ],
        }),
      ),
    },
    (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, 30);
        yield* desk.form([
          question("banks", ["A", "B", "C"], { multiSelect: true }),
          question("order", ["fast", "slow"]),
        ]);
        const notes = yield* desk.looked();
        assert.deepEqual(notes.asks, []);
        assert.deepInclude(notes.decisions[0], { by: "coordinator", what: "Test all six banks." });
        assert.lengthOf(desk.commands, 1);
        assert.deepInclude(desk.commands[0], {
          type: "runtime-request.respond",
          threadId: SESSION,
          requestId: REQUEST,
          answers: { banks: ["banks:A", "banks:C"], order: "order:slow" },
          createdBy: "agent",
        });
      }),
  ),
);

it.effect("writes the question in plain words when only the user can answer it", () =>
  withDesk({ read: succeed(reading()) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.ends(REPORT, 2);
      const { asks, decisions } = yield* desk.looked();
      assert.deepEqual(asks, [
        {
          threadId: SESSION,
          askId: RUN,
          at: DateTime.formatIso(DateTime.makeUnsafe(NOW)),
          state: "ready",
          needsUser: true,
          cards: [card()],
        },
      ]);
      assert.deepEqual(decisions, []);
      assert.lengthOf(desk.sent, 0);
    }),
  ),
);

it.effect("stays calm when a finished session only offers what could come next", () =>
  withDesk({ read: succeed(reading({ needsUser: false })) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.ends(FINISHED, 2);
      const { asks } = yield* desk.looked();
      assert.deepInclude(asks[0], { state: "ready", needsUser: false });
    }),
  ),
);

it.effect("never answers a permission, also when the model wants to", () =>
  withDesk(
    {
      read: succeed(
        answering(),
        reading({
          cards: [
            card({
              verdict: "Harmless, it made these files itself.",
              facts: ["Only its own files", "Can be made again", "Nothing is sent"].map((text) => ({
                text,
                ok: true,
              })),
            }),
          ],
        }),
      ),
    },
    (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, 30);
        yield* desk.permission();
        const notes = yield* desk.looked();
        assert.deepEqual(stateOf(notes), [[REQUEST, "ready"]]);
        assert.deepEqual(notes.decisions, []);
        assert.lengthOf(desk.commands, 0);
        assert.include(desk.calls.find(({ kind }) => kind === "read")!.prompt, "rm -rf /work");
      }),
  ),
);

/** Stops the model in the middle, so that a test can change the world while it reads. */
const heldModel = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const goOn = yield* Deferred.make<void>();
  return {
    started,
    goOn,
    read: (round: number) =>
      round === 1
        ? Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(goOn)),
            Effect.as(answering()),
          )
        : Effect.succeed(reading()),
  };
});

it.effect("stays silent when the user takes the question while it reads", () =>
  Effect.gen(function* () {
    const model = yield* heldModel;
    yield* withDesk(model, (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, 30);
        yield* desk.ends(REPORT, 2);
        yield* desk.asks.look(SESSION);
        yield* Deferred.await(model.started);
        assert.deepEqual(stateOf(yield* desk.notes.get), [[RUN, "reading"]]);
        yield* desk.notes.change({ type: "mine", threadId: SESSION, askId: RUN });
        yield* Deferred.succeed(model.goOn, undefined);
        const notes = yield* desk.looked();
        assert.deepEqual(stateOf(notes), [[RUN, "raw"]]);
        assert.deepEqual(notes.decisions, []);
        assert.lengthOf(desk.sent, 0);
      }),
    );
  }),
);

const MINE = { type: "mine", threadId: SESSION, askId: RUN } as const;

/** A session whose report the coordinator can answer from the user's words. */
const clearCase = Effect.fnUntraced(function* (desk: Desk, report = REPORT) {
  yield* desk.thread(SESSION);
  yield* desk.says(TASK, 30);
  yield* desk.ends(report, 2);
  return yield* desk.looked();
});

it.effect("sends nothing when the user takes the question just before the answer goes out", () =>
  Effect.gen(function* () {
    const model = yield* heldModel;
    yield* withDesk(
      {
        ...model,
        purpose: { found: true, ...PURPOSE },
        onAnswer: (notes) => notes.change(MINE).pipe(Effect.orDie, Effect.asVoid),
      },
      (desk) =>
        Effect.gen(function* () {
          yield* desk.thread(SESSION);
          yield* desk.says(TASK, 30);
          yield* desk.ends(REPORT, 2);
          yield* desk.asks.look(SESSION);
          yield* Deferred.await(model.started);
          // The first look is over, so the next one in the notebook is for the answer.
          yield* desk.until(({ purposes }) => purposes[SESSION] !== undefined);
          yield* Deferred.succeed(model.goOn, undefined);
          const notes = yield* desk.until(({ asks }) => asks[0]?.state !== "reading");
          assert.deepEqual(stateOf(notes), [[RUN, "raw"]]);
          assert.deepEqual((yield* desk.looked()).decisions, []);
          assert.lengthOf(desk.sent, 0);
        }),
    );
  }),
);

it.effect("tells the user when they are too late, and answers only once", () =>
  Effect.gen(function* () {
    const refused = yield* Deferred.make<CoordinatorNotesError>();
    yield* withDesk(
      {
        read: succeed(answering()),
        onSend: ({ asks, notes }) =>
          notes.change(MINE).pipe(
            Effect.flip,
            Effect.flatMap((error) => Deferred.succeed(refused, error)),
            // A look now still finds the old question, because the answer has not arrived.
            Effect.andThen(asks.look(SESSION)),
            Effect.orDie,
          ),
      },
      (desk) =>
        Effect.gen(function* () {
          const { asks, decisions } = yield* clearCase(desk);
          assert.isTrue((yield* Deferred.await(refused)).isAnswered);
          assert.deepEqual(asks, []);
          assert.lengthOf(decisions, 1);
          assert.deepEqual((yield* desk.looked()).asks, []);
          assert.lengthOf(desk.sent, 1);
          assert.lengthOf(
            desk.calls.filter(({ kind }) => kind === "read"),
            1,
          );
        }),
    );
  }),
);

it.effect("asks the user when its answer does not get through", () =>
  withDesk({ read: succeed(answering()), onSend: () => Effect.die("The agent is gone.") }, (desk) =>
    Effect.gen(function* () {
      const { asks, decisions } = yield* clearCase(desk);
      assert.deepInclude(asks[0], { askId: RUN, state: "raw", needsUser: true });
      assert.deepEqual(decisions, []);
      // The question is the user's again, so they can take it.
      yield* desk.notes.change(MINE);
      assert.lengthOf(desk.sent, 1);
    }),
  ),
);

it.effect("asks the user when the server stopped before its answer went out", () =>
  withDesk({ read: succeed(answering()) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.notes.modify((notes) => [
        undefined,
        withDecision(notes, decision({ id: `${SESSION}:${RUN}` })),
      ]);
      const { asks, decisions } = yield* clearCase(desk);
      assert.deepEqual(stateOf({ asks } as Notebook), [[RUN, "raw"]]);
      assert.deepEqual(decisions, []);
      assert.lengthOf(desk.sent, 0);
    }),
  ),
);

it.effect("counts the options as the user's card does, without the ones that it folds away", () =>
  withDesk(
    { read: succeed(answering({ answers: [{ questionId: null, options: [2], reply: null }] })) },
    (desk) =>
      Effect.gen(function* () {
        yield* clearCase(
          desk,
          `**Decide: go on with the other four banks?**

## Options
1. Go on with all six (recommended)
<more>

2. Ask the first bank again

</more>
3. <hl>Stop</hl> after two`,
        );
        assert.match(desk.sent[0]!.text, /^Option 2: Stop after two\n/);
      }),
  ),
);

it.effect("does not answer the old question when the session asks a new one", () =>
  Effect.gen(function* () {
    const model = yield* heldModel;
    yield* withDesk(model, (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, 30);
        yield* desk.ends(REPORT, 5);
        yield* desk.asks.look(SESSION);
        yield* Deferred.await(model.started);
        // No milestone told the server yet, so only the last check can see it.
        yield* desk.ends(REPORT, 1, RunId.make("run-2"));
        yield* Deferred.succeed(model.goOn, undefined);
        const notes = yield* desk.until(({ asks }) => asks[0]?.state === "ready");
        assert.deepEqual(stateOf(notes), [["run-2", "ready"]]);
        assert.deepEqual(notes.decisions, []);
        assert.lengthOf(desk.sent, 0);
      }),
    );
  }),
);

it.effect("shows the session's own words when the model fails or takes too long", () =>
  Effect.gen(function* () {
    yield* withDesk({}, (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, 30);
        yield* desk.ends(REPORT, 2);
        const { asks } = yield* desk.looked();
        assert.deepInclude(asks[0], { state: "raw", needsUser: true });
        // Only the report's own first word is left to say that nothing is stuck.
        yield* desk.ends(FINISHED, 1, RunId.make("run-2"));
        const later = yield* desk.looked();
        assert.deepInclude(later.asks[0], { askId: "run-2", state: "raw", needsUser: false });
      }),
    );
    const model = yield* heldModel;
    yield* withDesk(model, (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, 30);
        yield* desk.ends(REPORT, 2);
        yield* desk.asks.look(SESSION);
        yield* Deferred.await(model.started);
        yield* TestClock.adjust("5 minutes");
        const notes = yield* desk.until(({ asks }) => asks[0]?.state !== "reading");
        assert.deepEqual(stateOf(notes), [[RUN, "raw"]]);
      }),
    );
  }),
);

it.effect.each([
  { earlier: 2, lastWord: 30, answers: true, sends: 1 },
  { earlier: 3, lastWord: 30, answers: true, sends: 0 },
  // The user wrote after those three, so they count from there.
  { earlier: 3, lastWord: 4, answers: true, sends: 1 },
  { earlier: 0, lastWord: 30, answers: false, sends: 0 },
])(
  "after $earlier answers in a row, with answers $answers, it sends $sends",
  ({ earlier, lastWord, answers, sends }) =>
    withDesk({ read: succeed(answering(), reading()) }, (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, lastWord);
        yield* desk.ends(REPORT, 2);
        yield* desk.notes.change({ type: "switch", answers });
        for (let count = 0; count < earlier; count++) {
          yield* desk.notes.modify((notes) => [
            undefined,
            withDecision(notes, decision({ id: `${count}` })),
          ]);
        }
        const notes = yield* desk.looked();
        assert.lengthOf(desk.sent, sends);
        assert.deepEqual(stateOf(notes), sends === 1 ? [] : [[RUN, "ready"]]);
      }),
    ),
);

it.effect("asks the user when the session holds no word of them", () =>
  withDesk({ read: succeed(answering(), reading()) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30, "agent");
      yield* desk.ends(REPORT, 2);
      assert.deepEqual(stateOf(yield* desk.looked()), [[RUN, "ready"]]);
      assert.lengthOf(desk.sent, 0);
      assert.include(desk.calls.find(({ kind }) => kind === "read")!.prompt, '"mayAnswer": false');
    }),
  ),
);

const held = { settledOverride: null, settledAt: null } as const;
it.effect.each<{
  readonly name: string;
  readonly over?: Partial<OrchestrationV2AppThread>;
  readonly status?: "failed" | "running" | "interrupted";
  readonly text?: string;
  readonly offMap?: true;
}>([
  { name: "snoozed", over: { snoozedUntil: ago(-60), snoozedAt: ago(1) } },
  { name: "ignored", over: { ignoredAt: ago(1) } },
  { name: "settled", over: { settledOverride: "settled", settledAt: ago(1) } },
  { name: "archived", over: { ...held, archivedAt: ago(1) } },
  {
    name: "a sub-agent's",
    over: {
      lineage: {
        parentThreadId: COORDINATOR,
        relationshipToParent: "subagent",
        rootThreadId: COORDINATOR,
      },
    },
  },
  { name: "failed", status: "failed" },
  { name: "at work", status: "running" },
  { name: "stopped by the user", status: "interrupted" },
  { name: "finished without a question", text: "**Done: all six banks work.**" },
  { name: "not on the map", offMap: true },
])("leaves a session alone that is $name", ({ over, status, text, offMap }) =>
  withDesk({ read: succeed(answering()) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION, over);
      yield* desk.says(TASK, 30);
      yield* desk.ends(text ?? REPORT, 2, RUN, status);
      if (offMap) {
        yield* desk.map.change({ type: "remove", keys: [`${HERE}:${SESSION}`] });
        yield* desk.map.change({ type: "add", keys: [`elsewhere:${SESSION}`] });
      }
      assert.deepEqual((yield* desk.looked()).asks, []);
      assert.lengthOf(desk.sent, 0);
      assert.isFalse(desk.calls.some(({ kind }) => kind === "read"));
      // The same session is read as soon as nothing stands in the way.
      yield* desk.thread(SESSION, {
        ...held,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: SESSION },
      });
      yield* desk.ends(REPORT, 0);
      assert.lengthOf((yield* desk.looked()).decisions, 1);
    }),
  ),
);

it.effect.each([
  { name: "a question without options", questions: [question("banks", [])], over: {} },
  {
    name: "a form that nobody can answer any more",
    questions: [question("banks", ["A", "B"])],
    over: { responseCapability: { type: "not_resumable", reason: "The agent is gone." } },
  } as const,
])("shows $name as it is, without a model", ({ questions, over }) =>
  withDesk({ read: succeed(reading()) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.form(questions, over);
      assert.deepEqual(stateOf(yield* desk.looked()), [[REQUEST, "raw"]]);
      assert.isFalse(desk.calls.some(({ kind }) => kind === "read"));
    }),
  ),
);

it.effect("reads again after a server start what was left in the middle", () =>
  withDesk({ read: succeed(reading()) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.ends(REPORT, 2);
      yield* desk.notes.modify((notes) => [
        undefined,
        withAsk(notes, {
          threadId: SESSION,
          askId: RUN,
          at: DateTime.formatIso(ago(2)),
          state: "reading",
          needsUser: true,
          cards: [],
        }),
      ]);
      yield* desk.asks.start();
      const { asks } = yield* desk.until((notes) => notes.asks[0]?.state === "ready");
      assert.strictEqual(asks[0]?.at, DateTime.formatIso(ago(2)));
    }),
  ),
);

it.effect("looks when a session stops, when one joins the map, and when reading goes on", () =>
  withDesk({ read: succeed(reading()) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.asks.start();
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.ends(REPORT, 2);
      yield* desk.hub.publish({
        id: "settled" as never,
        occurredAt: DateTime.formatIso(ago(2)),
        projectId: SHOP,
        threadId: SESSION,
        parentThreadId: null,
        actor: { type: "agent" },
        isSubagentChild: false,
        type: "thread.run_settled",
        runId: RUN,
        outcome: "completed",
      });
      yield* desk.until(({ asks }) => asks[0]?.state === "ready");
      yield* desk.map.change({ type: "remove", keys: [`${HERE}:${SESSION}`] });
      yield* desk.until(({ asks }) => asks.length === 0);
      yield* desk.map.change({ type: "add", keys: [`${HERE}:${SESSION}`] });
      yield* desk.until(({ asks }) => asks[0]?.state === "ready");
      yield* desk.notes.change({ type: "switch", reads: false });
      const off = yield* desk.until(({ asks }) => asks.length === 0);
      assert.isFalse(off.reads);
      assert.deepEqual((yield* desk.looked()).asks, []);
      yield* desk.notes.change({ type: "switch", reads: true });
      yield* desk.until(({ asks }) => asks[0]?.state === "ready");
      assert.deepEqual((yield* desk.notes.get).decisions, []);
    }),
  ),
);

it.effect(
  "keeps the user's own answer to a report, and nothing when the session just went on",
  () =>
    withDesk({ read: succeed(reading()) }, (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, 30);
        yield* desk.ends(REPORT, 20);
        yield* desk.looked();
        yield* desk.says("Option 2: Stop after two", 15, "user", RunId.make("run-2"));
        yield* desk.ends(REPORT, 10, RunId.make("run-2"));
        const first = yield* desk.looked();
        assert.deepEqual(stateOf(first), [["run-2", "ready"]]);
        assert.deepEqual(
          first.decisions.map(({ by, asked, what }) => ({ by, asked, what })),
          [{ by: "user", asked: "Test the other four banks too?", what: "Stop after two" }],
        );
        yield* desk.says("The build is ready.", 8, "agent", RunId.make("run-3"));
        yield* desk.says("And one more thing", 6, "user", RunId.make("run-3"));
        yield* desk.ends("Done.", 5, RunId.make("run-3"));
        const second = yield* desk.looked();
        assert.deepEqual(second.asks, []);
        assert.lengthOf(second.decisions, 1);
      }),
    ),
);

it.effect.each([
  { by: "user", creationSource: "web", kept: ["A, C", "my own order"] },
  { by: "agent", creationSource: "mcp", kept: [] },
] as const)("keeps the answers of a form from the $by", ({ by, creationSource, kept }) =>
  withDesk({ read: succeed(reading()) }, (desk) =>
    Effect.gen(function* () {
      const questions = [
        question("banks", ["A", "B", "C"], { multiSelect: true }),
        question("order", ["fast", "slow"]),
      ];
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.form(questions);
      yield* desk.looked();
      yield* desk.form(questions, {
        status: "resolved",
        resolvedAt: ago(0),
        answers: { banks: ["banks:A", "banks:C"], order: "my own order" },
      });
      yield* store.apply(
        messageUpdatedEvent(
          "answer",
          makeMessage(SESSION, MessageId.make(`async-answer:${REQUEST}`), ago(0), {
            role: "user",
            text: "Which banks?\nA, C",
            createdBy: by,
            creationSource,
          }),
        ),
      );
      const { asks, decisions } = yield* desk.looked();
      assert.deepEqual(asks, []);
      assert.deepEqual(decisions.map(({ what }) => what).toSorted(), [...kept]);
      assert.isTrue(
        decisions.every((made) => made.by === "user" && made.asked.startsWith("Which")),
      );
    }),
  ),
);

it.effect("keeps what the user said to a permission", () =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.permission();
      yield* desk.looked();
      yield* desk.permission({ status: "resolved", resolvedAt: ago(0), decision: "decline" });
      const { asks, decisions } = yield* desk.looked();
      assert.deepEqual(asks, []);
      assert.deepEqual(
        decisions.map(({ asked, what }) => [asked, what]),
        [["rm -rf /work/old-tests", "Not allowed"]],
      );
    }),
  ),
);

const PURPOSE = { why: "Every bank works.", motto: "All six.", doneWhen: "Six are green." };

it.effect("writes once why a session exists, and never over the user's own words", () =>
  withDesk({ purpose: { found: true, ...PURPOSE } }, (desk) =>
    Effect.gen(function* () {
      const other = ThreadId.make("other");
      const mine = { why: "Mine.", motto: "", doneWhen: "" };
      yield* desk.thread(other);
      yield* desk.notes.change({ type: "purpose", threadId: other, purpose: mine });
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30, "agent");
      yield* desk.looked(other);
      yield* desk.looked();
      const { purposes } = yield* desk.looked();
      assert.deepEqual(purposes, { [other]: mine, [SESSION]: PURPOSE });
      assert.lengthOf(desk.calls, 1);
      assert.include(desk.calls[0]!.prompt, TASK);
    }),
  ),
);

it.effect("asks for a purpose again only after a new message of the user", () =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says("hello", 30);
      yield* desk.looked();
      yield* desk.looked();
      assert.lengthOf(desk.calls, 1);
      yield* desk.says(TASK, 20);
      assert.deepEqual((yield* desk.looked()).purposes, {});
      assert.lengthOf(desk.calls, 2);
    }),
  ),
);
