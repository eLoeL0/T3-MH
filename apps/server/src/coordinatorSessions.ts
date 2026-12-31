import { type EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as CoordinatorMap from "./coordinatorMap.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import { forkParked } from "./serverActivation.ts";

/** How the server reads the sessions on the user's map. */
export const make = Effect.fn("CoordinatorSessions.make")(function* (environmentId: EnvironmentId) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const map = yield* CoordinatorMap.CoordinatorMapService;

  const member = `${environmentId}:`;
  const all = map
    .subscribe()
    .pipe(
      Stream.map(({ members }) =>
        members.flatMap(({ key }) =>
          key.startsWith(member) ? [ThreadId.make(key.slice(member.length))] : [],
        ),
      ),
    );
  const members = all.pipe(
    Stream.runHead,
    Effect.map(Option.getOrElse((): ReadonlyArray<ThreadId> => [])),
  );

  /** Null when the user does not have it on the map. */
  const shellOf = Effect.fn("CoordinatorSessions.shellOf")(function* (threadId: ThreadId) {
    return (yield* members).includes(threadId) ? yield* projections.getThreadShell(threadId) : null;
  });

  const usersMessages = (threadId: ThreadId) =>
    projections
      .getThreadRecords(threadId, ["messages"], { messageRoles: ["user"] })
      .pipe(Effect.map(({ messages }) => messages));

  const lastReport = Effect.fn("CoordinatorSessions.lastReport")(function* (
    threadId: ThreadId,
    runId?: string,
  ) {
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRoles: ["assistant"],
      ...(runId === undefined ? { recentMessageLimit: 1 } : { messageRunIds: [RunId.make(runId)] }),
    });
    return messages.findLast(({ text }) => text.trim() !== "")?.text ?? "";
  });

  /** `lookAtAll` first, then only the sessions that came or went. */
  const onChange = (
    lookAtAll: Effect.Effect<void>,
    look: (threadId: ThreadId) => Effect.Effect<void>,
  ) => {
    let before: ReadonlySet<ThreadId> | null = null;
    return forkParked(
      all.pipe(
        Stream.runForEach((threadIds) => {
          const old = before;
          const now = new Set(threadIds);
          before = now;
          return old === null
            ? lookAtAll
            : Effect.forEach(now.symmetricDifference(old), look, { discard: true });
        }),
      ),
    );
  };

  return { members, shellOf, usersMessages, lastReport, onChange };
});
