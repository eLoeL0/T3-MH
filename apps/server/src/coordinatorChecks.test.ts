import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CHECKER_WORKFLOW,
  type CoordinatorMapError,
  makeCoordinatorThreadId,
} from "@t3tools/contracts/coordinatorMap";
import type {
  CoordinatorAsk,
  CoordinatorCheck,
  CoordinatorNotes as Notebook,
  CoordinatorNotesError,
} from "@t3tools/contracts/coordinatorNotes";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { CheckReading } from "@t3tools/shared/coordinatorCheck";
import { withAsk, withCheck } from "@t3tools/shared/coordinatorNotes";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  ago,
  type CoordinatorSessions,
  HERE,
  layerCoordinatorWorld,
  makeCoordinatorSessions,
  REQUEST,
  RUN,
  SESSION,
} from "../testkit/CoordinatorSessions.ts";
import { makeRun, runEvent } from "../testkit/PersistenceFixtures.ts";
import * as CoordinatorChecks from "./coordinatorChecks.ts";
import * as CoordinatorMap from "./coordinatorMap.ts";
import * as CoordinatorNotes from "./coordinatorNotes.ts";
import type * as ThreadLaunch from "./orchestration-v2/ThreadLaunchService.ts";
import type * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";

const COORDINATOR = makeCoordinatorThreadId("chat");
const CLAUDE = ProviderInstanceId.make("claude_work");
const TASK = "Make the cart total right on the phone, please.";
const DONE = "**Done: the cart total is right.** <sure proven>Four tests passed</sure>";
const FILES = ["src/cart.ts", "src/cart.test.ts", "src/total.ts"];
const FAULT = {
  what: "The total is wrong with two vouchers.",
  how: "Add two vouchers. 8 is shown.",
};

const good: CheckReading = {
  verdict: "good",
  summary: "The total is right on the phone and on the laptop.",
  proof: ["I put three things into the cart, and the total was 30."],
  faults: [],
  pictures: [],
};
const faulty: CheckReading = { ...good, verdict: "faults", faults: [FAULT] };
const run = (number: number) => RunId.make(`run-${number}`);

type WorldError = CoordinatorMapError | CoordinatorNotesError;

interface World {
  /** What the checker hands in, by the number of the check. `lost` is a run without a result. */
  readonly checker?: (check: number) => Effect.Effect<CheckReading | "lost">;
  /** What Git says about the session's own folder, each time that it is asked. */
  readonly folder?: (look: number) => string;
  readonly sending?: Effect.Effect<void, never>;
  readonly isCapturing?: () => boolean;
}

interface Desk extends CoordinatorSessions {
  readonly checks: CoordinatorChecks.CoordinatorChecks["Service"];
  readonly notes: CoordinatorNotes.CoordinatorNotesService["Service"];
  readonly map: CoordinatorMap.CoordinatorMapService["Service"];
  readonly launched: ReadonlyArray<ThreadLaunch.ThreadLaunchInput>;
  readonly stopped: ReadonlyArray<ThreadId>;
  readonly sent: ReadonlyArray<ThreadManagement.ThreadManagementSendInput>;
  readonly happens: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  readonly still: Effect.Effect<Notebook>;
  /** Looks at the session and waits until nothing is left to do. */
  readonly looked: (threadId?: ThreadId) => Effect.Effect<Notebook>;
  readonly until: (is: (notes: Notebook) => boolean) => Effect.Effect<Notebook>;
  /** The user asked for something, and the session says that it did it. */
  readonly finished: (number?: number, minutes?: number, message?: string) => Effect.Effect<void>;
}

