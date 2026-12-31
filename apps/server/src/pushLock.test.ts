import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { AgentChangesError, type AgentChangeTarget } from "@t3tools/contracts/agentChanges";
import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { makeCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import {
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../testkit/PersistenceFixtures.ts";
import type * as AgentChanges from "./agentChanges.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as PushLock from "./pushLock.ts";

const NOW = Date.parse("2026-12-31T10:00:00.000Z");
const projectId = ProjectId.make("project:shop");

const layerStore = Layer.provideMerge(
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  SqlitePersistence.layerMemory,
);

interface Said {
  readonly text: string;
  readonly minutesAgo: number;
  readonly by?: "agent" | "assistant" | "alarm" | "answer" | "coordinator";
  /** Each message starts a turn of its own unless it names one. */
  readonly run?: string;
  /** Said in the session that started this one. */
  readonly above?: true;
}

interface World {
  /** The session above is the coordinator. */
  readonly underCoordinator?: true;
  readonly said: ReadonlyArray<Said>;
  readonly queuedRun?: string;
  readonly place?: Partial<AgentChanges.PushPlace> | "unreadable" | null;
}

// The tests share one database, so each question gets sessions of its own.
let asked = 0;

const seed = Effect.fnUntraced(function* ({ said, queuedRun, underCoordinator }: World) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = DateTime.makeUnsafe(NOW);
  const name = `${++asked}`;
  const parentThreadId = underCoordinator
    ? makeCoordinatorThreadId(name)
    : ThreadId.make(`thread:parent:${name}`);
  const threadId = ThreadId.make(`thread:child:${name}`);
  yield* store.apply(threadCreatedEvent(`parent:${name}`, makeThread(parentThreadId, now)));
  yield* store.apply(
    threadCreatedEvent(
      `child:${name}`,
      makeThread(threadId, now, {
        lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: parentThreadId },
      }),
    ),
  );
  for (const [index, { text, minutesAgo, by, run, above }] of said.entries()) {
    const thread = above ? parentThreadId : threadId;
    const at = DateTime.makeUnsafe(NOW - minutesAgo * 60_000);
    const runId = RunId.make(`run:${name}:${run ?? index}`);
    const status = run !== undefined && run === queuedRun ? "queued" : "running";
    yield* store.apply(
      runEvent(
        `run:${name}:${index}`,
        "run.updated",
        makeRun(thread, runId, at, { ordinal: index + 1, status }),
      ),
    );
    const kind = by === "answer" ? "async-answer" : "message";
    yield* store.apply(
      messageUpdatedEvent(
        `message:${name}:${index}`,
        makeMessage(thread, MessageId.make(`${kind}:${name}:${index}`), at, {
          runId,
          text,
          role: by === "assistant" ? "assistant" : "user",
          createdBy:
            by === "agent" || by === "assistant" || by === "coordinator" ? "agent" : "user",
          creationSource:
            by === "alarm" || by === "coordinator" ? "server" : by === "agent" ? "mcp" : "web",
        }),
      ),
    );
  }
  return threadId;
});

/** Asks once, and tells what the changes list heard about it. */
const ask = Effect.fnUntraced(function* (
  world: World,
  wants: PushLock.PushQuestion["wants"],
  from?: ThreadId | null,
) {
  yield* TestClock.setTime(NOW);
  const threadId = yield* seed(world);
  const heard: Array<readonly ["refused" | "allowed", AgentChangeTarget, string]> = [];
  const owners: Array<string> = [];
  const lock = yield* PushLock.make({
    placeOf: () =>
      world.place === "unreadable"
        ? Effect.fail(new AgentChangesError({ message: "Could not read the projects." }))
        : Effect.succeed(
            world.place === null
              ? null
              : {
                  projectId,
                  locked: true,
                  branch: "feat/x",
                  dev: "dev",
                  production: "main",
                  ...world.place,
                },
          ),
    pushRefused: ({ target, sha, threadId: owner }) =>
      Effect.sync(() => void (heard.push(["refused", target, sha]), owners.push(owner))),
    pushAllowed: ({ target, sha, threadId: owner }) =>
      Effect.sync(() => void (heard.push(["allowed", target, sha]), owners.push(owner))),
  });
  const answer = yield* lock.ask({
    threadId: from === undefined ? threadId : from,
    checkout: "/work/shop",
    wants,
  });
  return { allowed: answer.allowed, message: answer.allowed ? "" : answer.message, heard, owners };
});

