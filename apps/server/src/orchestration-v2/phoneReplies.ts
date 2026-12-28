import type { AuthSessionId, ClientSurface } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { PeerLinkSubscribeThreadInput } from "@t3tools/contracts/peerLink";
import { foldReplyDetail } from "@t3tools/shared/replyTags";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as AuthSessions from "../persistence/AuthSessions.ts";
import { withLiveTextDeltas } from "./ThreadStream.ts";

/**
 * Whether a client is the phone app. Its socket names the surface unless telemetry is off, and HTTP
 * reads never do, so those go by the session: the app names its OS when it pairs. A browser on the
 * same phone can too, but its user agent always starts with "Mozilla/".
 */
export const isPhoneApp = Effect.fn("phoneReplies.isPhoneApp")(function* (
  authSessions: AuthSessions.AuthSessionRepository["Service"],
  sessionId: AuthSessionId,
  surface?: ClientSurface,
) {
  if (surface !== undefined) return surface === "mobile";
  const session = yield* authSessions
    .getById({ sessionId })
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the session's client; sending replies unfolded.").pipe(
          Effect.annotateLogs({ sessionId, cause }),
          Effect.as(Option.none<AuthSessions.AuthSessionRecord>()),
        ),
      ),
    );
  if (Option.isNone(session)) return false;
  const { os, userAgent } = session.value.client;
  return (os === "iOS" || os === "Android") && !/^mozilla\//i.test(userAgent ?? "");
});

function foldMessage(
  message: OrchestrationV2ConversationMessage,
): OrchestrationV2ConversationMessage {
  if (message.role !== "assistant" || message.streaming) return message;
  const text = foldReplyDetail(message.text);
  return text === message.text ? message : { ...message, text };
}

export function foldTurnItemReply(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "assistant_message" || item.streaming) return item;
  const text = foldReplyDetail(item.text);
  return text === item.text ? item : { ...item, text };
}

function foldRow(row: OrchestrationV2ProjectedTurnItem): OrchestrationV2ProjectedTurnItem {
  const item = foldTurnItemReply(row.item);
  return item === row.item ? row : { ...row, item };
}

/**
 * Works before and after body deduplication: a blanked item stays blank, and the client restores
 * it from the folded message.
 */
export function foldProjectionReplies(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  return {
    ...projection,
    messages: projection.messages.map(foldMessage),
    turnItems: projection.turnItems.map(foldTurnItemReply),
    visibleTurnItems: projection.visibleTurnItems.map(foldRow),
  };
}

export function foldHistoryPageReplies<
  Page extends Pick<OrchestrationV2ThreadHistoryPage, "items" | "messages">,
>(page: Page): Page {
  return {
    ...page,
    items: page.items.map(foldRow),
    ...(page.messages === undefined ? {} : { messages: page.messages.map(foldMessage) }),
  };
}

/** Must run before delta encoding, which then sends a finished reply whole when its text changed. */
export function foldStreamItemReplies(
  item: OrchestrationV2ThreadStreamItem,
): OrchestrationV2ThreadStreamItem {
  if (item.kind === "snapshot") {
    return { ...item, projection: foldProjectionReplies(item.projection) };
  }
  if (item.kind !== "event") return item;
  const { event } = item;
  if (event.type === "message.updated") {
    const payload = foldMessage(event.payload);
    return payload === event.payload ? item : { ...item, event: { ...event, payload } };
  }
  if (event.type === "turn-item.updated") {
    const payload = foldTurnItemReply(event.payload);
    return payload === event.payload ? item : { ...item, event: { ...event, payload } };
  }
  return item;
}

/**
 * A linked environment sends raw text deltas, whose finishing chunk cannot carry a fold. Ask it
 * for whole updates and encode the deltas here, after folding.
 */
export function subscribeFoldedPeerThread<E, R>(
  subscribe: (
    input: PeerLinkSubscribeThreadInput,
  ) => Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>,
  input: PeerLinkSubscribeThreadInput,
): Stream.Stream<OrchestrationV2ThreadStreamItem, E, R> {
  const folded = subscribe({ ...input, acceptTextDeltas: false }).pipe(
    Stream.map(foldStreamItemReplies),
  );
  return input.acceptTextDeltas === true ? withLiveTextDeltas(folded) : folded;
}