/** A server that already checks. The checker is a script, so nothing costs money. */
const withDesk = <E, R>(
  world: World,
  body: (desk: Desk) => Effect.Effect<void, E, R | Scope.Scope>,
) => {
  const quiescence = Quiescence.makeController();
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  const stopped: Array<ThreadId> = [];
  const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
  let looks = 0;
  return Effect.gen(function* () {
    const sessions = yield* makeCoordinatorSessions;
    const notes = yield* CoordinatorNotes.CoordinatorNotesService;
    const map = yield* CoordinatorMap.CoordinatorMapService;
    const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
    const checks = yield* CoordinatorChecks.make({
      environmentId: HERE,
      projectTitle: () => Effect.succeed("Shop"),
      isClaude: (instanceId) => Effect.succeed(instanceId === CLAUDE),
      stateOf: () => Effect.sync(() => world.folder?.(++looks) ?? "same"),
      launches: {
        launch: (input) =>
          Effect.sync(() => {
            if (!launched.some(({ commandId }) => commandId === input.commandId)) {
              launched.push(input);
            }
            const id = RunId.make(`checker-run-${launched.indexOf(input) + 1}`);
            const userMessageId = input.initialMessage!.messageId!;
            const runs = [{ ...makeRun(input.threadId!, id, ago(0)), userMessageId }];
            return { threadId: input.threadId!, projection: { runs } } as never;
          }),
      },
      threads: {
        hasUnsettledCheckpointCapture: () => Effect.sync(() => world.isCapturing?.() ?? false),
        streamReactorEvents: () => Stream.fromPubSub(events),
        sendToThread: (input) =>
          (world.sending ?? Effect.void).pipe(
            Effect.andThen(Effect.sync(() => sent.push(input))),
            Effect.as({} as ThreadManagement.ThreadManagementSendResult),
          ),
        interruptThread: ({ threadId }) =>
          Effect.sync(() => {
            stopped.push(threadId);
            return { type: "no_active_run" as const };
          }),
        waitForThread: ({ threadId, runId }) =>
          Effect.gen(function* () {
            const number = launched.findIndex((input) => input.threadId === threadId) + 1;
            const reading = yield* world.checker?.(number) ?? Effect.succeed(good);
            const ended: OrchestrationV2Run = {
              ...makeRun(threadId, runId!, ago(0)),
              ...(reading === "lost"
                ? { status: "failed" as const }
                : { output: { value: reading as never, submittedAt: ago(0) } as never }),
            };
            return { threadId, run: ended, timedOut: false };
          }),
      },
    });
    yield* notes.modify((now) => [
      undefined,
      { ...now, checking: { ...now.checking, from: DateTime.formatIso(ago(600)) } },
    ]);
    yield* checks.start();
    const still = quiescence.awaitIdle.pipe(
      // `awaitIdle` resumes inside its own notify loop, which would release the next waiter too.
      Effect.andThen(Effect.yieldNow),
      Effect.andThen(notes.get),
    );
    const finished: Desk["finished"] = Effect.fnUntraced(function* (
      number = 1,
      minutes = 2,
      message = DONE,
    ) {
      yield* sessions.ends(message, minutes, run(number));
      yield* sessions.changed(FILES, minutes, run(number));
    });
    yield* body({
      ...sessions,
      checks,
      notes,
      map,
      launched,
      stopped,
      sent,
      still,
      finished,
      happens: (event) => PubSub.publish(events, event).pipe(Effect.asVoid),
      looked: (threadId = SESSION) => checks.look(threadId).pipe(Effect.andThen(still)),
      until: (is) =>
        notes.subscribe().pipe(Stream.filter(is), Stream.runHead, Effect.map(Option.getOrThrow)),
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(layerCoordinatorWorld("coordinator-checks-")),
    Effect.provideService(Quiescence.Quiescence, quiescence.tracker),
  );
};

const inTurn =
  (...readings: ReadonlyArray<CheckReading | "lost">) =>
  (check: number) =>
    Effect.succeed(readings[Math.min(check, readings.length) - 1]!);

const stateOf = ({ checks }: Notebook, threadId = SESSION) =>
  checks.find((check) => check.threadId === threadId)?.state;

const ask = (over: Partial<CoordinatorAsk>): CoordinatorAsk => ({
  threadId: SESSION,
  askId: RUN,
  at: DateTime.formatIso(ago(1)),
  state: "reading",
  needsUser: false,
  cards: [],
  ...over,
});

it.effect("lets an agent that never saw the chat check finished work, and only once", () =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(COORDINATOR, {
        modelSelection: {
          instanceId: CLAUDE,
          model: "big",
          options: [{ id: "effort", value: "max" }],
        },
      });
      yield* desk.thread(SESSION, { worktreePath: "/work/shop-cart", branch: "cart" });
      yield* desk.says(TASK, 30);
      yield* desk.tasks(["Tell the team"], ["Mend the total"], 2);
      yield* desk.finished();
      const { checks, checking, decisions } = yield* desk.looked();
      assert.lengthOf(desk.launched, 1);
      const [launch] = desk.launched;
      assert.deepInclude(launch, {
        threadId: checks[0]!.checkerId!,
        title: "Check: Import",
        modelSelection: {
          instanceId: CLAUDE,
          model: "big",
          options: [{ id: "effort", value: "high" }],
        },
        workspaceStrategy: { type: "existing_worktree", worktreePath: "/work/shop-cart" },
        launchedFrom: { threadId: SESSION, title: "Import" },
        createdBy: "system",
        creationSource: "server",
      });
      assert.equal(launch!.workflowRun?.workflow, CHECKER_WORKFLOW);
      assert.isDefined(launch!.initialMessage?.outputSchema);
      const prompt = launch!.initialMessage!.text;
      for (const part of [TASK, "the cart total is right", "src/total.ts", "Tell the team"]) {
        assert.include(prompt, part);
      }
      assert.notInclude(prompt, "Mend the total");
      assert.deepInclude(checks[0], {
        threadId: SESSION,
        runId: RUN,
        round: 1,
        state: "good",
        summary: good.summary,
        proof: good.proof,
      });
      assert.lengthOf(checking.started, 1);
      assert.deepEqual([decisions, desk.sent], [[], []]);

      yield* desk.looked();
      assert.lengthOf(desk.launched, 1);
    }),
  ),
);