const push = (...branches: ReadonlyArray<string>): PushLock.PushQuestion["wants"] => ({
  type: "refs",
  refs: branches.map((branch) => ({ sha: `sha-${branch}`, remoteRef: `refs/heads/${branch}` })),
});

const ORDER_DEV: Said = { text: "push it to dev", minutesAgo: 5 };
const allowedCases: ReadonlyArray<readonly [string, World, PushLock.PushQuestion["wants"]]> = [
  ["a feature branch", { said: [] }, push("feat/x")],
  ["a tag", { said: [] }, { type: "refs", refs: [{ sha: "a", remoteRef: "refs/tags/v1" }] }],
  ["a folder that is no project", { said: [], place: null }, push("main")],
  ["an open lock", { said: [], place: { locked: false } }, push("main")],
  ["an order", { said: [ORDER_DEV] }, push("dev")],
  [
    "a feature branch when it cannot read the project",
    { said: [], place: "unreadable" },
    push("x"),
  ],
  [
    "a plain push it on main in a project that has nothing else",
    { said: [{ text: "push it", minutesAgo: 1 }], place: { dev: null, branch: "main" } },
    push("main"),
  ],
  [
    "the option the user picked",
    {
      said: [
        { text: "## Options\n1. Land it on dev (recommended)", minutesAgo: 9, by: "assistant" },
        { text: "1", minutesAgo: 5 },
        { text: "I start.", minutesAgo: 4, by: "assistant" },
      ],
    },
    push("dev"),
  ],
  [
    "an order, then a word about something else in the same turn",
    {
      said: [
        { ...ORDER_DEV, run: "a" },
        { text: "and make the title shorter", minutesAgo: 2, run: "a" },
      ],
    },
    push("dev"),
  ],
  [
    'an order that only a "cont" and a short question follow',
    {
      said: [ORDER_DEV, { text: "cont", minutesAgo: 3 }, { text: "is it live?", minutesAgo: 1 }],
    },
    push("dev"),
  ],
  [
    "an order from last night",
    { said: [{ text: "ship it when the night jobs end", minutesAgo: 11 * 60 }] },
    push("main"),
  ],
  [
    "an order while the next message still waits in the queue",
    { said: [ORDER_DEV, { text: "then fix the menu", minutesAgo: 1, run: "q" }], queuedRun: "q" },
    push("dev"),
  ],
  [
    "a helper, when the user ordered it from the session above",
    {
      said: [
        { ...ORDER_DEV, above: true },
        { text: "Do it.", minutesAgo: 1, by: "agent" },
      ],
    },
    push("dev"),
  ],
  [
    "an answer to the agent's question",
    { said: [{ text: "Where to?\nPush it to dev", minutesAgo: 1, by: "answer" }] },
    push("dev"),
  ],
  [
    "a merge on the host after an order for production",
    { said: [{ text: "ship it", minutesAgo: 1 }] },
    { type: "production" },
  ],
];

const refusedCases: ReadonlyArray<
  readonly [string, World, PushLock.PushQuestion["wants"], AgentChangeTarget]
