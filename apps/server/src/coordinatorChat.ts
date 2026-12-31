import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { isCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import { DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import { inboxBriefMessage } from "@t3tools/shared/inbox";
import { createModelSelection } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import type * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";

export const CLAUDE = ProviderDriverKind.make("claudeAgent");
export const SMALL_CLAUDE_MODEL = "claude-sonnet-5-6";

/** What the server does in the name of the coordinator. */
export const make = (
  projections: Pick<
    ProjectionStore.ProjectionStoreV2["Service"],
    "listActiveShellIndex" | "getShellSnapshot"
  >,
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "sendToThread">,
) => {
  /** The newest chat with the coordinator. */
  const newest = Effect.gen(function* () {
    const threadIds = (yield* projections.listActiveShellIndex())
      .map(({ id }) => id)
      .filter(isCoordinatorThreadId);
    if (threadIds.length === 0) return undefined;
    const { threads: chats } = yield* projections.getShellSnapshot({ threadIds });
    return chats
      .filter(({ archivedAt, deletedAt }) => archivedAt === null && deletedAt === null)
      .toSorted((a, b) => DateTime.Order(b.createdAt, a.createdAt))[0];
  }).pipe(Effect.withSpan("coordinatorChat.newest"));

  /** The model that the user chose for the coordinator. */
  const model = newest.pipe(
    Effect.map(
      (chat): ModelSelection =>
        chat?.modelSelection ??
        createModelSelection(
          defaultInstanceIdForDriver(CLAUDE),
          DEFAULT_MODEL_BY_PROVIDER[CLAUDE] ?? SMALL_CLAUDE_MODEL,
        ),
    ),
  );

  /** The same `key` sends only once. The lock on pushes never takes this for the user's word. */
  const tell = Effect.fn("coordinatorChat.tell")(function* (
    { id, projectId }: Pick<OrchestrationV2ThreadShell, "id" | "projectId">,
    key: string,
    text: string,
  ) {
    const chat = yield* newest;
    yield* threads.sendToThread({
      ...inboxBriefMessage(text),
      commandId: CommandId.make(`server:${key}`),
      messageId: MessageId.make(`message:${key}`),
      threadId: id,
      projectId,
      ...(chat === undefined ? {} : { senderThreadId: chat.id }),
      attachments: [],
      mode: "auto",
      createdBy: "agent",
      creationSource: "server",
    });
  });

  return { model, tell };
};