it.effect.each<{
  readonly name: string;
  readonly before: (desk: Desk) => Effect.Effect<unknown, WorldError>;
}>([
  { name: "it changed no file", before: (desk) => desk.ends(DONE, 2) },
  { name: "it does not say that it is finished", before: (desk) => desk.finished(1, 2, "Hm.") },
  {
    name: "it still works",
    before: (desk) => desk.finished().pipe(Effect.andThen(desk.ends("", 1, run(2), "running"))),
  },
  {
    name: "it ended before the checks began",
    before: (desk) => desk.finished(1, 601),
  },
  {
    name: "the user took it off the map",
    before: (desk) =>
      desk
        .finished()
        .pipe(Effect.andThen(desk.map.change({ type: "remove", keys: [`${HERE}:${SESSION}`] }))),
  },
  {
    name: "the user switched the checks off",
    before: (desk) =>
      desk.finished().pipe(Effect.andThen(desk.notes.change({ type: "switch", checks: false }))),
  },
  {
    name: "only the user can answer its question",
    before: (desk) =>
      desk
        .finished(1, 2, `${DONE}\n\nShall I merge it?`)
        .pipe(
          Effect.andThen(
            desk.notes.modify((now) => [
              undefined,
              withAsk(now, ask({ state: "ready", needsUser: true })),
            ]),
          ),
        ),
  },
])("checks nothing when $name", ({ before }) =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 700);
      yield* before(desk);
      yield* desk.looked();
      assert.lengthOf(desk.launched, 0);
    }),
  ),
);

it.effect("waits until the changed files are known", () => {
  let isCapturing = true;
  return withDesk({ isCapturing: () => isCapturing }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.ends(DONE, 2);
      assert.isUndefined(stateOf(yield* desk.looked()));
      isCapturing = false;
      yield* desk.changed(FILES, 1);
      yield* desk.happens(runEvent("seen", "run.updated", makeRun(SESSION, RUN, ago(2))));
      assert.equal(stateOf(yield* desk.until((now) => stateOf(now) === "good")), "good");
    }),
  );
});

it.effect("sends faults back, checks again, and asks the user after the third round", () =>
  withDesk({ checker: inTurn(faulty) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(COORDINATOR);
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.finished(1, 20);
      const first = yield* desk.looked();
      assert.deepInclude(first.checks[0], { state: "faults", round: 1, faults: [FAULT] });
      assert.deepInclude(first.decisions[0], { by: "coordinator", step: "faults" });
      assert.deepInclude(desk.sent[0], {
        threadId: SESSION,
        senderThreadId: COORDINATOR,
        mode: "auto",
        createdBy: "agent",
        creationSource: "server",
      });
      assert.include(desk.sent[0]!.text, FAULT.how);

      // It changed nothing, so that it can say why a fault is none. That is checked too.
      yield* desk.ends(DONE, 15, run(2));
      const second = yield* desk.looked();
      assert.deepInclude(second.checks[0], { state: "faults", round: 2 });
      assert.deepEqual(second.checks[0]!.earlier, [{ summary: faulty.summary, faults: [FAULT] }]);
      assert.include(desk.launched[1]!.initialMessage!.text, FAULT.what);

      yield* desk.finished(3, 10);
      const third = yield* desk.looked();
      assert.deepInclude(third.checks[0], { state: "stuck", round: 3, faults: [FAULT] });
      assert.lengthOf(desk.sent, 2);
      assert.lengthOf(third.decisions, 2);

      // It goes on by itself. The user still has to decide, so there is no fourth round.
      yield* desk.finished(4, 8);
      assert.deepInclude((yield* desk.looked()).checks[0], { state: "stuck", runId: run(4) });
      assert.lengthOf(desk.launched, 3);

      yield* desk.says("Try once more.", 6);
      yield* desk.finished(5, 5);
      assert.deepInclude((yield* desk.looked()).checks[0], {
        state: "faults",
        round: 1,
        earlier: [],
      });
    }),
  ),
);