> = [
  ["no order", { said: [{ text: "fix the menu", minutesAgo: 5 }] }, push("dev"), "dev"],
  ["production on an order for dev", { said: [ORDER_DEV] }, push("dev", "main"), "production"],
  [
    "a plain push it from a branch to main in a project without dev",
    { said: [{ text: "push it", minutesAgo: 1 }], place: { dev: null } },
    push("main"),
    "production",
  ],
  ["an old order", { said: [{ ...ORDER_DEV, minutesAgo: 12 * 60 + 1 }] }, push("dev"), "dev"],
  [
    "an order from the turn before",
    { said: [ORDER_DEV, { text: "now fix the menu", minutesAgo: 1 }] },
    push("dev"),
    "dev",
  ],
  [
    'an order from before the last request, after a "cont"',
    {
      said: [
        ORDER_DEV,
        { text: "now fix the menu", minutesAgo: 3 },
        { text: "cont", minutesAgo: 1 },
      ],
    },
    push("dev"),
    "dev",
  ],
  [
    'an order taken back before a "cont"',
    {
      said: [ORDER_DEV, { text: "wait", minutesAgo: 3 }, { text: "cont", minutesAgo: 1 }],
    },
    push("dev"),
    "dev",
  ],
  [
    "an order taken back in the same turn",
    {
      said: [
        { ...ORDER_DEV, run: "a" },
        { text: "wait", minutesAgo: 1, run: "a" },
      ],
    },
    push("dev"),
    "dev",
  ],
  ["another agent's word", { said: [{ ...ORDER_DEV, by: "agent" }] }, push("dev"), "dev"],
  ["an alarm's word", { said: [{ ...ORDER_DEV, by: "alarm" }] }, push("dev"), "dev"],
  [
    "the coordinator's answer in the user's name",
    {
      said: [
        { text: "fix the menu", minutesAgo: 9 },
        {
          text: 'Option 1: Push it to dev\n\nThe user\'s coordinator answered this for them, because it follows from their words: "push it to dev".',
          minutesAgo: 1,
          by: "coordinator",
        },
      ],
    },
    push("dev"),
    "dev",
  ],
  [
    "the words of the agent's own question",
    { said: [{ text: "Push it to dev.\nNot sure", minutesAgo: 1, by: "answer" }] },
    push("dev"),
    "dev",
  ],
  [
    "a merge on the host on an order for dev",
    { said: [ORDER_DEV] },
    { type: "production" },
    "production",
  ],
];

it.layer(layerStore)("PushLock", (it) => {
  it.effect.each(allowedCases)("allows %s", ([, world, wants]) =>
    Effect.gen(function* () {
      assert.equal((yield* ask(world, wants)).allowed, true);
    }),
  );

  it.effect.each(refusedCases)("stops %s, and the change asks for it", ([, world, wants, target]) =>
    Effect.gen(function* () {
      const { allowed, heard } = yield* ask(world, wants);
      assert.equal(allowed, false);
      assert.deepEqual(
        heard.map(([what, where]) => [what, where]),
        [["refused", target]],
      );
    }),
  );

  it.effect("tells the list what an allowed push carries, and nothing about a deleted branch", () =>
    Effect.gen(function* () {
      assert.deepEqual((yield* ask({ said: [ORDER_DEV] }, push("dev"))).heard, [
        ["allowed", "dev", "sha-dev"],
      ]);
      const gone = { type: "refs", refs: [{ sha: "0000", remoteRef: "refs/heads/dev" }] } as const;
      assert.deepEqual((yield* ask({ said: [ORDER_DEV] }, gone)).heard, []);
      assert.deepEqual((yield* ask({ said: [] }, gone)).heard, []);
    }),
  );

  it.effect("lists a helper's push under the session that the user talks to", () =>
    Effect.gen(function* () {
      const refused = yield* ask({ said: [] }, push("dev"));
      const allowed = yield* ask({ said: [{ ...ORDER_DEV, above: true }] }, push("dev"));
      for (const { owners } of [refused, allowed]) {
        assert.lengthOf(owners, 1);
        assert.match(owners[0]!, /^thread:parent:/);
      }
    }),
  );

  it.effect("takes no order from the coordinator's chat, where one word can mean any session", () =>
    Effect.gen(function* () {
      const said = [{ ...ORDER_DEV, above: true }] as const;
      assert.equal((yield* ask({ said }, push("dev"))).allowed, true);
      const { allowed, heard } = yield* ask({ said, underCoordinator: true }, push("dev"));
      assert.equal(allowed, false);
      assert.deepEqual(heard, [["refused", "dev", "sha-dev"]]);
    }),
  );

  it.effect("sends --no-verify back to the normal push, without a line in the list", () =>
    Effect.gen(function* () {
      const { allowed, message, heard } = yield* ask({ said: [ORDER_DEV] }, { type: "unseen" });
      assert.equal(allowed, false);
      assert.include(message, "without --no-verify");
      assert.deepEqual(heard, []);
    }),
  );

  it.effect("stays shut when it cannot tell who pushes, where, or what the user said", () =>
    Effect.gen(function* () {
      assert.equal(
        (yield* ask({ said: [ORDER_DEV], place: "unreadable" }, push("dev"))).allowed,
        false,
      );
      assert.equal((yield* ask({ said: [ORDER_DEV] }, push("dev"), null)).allowed, false);
      const unknown = ThreadId.make("thread:unknown");
      assert.equal((yield* ask({ said: [ORDER_DEV] }, push("dev"), unknown)).allowed, false);
    }),
  );
});
