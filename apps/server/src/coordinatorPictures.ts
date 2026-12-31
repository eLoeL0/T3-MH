import type { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import { isCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import { readCoordinatorMessage } from "@t3tools/shared/coordinator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { createDeterministicAttachmentId, resolveAttachmentPath } from "./attachmentStore.ts";
import * as ServerConfig from "./config.ts";
import * as ThreadManagementService from "./orchestration-v2/ThreadManagementService.ts";

/** Enough to find the running turn and the one before it behind queued ones. */
const RUNS_READ = 10;
const PASSES_ON = /t3_(?:thread_send|thread_launch|pending_request)/;

const isImage = ({ type }: ChatAttachment) => type === "image";

export class CoordinatorPictureError extends Schema.TaggedError<CoordinatorPictureError>()(
  "CoordinatorPictureError",
  { picture: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `The picture "${this.picture}" from the user could not be passed on, so nothing was sent. Tell the user to attach it again.`;
  }
}

/**
 * The pictures of the user that belong with a message from the coordinator to another thread. Each
 * is copied under an id that the message and the picture give, so a retry writes the same file.
 */
export const picturesFromUser = Effect.fn("CoordinatorPictures.picturesFromUser")(
  function* (input: {
    readonly senderId: ThreadId | undefined;
    readonly targetId: ThreadId;
    readonly messageId: MessageId;
  }) {
    const { senderId, targetId, messageId } = input;
    if (senderId === undefined || !isCoordinatorThreadId(senderId)) return [];
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;

    const { runs } = yield* threads.getThreadRecords(senderId, ["runs"], {
      runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
      latestRunLimit: RUNS_READ,
    });
    const run = ThreadManagementService.latestActiveRun({ runs });
    if (run === undefined) return [];
    const saidIn = Effect.fnUntraced(function* (runId: RunId) {
      const { messages } = yield* threads.getThreadRecords(senderId, ["messages"], {
        messageRoles: ["user"],
        messageRunIds: [runId],
      });
      return messages.filter(
        ({ createdBy, attachments }) => createdBy === "user" && attachments.some(isImage),
      );
    });
    let said = yield* saidIn(run.id);
    const before = runs
      .filter(({ ordinal }) => ordinal < run.ordinal)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0];
    // The turn before may only have asked which thread the picture is for.
    if (said.length === 0 && before !== undefined) {
      const { turnItems } = yield* threads.getThreadRecords(senderId, ["turnItems"], {
        turnItemRunIds: [before.id],
        turnItemTypes: ["dynamic_tool"],
      });
      const passedOn = turnItems.some(
        (item) => item.type === "dynamic_tool" && PASSES_ON.test(item.toolName ?? ""),
      );
      if (!passedOn) said = yield* saidIn(before.id);
    }
    const isFor = (threadId: ThreadId | undefined) =>
      said.filter((message) => readCoordinatorMessage(message).about?.threadId === threadId);
    const pictures = [isFor(targetId), isFor(undefined), said]
      .find((messages) => messages.length > 0)
      ?.flatMap(({ attachments }) => attachments.filter(isImage))
      .slice(0, PROVIDER_SEND_TURN_MAX_ATTACHMENTS);

    return yield* Effect.forEach(pictures ?? [], (picture) =>
      Effect.gen(function* () {
        const id = createDeterministicAttachmentId(targetId, `${messageId}:${picture.id}`);
        const from = resolveAttachmentPath({ attachmentsDir, attachment: picture });
        if (id === null || from === null)
          return yield* new CoordinatorPictureError({ picture: picture.name });
        const copy: ChatAttachment = { ...picture, id: ChatAttachmentId.make(id) };
        const to = resolveAttachmentPath({ attachmentsDir, attachment: copy });
        if (to === null) return yield* new CoordinatorPictureError({ picture: picture.name });
        yield* fileSystem
          .copyFile(from, to)
          .pipe(
            Effect.mapError(
              (cause) => new CoordinatorPictureError({ picture: picture.name, cause }),
            ),
          );
        return copy;
      }),
    );
  },
);