it.effect("checks new work of the same task after a good result, from the first round", () =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.finished(1, 2);
      yield* desk.looked();
      yield* desk.ends(DONE, 1, run(2));
      assert.deepInclude((yield* desk.looked()).checks[0], { runId: RUN });
      yield* TestClock.adjust("10 minutes");
      yield* desk.ends(DONE, -11, run(3));
      yield* desk.changed(["src/voucher.ts"], -11, run(3));
      assert.deepInclude((yield* desk.looked()).checks[0], { runId: run(3), round: 1 });
      const prompt = desk.launched[1]!.initialMessage!.text;
      assert.include(prompt, "src/voucher.ts");
      assert.notInclude(prompt, "src/cart.ts");
    }),
  ),
);

it.effect.each<{ readonly name: string; readonly world: World }>([
  { name: "the checker ends without a result", world: { checker: inTurn("lost") } },
  { name: "it says good and shows no proof", world: { checker: inTurn({ ...good, proof: [] }) } },
  {
    name: "the checker changed the session's files",
    world: { folder: (look) => `state ${look}` },
  },
])("calls the work not checked when $name", ({ world }) =>
  withDesk(world, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION, { worktreePath: "/work/shop-cart" });
      yield* desk.says(TASK, 30);
      yield* desk.finished();
      const { checks } = yield* desk.looked();
      assert.equal(checks[0]?.state, "unsure");
      assert.isNotEmpty(checks[0]!.summary);
      assert.lengthOf(desk.sent, 0);

      yield* desk.notes.change({ type: "check-again", threadId: SESSION });
      yield* desk.until((now) => stateOf(now) === "unsure");
      assert.lengthOf(desk.launched, 2);
    }),
  ),
);

it.effect("calls the work not checked when the faults do not get through", () =>
  withDesk({ checker: inTurn(faulty), sending: Effect.die("gone") }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.finished();
      const { checks, decisions } = yield* desk.looked();
      assert.deepInclude(checks[0], { state: "unsure", faults: [FAULT] });
      assert.deepEqual(decisions, []);
    }),
  ),
);

it.effect.each<{
  readonly name: string;
  readonly end: (desk: Desk) => Effect.Effect<unknown, WorldError>;
  readonly state: CoordinatorCheck["state"] | undefined;
}>([
  {
    name: "the session goes on",
    end: (desk) =>
      desk.ends("", 0, run(2), "running").pipe(Effect.andThen(desk.checks.look(SESSION))),
    state: "unsure",
  },
  {
    name: "the user switches the checks off",
    end: (desk) => desk.notes.change({ type: "switch", checks: false }),
    state: undefined,
  },
  { name: "it takes too long", end: () => TestClock.adjust("46 minutes"), state: "unsure" },
  {
    name: "it waits for a person",
    end: (desk) =>
      desk.happens({
        type: "runtime-request.updated",
        threadId: desk.launched[0]!.threadId!,
        payload: { id: REQUEST, status: "pending" },
      } as never),
    state: "unsure",
  },
])("stops the checker when $name", ({ end, state }) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const checker = () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
    yield* withDesk({ checker }, (desk) =>
      Effect.gen(function* () {
        yield* desk.thread(SESSION);
        yield* desk.says(TASK, 30);
        yield* desk.finished();
        yield* desk.checks.look(SESSION);
        yield* Deferred.await(started);
        yield* end(desk);
        assert.equal(stateOf(yield* desk.still), state);
        assert.deepEqual(desk.stopped, [desk.launched[0]!.threadId!]);
        assert.lengthOf(desk.sent, 0);
      }),
    );
  }),
);

it.effect("checks two sessions at a time, and stops at the day's limit until there is room", () =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    yield* withDesk({ checker: () => Deferred.await(ready).pipe(Effect.as(good)) }, (desk) =>
      Effect.gen(function* () {
        yield* desk.notes.change({ type: "check-limit", perDay: 3 });
        const ids = [1, 2, 3, 4].map((number) => ThreadId.make(`session-${number}`));
        for (const [index, id] of ids.entries()) {
          yield* desk.thread(id);
          const session = desk.on(id);
          yield* session.says(TASK, 30);
          yield* session.ends(DONE, 9 - index, run(10 + index));
          yield* session.changed(FILES, 9 - index, run(10 + index));
          yield* desk.checks.look(id);
          yield* desk.until((now) => stateOf(now, id) !== undefined);
        }
        const busy = yield* desk.until((now) => stateOf(now, ids[1]) === "checking");
        assert.deepEqual(
          ids.map((id) => stateOf(busy, id)).filter((state) => state === "checking").length,
          2,
        );
        assert.lengthOf(desk.launched, 2);

        yield* Deferred.succeed(ready, undefined);
        const full = yield* desk.still;
        assert.deepEqual(
          ids.map((id) => stateOf(full, id)),
          ["good", "good", "good", "held"],
        );
        yield* TestClock.adjust("24 hours");
        yield* desk.until((now) => stateOf(now, ids[3]) === "good");
      }),
    );
  }),
);

