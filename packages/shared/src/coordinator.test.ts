import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isCoordinatorThreadId, makeCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import { describe, expect, it } from "vite-plus/test";

import {
  coordinatorBriefMessage,
  type CoordinatorSession,
  readCoordinatorMessage,
} from "./coordinator.ts";

const threadId = ThreadId.make("thread-a");
const session: CoordinatorSession = {
  threadId,
  project: "Shop",
  title: "Fix the pay button",
  state: "Needs you",
  says: "Which color?\n\nBlue or green?",
};
const about = { threadId, title: session.title, question: "Blue or green?" };

const payloadOf = (message: ReturnType<typeof coordinatorBriefMessage>) =>
  message.context.records[0]!.payload;

describe("the coordinator's thread", () => {
  it("is known by its id alone", () => {
    expect(isCoordinatorThreadId(makeCoordinatorThreadId("1f0c"))).toBe(true);
    for (const id of ["1f0c", "my-coordinator-1", "coordinator"]) {
      expect(isCoordinatorThreadId(id)).toBe(false);
    }
  });
});

describe("a message to the coordinator", () => {
  it("carries the sessions, each with one short line of what it says", () => {
    const long = { ...session, says: "a".repeat(5_000) };
    const message = coordinatorBriefMessage({ text: "Use blue", sessions: [session, long] });
    expect(message.text.startsWith("Use blue\n\n")).toBe(true);
    expect(payloadOf(message)).toMatchObject({
      sessions: [
        { threadId, project: "Shop", state: "Needs you", says: "Which color? Blue or green?" },
        { says: `${"a".repeat(240)}…` },
      ],
    });
    expect(payloadOf(message)).not.toHaveProperty("answerTo");
  });

  it("names the session and the question that the words are for, and reads back without the brief", () => {
    const message = coordinatorBriefMessage({ text: "The first", sessions: [session], about });
    expect(payloadOf(message)).toMatchObject({ answerTo: about });
    expect(readCoordinatorMessage(message)).toEqual({ text: "The first", about });
    expect(readCoordinatorMessage({ text: "Typed in the full chat" })).toEqual({
      text: "Typed in the full chat",
      about: null,
    });
  });
});
