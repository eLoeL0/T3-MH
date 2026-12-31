import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CheckpointScopeId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../src/config.ts";
import * as CoordinatorMap from "../src/coordinatorMap.ts";
import * as CoordinatorNotes from "../src/coordinatorNotes.ts";
import * as MilestoneHub from "../src/milestones/MilestoneHub.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import {
  checkpointCapturedEvent,
  checkpointScopeCreatedEvent,
  makeCheckpoint,
  makeCheckpointScope,
} from "./CheckpointFixtures.ts";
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
} from "./PersistenceFixtures.ts";

export const NOW = Date.parse("2026-12-31T10:00:00.000Z");
export const ago = (minutes: number) => DateTime.makeUnsafe(NOW - minutes * 60_000);
export const HERE = EnvironmentId.make("here");
export const SHOP = ProjectId.make("project:shop");
export const SESSION = ThreadId.make("session");
export const RUN = RunId.make("run-1");
export const REQUEST = RuntimeRequestId.make("request-1");

/** What the coordinator's reactors read: sessions, the map, the notebook. No provider. */
export const layerCoordinatorWorld = (prefix: string) =>
  Layer.mergeAll(
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    CoordinatorMap.layer,
    CoordinatorNotes.layer,
    MilestoneHub.layer,
  ).pipe(
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );

/** Lets sessions on the user's map live: they start, talk, end a turn and ask. */
export const makeCoordinatorSessions = Effect.gen(function* () {
  yield* TestClock.setTime(NOW);
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const map = yield* CoordinatorMap.CoordinatorMapService;
  let made = 0;
  const next = (kind: string) => `${kind}:${++made}`;
  const apply = (event: OrchestrationV2DomainEvent) => store.apply(event).pipe(Effect.orDie);

  const threadOf = (id: ThreadId, over?: Partial<OrchestrationV2AppThread>) =>
    makeThread(id, ago(60), { projectId: SHOP, title: "Import", ...over });
  const thread = (id: ThreadId, over?: Partial<OrchestrationV2AppThread>) =>
    apply(threadCreatedEvent(next("thread"), threadOf(id, over))).pipe(
      Effect.andThen(map.change({ type: "add", keys: [`${HERE}:${id}`] })),
      Effect.orDie,
      Effect.as(id),
    );
  const on = (session: ThreadId) => {
    const says = (
      text: string,
      minutes: number,
      by: "user" | "agent" = "user",
      run: RunId | null = null,
    ) =>
      apply(
        messageUpdatedEvent(
          next("said"),
          makeMessage(session, MessageId.make(next("message")), ago(minutes), {
            role: "user",
            text,
            runId: run,
            createdBy: by,
            creationSource: by === "user" ? "web" : "mcp",
          }),
        ),
      );
    /** A turn that ends with this message. */
    const ends = Effect.fnUntraced(function* (
      text: string,
      minutes: number,
      run: RunId = RUN,
      status: OrchestrationV2Run["status"] = "completed",
    ) {
      yield* apply(
        runEvent(
          next("run"),
          "run.updated",
          makeRun(session, run, ago(minutes), { status, ordinal: ++made }),
        ),
      );
      yield* apply(
        messageUpdatedEvent(
          next("report"),
          makeMessage(session, MessageId.make(next("message")), ago(minutes), { text, runId: run }),
        ),
      );
    });
    const request = (
      kind: OrchestrationV2RuntimeRequest["kind"],
      over: Partial<OrchestrationV2RuntimeRequest> = {},
    ) =>
      apply({
        id: EventId.make(next("request")),
        type: "runtime-request.updated",
        threadId: session,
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
    const asksInRun = Effect.fnUntraced(function* () {
      yield* ends("I need one thing from you.", 2, RUN, "running");
      yield* apply(
        nodeUpdatedEvent(
          next("node"),
          makeNode(session, NodeId.make("node-1"), ago(1), { runId: RUN }),
        ),
      );
    });
    const form = Effect.fnUntraced(function* (
      questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
      over?: Partial<OrchestrationV2RuntimeRequest>,
    ) {
      yield* asksInRun();
      yield* apply(
        turnItemUpdatedEvent(
          next("item"),
          makeTurnItem(session, TurnItemId.make("item-1"), ago(1), {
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
    });
    const permission = Effect.fnUntraced(function* (
      over?: Partial<OrchestrationV2RuntimeRequest>,
      prompt = "rm -rf /work/old-tests",
    ) {
      yield* asksInRun();
      yield* apply(
        turnItemUpdatedEvent(
          next("item"),
          makeTurnItem(session, TurnItemId.make("item-1"), ago(1), {
            type: "approval_request",
            requestId: REQUEST,
            requestKind: "command",
            prompt,
            runId: RUN,
            nodeId: NodeId.make("node-1"),
            status: "waiting",
          }),
        ),
      );
      yield* request("command", over);
    });
    /** The files that this turn changed, as Git saw them after it. */
    const changed = Effect.fnUntraced(function* (
      files: ReadonlyArray<string>,
      minutes: number,
      run: RunId = RUN,
    ) {
      const scope = makeCheckpointScope(
        session,
        CheckpointScopeId.make(next("scope")),
        ago(minutes),
      );
      yield* apply(checkpointScopeCreatedEvent(next("scoped"), scope));
      yield* apply(
        checkpointCapturedEvent(
          next("captured"),
          makeCheckpoint(session, scope.id, 1, ago(minutes), {
            runId: run,
            files: files.map((path) => ({ path, kind: "modified", additions: 30, deletions: 4 })),
          }),
        ),
      );
    });
    /** The session's own list. The tasks in `open` are not done. */
    const tasks = (
      open: ReadonlyArray<string>,
      done: ReadonlyArray<string>,
      minutes: number,
      run: RunId = RUN,
    ) =>
      apply({
        id: EventId.make(next("plan")),
        type: "plan.updated",
        threadId: session,
        runId: run,
        occurredAt: ago(minutes),
        payload: {
          id: PlanId.make(`plan:${run}`),
          threadId: session,
          runId: run,
          nodeId: NodeId.make(`node:${run}`),
          status: "active",
          kind: "todo_list",
          steps: [
            ...done.map((text) => ({ id: text, text, status: "completed" as const })),
            ...open.map((text) => ({ id: text, text, status: "pending" as const })),
          ],
        },
      });
    /** The user does not want to see it for so many minutes from `NOW`. */
    const snoozed = (minutes: number) =>
      apply({
        id: EventId.make(next("snoozed")),
        type: "thread.snoozed",
        threadId: session,
        occurredAt: ago(0),
        payload: threadOf(session, { snoozedAt: ago(0), snoozedUntil: ago(-minutes) }),
      });
    /** A card that waits for the user after its run, and that a new run takes away. */
    const linkCard = (minutes: number, run: RunId = RUN) =>
      apply(
        turnItemUpdatedEvent(
          next("item"),
          makeTurnItem(session, TurnItemId.make("link-1"), ago(minutes), {
            type: "link_request",
            reason: "It needs the other computer.",
            linkStatus: "pending",
            runId: run,
            nodeId: NodeId.make("node-1"),
            status: "waiting",
          }),
        ),
      );
    return { says, ends, form, permission, changed, tasks, snoozed, linkCard };
  };
  return { apply, next, thread, on, ...on(SESSION) };
});
export type CoordinatorSessions = Effect.Success<typeof makeCoordinatorSessions>;