it.effect("starts what was held when the user wants more checks today", () =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.notes.modify((now) => [
        undefined,
        {
          ...now,
          checking: { ...now.checking, perDay: 1, started: [DateTime.formatIso(ago(10))] },
        },
      ]);
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.finished();
      assert.equal(stateOf(yield* desk.looked()), "held");
      yield* desk.notes.change({ type: "check-more" });
      yield* desk.until((now) => stateOf(now) === "good");
    }),
  ),
);

it.effect.each([
  { name: "takes the result of the same checker", outcome: good, launches: 1 },
  { name: "starts again when that checker is gone", outcome: "lost" as const, launches: 2 },
])("after a server start it $name", ({ outcome, launches }) =>
  withDesk({ checker: inTurn(outcome, good) }, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.finished();
      const checkerId = ThreadId.make("check:before");
      yield* desk.notes.modify((now) => [
        undefined,
        withCheck(now, {
          threadId: SESSION,
          runId: RUN,
          since: "",
          after: "2026-12-31T00:00:00.000Z",
          round: 2,
          state: "checking",
          checkerId,
          at: DateTime.formatIso(ago(1)),
          summary: "",
          proof: [],
          pictures: [],
          faults: [],
          earlier: [],
        }),
      ]);
      const { checks } = yield* desk.until((now) => stateOf(now) === "good");
      assert.equal(checks[0]!.round, 2);
      assert.equal(desk.launched[0]!.threadId, checkerId);
      assert.lengthOf(desk.launched, launches);
    }),
  ),
);

it.effect("lets the coordinator read the question of a finished session first", () =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.finished(1, 2, `${DONE}\n\n## Options\n1. Merge it\n2. Leave it`);
      assert.equal(stateOf(yield* desk.looked()), "waiting");
      yield* desk.notes.modify((now) => [undefined, withAsk(now, ask({}))]);
      assert.equal(stateOf(yield* desk.looked()), "waiting");
      yield* desk.notes.modify((now) => [undefined, withAsk(now, ask({ state: "ready" }))]);
      yield* desk.until((now) => stateOf(now) === "good");
    }),
  ),
);

it.effect("gives a question that needs the user the way, also when a check already waits", () =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.finished(1, 2, `${DONE}\n\n## Options\n1. Merge it\n2. Leave it`);
      yield* desk.looked();
      yield* desk.notes.modify((now) => [
        undefined,
        withAsk(now, ask({ state: "ready", needsUser: true })),
      ]);
      yield* desk.until((now) => stateOf(now) === "unsure");
      assert.lengthOf(desk.launched, 0);
    }),
  ),
);

it.effect("tells a session that stopped in the middle once what is still open", () =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.tasks(["Test it on the phone"], ["Mend the total"], 2);
      yield* desk.ends("I mended the total.", 2);
      const { decisions, checks } = yield* desk.looked();
      assert.deepInclude(decisions[0], { by: "coordinator", step: "go-on" });
      assert.include(desk.sent[0]!.text, "Test it on the phone");
      assert.notInclude(desk.sent[0]!.text, "Mend the total");
      assert.deepEqual(checks, []);

      yield* desk.tasks(["Test it on the phone"], [], 1, run(2));
      yield* desk.ends("I could not.", 1, run(2));
      yield* desk.looked();
      assert.lengthOf(desk.sent, 1);
    }),
  ),
);

it.effect.each([
  { name: "asks the user", message: "Which phone do you mean?" },
  { name: "is blocked", message: "**Blocked: the phone is not connected.**" },
  { name: "waits for its own work", message: "I test it now.\n\n⏳ **WAITING ON 1 OF 2 AGENTS**" },
])("does not push a session on that $name", ({ message }) =>
  withDesk({}, (desk) =>
    Effect.gen(function* () {
      yield* desk.thread(SESSION);
      yield* desk.says(TASK, 30);
      yield* desk.tasks(["Test it on the phone"], [], 2);
      yield* desk.ends(message, 2);
      yield* desk.looked();
      assert.lengthOf(desk.sent, 0);
    }),
  ),
);
