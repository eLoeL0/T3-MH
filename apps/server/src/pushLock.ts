import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AgentChangeTarget } from "@t3tools/contracts/agentChanges";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import { isCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import { onlyCarriesOn, orderedTargets } from "@t3tools/shared/pushOrder";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AgentChanges from "./agentChanges.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";

/** Long enough for "ship it when the night jobs end", and no order is left the next evening. */
const ORDER_LASTS = Duration.hours(12);
const RECENT_MESSAGES = 100;
const MAX_PARENTS = 5;
const NO_COMMIT = /^0+$/;
/** The same names as in the hook, for a project that nobody can read. */
const USUALLY_SHARED = /^refs\/heads\/(?:dev|develop|main|master|production)$/;

/** One line that Git gives a `pre-push` hook. */
export interface PushedRef {
  readonly sha: string;
  readonly remoteRef: string;
}

export interface PushQuestion {
  /** Null when the process does not say which session it belongs to. */
  readonly threadId: ThreadId | null;
  readonly checkout: string;
  readonly wants:
    | { readonly type: "refs"; readonly refs: ReadonlyArray<PushedRef> }
    /** Goes live without `pre-push`: a merge on the host, a deploy command. */
    | { readonly type: "production" }
    /** `--no-verify`, so nobody sees where it goes. */
    | { readonly type: "unseen" };
}

export type PushAnswer =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string };

const ALLOWED: PushAnswer = { allowed: true };

/** Decides whether an agent may push to a project's dev or production branch. */
export class PushLock extends Context.Service<
  PushLock,
  { readonly ask: (question: PushQuestion) => Effect.Effect<PushAnswer> }
>()("t3/pushLock") {}

const refusal = (target: AgentChangeTarget, branch: string | null) =>
  [
    `T3 Code stopped this: ${branch === null ? "it goes to production" : `"${branch}" is ${target === "dev" ? "the dev branch" : "production"}`}, and the user's last message does not order that.`,
    "This is the user's lock, not a fault. Do not go around it: no --no-verify, no other remote or branch name, no merge on the host.",
    "The change now waits in the user's Changes view with a Push button. If you have not described it there, call t3_change_report now. Finish what does not need the push. Then end your turn and say in one line that it waits for their push.",
    `When the user presses Push or writes for example "push it to ${target}", run the same command again.`,
  ].join("\n");

const UNSEEN =
  "T3 Code stopped this: with --no-verify it cannot see where the push goes, and this project's dev and production branches are locked. Push again without --no-verify.";

/** Typed by a person in a client. Schedules, alarms and other agents write as `server` or `mcp`. */
export const isUsersWord = (message: OrchestrationV2ConversationMessage) =>
  message.createdBy === "user" &&
  (message.creationSource === "web" || message.creationSource === "mobile") &&
  message.scheduledTaskId === undefined;

/** An answer to an agent's question repeats that question first, and those are the agent's words. */
export const usersText = ({ id, text }: OrchestrationV2ConversationMessage) =>
  id.startsWith("async-answer:")
    ? text
        .split("\n\n")
        .map((reply) => reply.slice(reply.lastIndexOf("\n") + 1))
        .join("\n")
    : text;

const NO_TARGETS: ReadonlySet<AgentChangeTarget> = new Set();

