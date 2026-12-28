import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  EnvironmentId,
  EventId,
  MessageId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadStreamItem } from "@t3tools/contracts/orchestrationV2";
import type { PeerLinkSubscribeThreadInput } from "@t3tools/contracts/peerLink";
import { foldReplyDetail } from "@t3tools/shared/replyTags";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { makeMessage, makeTurnItem } from "../../testkit/PersistenceFixtures.ts";
import type * as AuthSessions from "../persistence/AuthSessions.ts";
import { PersistenceSqlError } from "../persistence/Errors.ts";
import { foldStreamItemReplies, isPhoneApp, subscribeFoldedPeerThread } from "./phoneReplies.ts";

const NOW = DateTime.makeUnsafe("2026-12-28T00:00:00.000Z");
const THREAD_ID = ThreadId.make("thread:phone-replies");
const MESSAGE_ID = MessageId.make("message:phone-replies");
const REPLY =
  "**The import works again<more>, after 3 hours without updates, because the file grew over the limit of 4 GB</more>.**";
const SESSION_ID = AuthSessionId.make("session:phone-replies");

const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15";

const messageEvent = (
  sequence: number,
  payload: Partial<ReturnType<typeof makeMessage>>,
): OrchestrationV2ThreadStreamItem => ({
  kind: "event",
  sequence,
  event: {
    id: EventId.make(`message:${sequence}`),
    type: "message.updated",
    threadId: THREAD_ID,
    occurredAt: NOW,
    payload: makeMessage(THREAD_ID, MESSAGE_ID, NOW, { streaming: false, ...payload }),
  },
});

describe("isPhoneApp", () => {
  it.effect.each([
    { name: "iPhone app", os: "iOS", userAgent: "T3Code/1 CFNetwork/3860 Darwin/27", phone: true },
    { name: "Android app", os: "Android", userAgent: "okhttp/4.12.0", phone: true },
    { name: "app without a user agent", os: "iOS", userAgent: null, phone: true },
    { name: "phone browser", os: "iOS", userAgent: SAFARI, phone: false },
    { name: "desktop app", os: "macOS", userAgent: null, phone: false },
    { name: "unknown client", os: null, userAgent: null, phone: false },
    { name: "mobile socket", surface: "mobile" as const, os: null, userAgent: null, phone: true },
    { name: "web socket", surface: "web" as const, os: "iOS", userAgent: null, phone: false },
  ])("$name: $phone", ({ surface, os, userAgent, phone }) =>
    Effect.gen(function* () {
      const authSessions = {
        getById: () =>
          Effect.succeedSome({ client: { os, userAgent } } as AuthSessions.AuthSessionRecord),
      } as unknown as AuthSessions.AuthSessionRepository["Service"];
      assert.strictEqual(yield* isPhoneApp(authSessions, SESSION_ID, surface), phone);
    }),
  );

  it.effect("sends replies unfolded when the session cannot be read", () =>
    Effect.gen(function* () {
      const authSessions = {
        getById: () =>
          Effect.fail(new PersistenceSqlError({ operation: "getById", detail: "disk full" })),
      } as unknown as AuthSessions.AuthSessionRepository["Service"];
      assert.isFalse(yield* isPhoneApp(authSessions, SESSION_ID));
    }),
  );
});

describe("foldStreamItemReplies", () => {
  it.each([
    ["a reply without marks", { text: "The import works again." }],
    ["a reply that still streams", { text: REPLY, streaming: true }],
    ["a user message", { text: REPLY, role: "user" as const }],
  ])("passes %s through as the same object", (_, payload) => {
    const item = messageEvent(1, payload);
    assert.strictEqual(foldStreamItemReplies(item), item);
  });
});

describe("subscribeFoldedPeerThread", () => {
  it.effect(
    "reads whole updates from the linked environment and sends the finished fold whole",
    () =>
      Effect.gen(function* () {
        const input: PeerLinkSubscribeThreadInput = {
          environmentId: EnvironmentId.make("linked"),
          threadId: THREAD_ID,
          acceptTextDeltas: true,
        };
        const asked: Array<PeerLinkSubscribeThreadInput> = [];
        const streaming = { streaming: true };
        const blankItem: OrchestrationV2ThreadStreamItem = {
          kind: "event",
          sequence: 4,
          event: {
            id: EventId.make("item:4"),
            type: "turn-item.updated",
            threadId: THREAD_ID,
            occurredAt: NOW,
            payload: makeTurnItem(THREAD_ID, TurnItemId.make("item:phone-replies"), NOW, {
              type: "assistant_message",
              messageId: MESSAGE_ID,
              text: "",
              textOmitted: true,
              streaming: false,
            }),
          },
        };
        const items = Array.from(
          yield* subscribeFoldedPeerThread((request) => {
            asked.push(request);
            return Stream.fromIterable([
              messageEvent(1, { ...streaming, text: REPLY.slice(0, 10) }),
              messageEvent(2, { ...streaming, text: REPLY.slice(0, 30) }),
              messageEvent(3, { text: REPLY }),
              blankItem,
            ]);
          }, input).pipe(Stream.runCollect),
        );

        assert.deepStrictEqual(asked, [{ ...input, acceptTextDeltas: false }]);
        assert.deepStrictEqual(
          items.map((item) => item.kind),
          ["event", "text-delta", "event", "event"],
        );
        assert.deepStrictEqual(items[2], messageEvent(3, { text: foldReplyDetail(REPLY) }));
        assert.strictEqual(items[3], blankItem);
      }),
  );
});
