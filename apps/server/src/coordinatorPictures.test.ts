import { assert, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { makeCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import { coordinatorBriefMessage } from "@t3tools/shared/coordinator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { makeMcpTestBaseLayer } from "../testkit/McpToolkitSupport.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../testkit/PersistenceFixtures.ts";
import { createAttachmentId, resolveAttachmentPath } from "./attachmentStore.ts";
import * as ServerConfig from "./config.ts";
import { picturesFromUser } from "./coordinatorPictures.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";

const NOW = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const coordinator = makeCoordinatorThreadId("1");
const shop = ThreadId.make("thread:shop");
const docs = ThreadId.make("thread:docs");

interface Said {
  readonly picture?: string;
  /** The user wrote on the card of this thread. */
  readonly on?: ThreadId;
}

/** Each turn is what the user said in it. The last turn still runs. */
const sent = Effect.fnUntraced(function* (input: {
  readonly turns: ReadonlyArray<ReadonlyArray<Said>>;
  /** The tool that the coordinator used in the first turn. */
  readonly used?: string;
  readonly from?: ThreadId;
  readonly lost?: boolean;
}) {
  const from = input.from ?? coordinator;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
  yield* store.apply(threadCreatedEvent("created", makeThread(from, NOW)));
  for (const [turn, said] of input.turns.entries()) {
    const running = turn === input.turns.length - 1;
    const runId = RunId.make(`run:${turn}`);
    const run = makeRun(from, runId, NOW, {
      ordinal: turn + 1,
      status: running ? "running" : "completed",
    });
    yield* store.apply(runEvent(`run:${turn}`, "run.created", run));
    for (const [index, { picture, on }] of said.entries()) {
      const id = `message:${turn}:${index}`;
      const attachment = {
        type: "image",
        id: ChatAttachmentId.make(createAttachmentId(from)!),
        name: picture ?? "",
        mimeType: "image/png",
        sizeBytes: 1,
      } as const;
      if (picture !== undefined && input.lost !== true)
        yield* fileSystem.writeFileString(
          resolveAttachmentPath({ attachmentsDir, attachment })!,
          picture,
        );
      yield* store.apply(
        messageUpdatedEvent(
          id,
          makeMessage(from, MessageId.make(id), NOW, {
            role: "user",
            runId,
            ...coordinatorBriefMessage({
              text: "Look",
              sessions: [],
              about: on && { threadId: on, title: "Any", question: "" },
            }),
            attachments: picture === undefined ? [] : [attachment],
          }),
        ),
      );
    }
    if (turn === 0 && input.used !== undefined)
      yield* store.apply(
        turnItemUpdatedEvent(
          "used",
          makeDynamicToolItem(from, TurnItemId.make("used"), NOW, {
            runId,
            toolName: input.used,
          }),
        ),
      );
  }
  return Effect.fnUntraced(function* (targetId: ThreadId) {
    const pictures = yield* picturesFromUser({
      senderId: from,
      targetId,
      messageId: MessageId.make("message:sent"),
    });
    return yield* Effect.forEach(pictures, (attachment) =>
      fileSystem.readFileString(resolveAttachmentPath({ attachmentsDir, attachment })!),
    );
  });
});

const test = (name: string, body: ReturnType<typeof check>) =>
  it.effect(name, () => body.pipe(Effect.provide(makeMcpTestBaseLayer())));

const check = (input: Parameters<typeof sent>[0], expected: { shop: string[]; docs: string[] }) =>
  Effect.gen(function* () {
    const picturesFor = yield* sent(input);
    assert.deepEqual({ shop: yield* picturesFor(shop), docs: yield* picturesFor(docs) }, expected);
  });

test(
  "a picture goes to each thread that the coordinator writes to",
  check({ turns: [[{ picture: "a" }]] }, { shop: ["a"], docs: ["a"] }),
);

test(
  "a picture on the card of a thread is all that this thread gets",
  check({ turns: [[{ picture: "a" }, { picture: "b", on: shop }]] }, { shop: ["b"], docs: ["a"] }),
);

test(
  "a picture waits while the coordinator asks which thread it is for",
  check(
    { turns: [[{ picture: "a" }], [{}]], used: "mcp__t3-code__t3_thread_list" },
    { shop: ["a"], docs: ["a"] },
  ),
);

test(
  "a picture that went out does not go with the next words",
  check(
    { turns: [[{ picture: "a" }], [{}]], used: "mcp__t3-code__t3_thread_send" },
    { shop: [], docs: [] },
  ),
);

test(
  "another thread that writes to a thread takes no pictures along",
  check({ turns: [[{ picture: "a" }]], from: ThreadId.make("thread:any") }, { shop: [], docs: [] }),
);

it.effect("a picture that cannot be read stops the message", () =>
  Effect.gen(function* () {
    const picturesFor = yield* sent({ turns: [[{ picture: "a.png" }]], lost: true });
    assert.include((yield* Effect.flip(picturesFor(shop))).message, `"a.png"`);
  }).pipe(Effect.provide(makeMcpTestBaseLayer())),
);