export const make = Effect.fn("PushLock.make")(function* (
  changes: Pick<
    AgentChanges.AgentChangesService["Service"],
    "placeOf" | "pushRefused" | "pushAllowed"
  >,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  /**
   * What the user wrote for the session's present job, newest first. A session that another one
   * started holds no word of the user, so its parent's counts. In the coordinator's chat a word
   * can mean any session, so nothing there orders a push.
   */
  const lastWords = Effect.fn("PushLock.lastWords")(function* (threadId: ThreadId) {
    let current = threadId;
    for (let depth = 0; depth <= MAX_PARENTS; depth++) {
      if (isCoordinatorThreadId(current)) return [];
      const { thread, messages, runs } = yield* projections.getThreadRecords(
        current,
        ["messages", "runs"],
        {
          messageRoles: ["user"],
          recentMessageLimit: RECENT_MESSAGES,
          runStatuses: ["preparing", "queued"],
        },
      );
      const unread = new Set(runs.map(({ id }) => id));
      const words = messages
        .filter((message) => isUsersWord(message) && !(message.runId && unread.has(message.runId)))
        .toSorted((a, b) => DateTime.Order(b.createdAt, a.createdAt));
      const newest = words.findIndex((word) => !onlyCarriesOn(usersText(word)));
      const last = words[newest];
      if (last !== undefined) {
        return words.filter(
          (word, index) => index <= newest || (last.runId && word.runId === last.runId),
        );
      }
      if (thread.lineage.parentThreadId === null) return [];
      current = thread.lineage.parentThreadId;
    }
    return [];
  });

  const ordered = Effect.fn("PushLock.ordered")(function* (threadId: ThreadId) {
    const words = yield* lastWords(threadId);
    const oldest = (yield* Clock.currentTimeMillis) - Duration.toMillis(ORDER_LASTS);
    if (words[0] === undefined) return NO_TARGETS;
    const { messages } = yield* projections.getThreadRecords(words[0].threadId, ["messages"], {
      messageRoles: ["assistant"],
      recentMessageLimit: RECENT_MESSAGES,
    });
    const answers = messages.toSorted((a, b) => DateTime.Order(b.createdAt, a.createdAt));
    for (const word of words) {
      const before = answers.find((message) =>
        DateTime.isLessThan(message.createdAt, word.createdAt),
      );
      const targets = orderedTargets(usersText(word), before?.text);
      if (targets === null) continue;
      return DateTime.toEpochMillis(word.createdAt) < oldest ? NO_TARGETS : targets;
    }
    return NO_TARGETS;
  });

  /** The session that the user talks to. What a helper pushes stands under it in the list. */
  const ownerOf = Effect.fn("PushLock.ownerOf")(function* (threadId: ThreadId) {
    let current = threadId;
    for (let depth = 0; depth < MAX_PARENTS; depth++) {
      const { thread } = yield* projections.getThreadRecords(current, []);
      const { parentThreadId, relationshipToParent } = thread.lineage;
      if (parentThreadId === null || relationshipToParent !== "subagent") break;
      current = parentThreadId;
    }
    return current;
  });

  const decide = Effect.fn("PushLock.decide")(function* ({
    threadId,
    checkout,
    wants,
  }: PushQuestion) {
    const place = yield* changes
      .placeOf(checkout)
      .pipe(
        Effect.catch((cause) =>
          wants.type === "refs" &&
          !wants.refs.some(({ remoteRef }) => USUALLY_SHARED.test(remoteRef))
            ? Effect.succeed(null)
            : Effect.fail(cause),
        ),
      );
    if (place === null) return ALLOWED;
    const asked: Array<{
      readonly target: AgentChangeTarget;
      readonly branch: string | null;
      readonly sha: string;
    }> = [];
    if (wants.type === "refs") {
      for (const { sha, remoteRef } of wants.refs) {
        const branch = /^refs\/heads\/(.+)$/.exec(remoteRef)?.[1];
        if (branch === undefined) continue;
        if (branch === place.production) asked.push({ target: "production", branch, sha });
        else if (branch === place.dev) asked.push({ target: "dev", branch, sha });
      }
    } else asked.push({ target: "production", branch: null, sha: "HEAD" });
    if (asked.length === 0) return ALLOWED;

    if (place.locked) {
      const may = threadId === null ? NO_TARGETS : yield* ordered(threadId);
      // On `main` in a project without dev, "push it" can mean nothing else.
      const onlyMain =
        wants.type === "refs" && place.dev === null && place.branch === place.production;
      const stopped = asked.find(({ target }) => !may.has(target) && !(onlyMain && may.has("dev")));
      if (stopped !== undefined) {
        if (wants.type === "unseen")
          return { allowed: false, message: UNSEEN } satisfies PushAnswer;
        const { target, branch, sha } = stopped;
        if (threadId !== null && !NO_COMMIT.test(sha)) {
          yield* changes.pushRefused({
            threadId: yield* ownerOf(threadId),
            projectId: place.projectId,
            checkout,
            sha,
            target,
          });
        }
        return { allowed: false, message: refusal(target, branch) } satisfies PushAnswer;
      }
    }
    if (threadId !== null && wants.type === "refs") {
      const { projectId } = place;
      const owner = yield* ownerOf(threadId);
      for (const { target, sha } of asked) {
        if (NO_COMMIT.test(sha)) continue;
        yield* changes.pushAllowed({ threadId: owner, projectId, checkout, sha, target });
      }
    }
    return ALLOWED;
  });

  const ask = Effect.fn("PushLock.ask")((question: PushQuestion) =>
    decide(question).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("The push lock could not read the session.", cause).pipe(
          Effect.as({
            allowed: false,
            message:
              "T3 Code could not check whether the user ordered this push, so it stays locked. Do not go around the lock. Try once more, then tell the user.",
          } satisfies PushAnswer),
        ),
      ),
    ),
  );

  return PushLock.of({ ask });
});

export const layer = Layer.effect(PushLock, Effect.flatMap(AgentChanges.AgentChangesService, make));
