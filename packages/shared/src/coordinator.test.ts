import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextId } from "@t3tools/contracts/composerContext";
import { isCoordinatorThreadId, makeCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import type { CoordinatorDecision } from "@t3tools/contracts/coordinatorNotes";
import { describe, expect, it } from "vite-plus/test";

import {
  coordinatorBriefMessage,
  type CoordinatorSession,
  readCoordinatorMessage,
} from "./coordinator.ts";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  formatComposerContextReference,
} from "./composerContextReferences.ts";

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
  (message.context.records[0] as { readonly payload: unknown }).payload;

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

  it("carries what the notebook holds, and nothing that is empty, off or taken back", () => {
    const at = "2026-12-31T10:00:00.000Z";
    const decision = (id: string, change: Partial<CoordinatorDecision> = {}) => ({
      id,
      threadId,
      projectId: ProjectId.make("project-a"),
      title: session.title,
      at,
      by: "coordinator" as const,
      asked: `Question ${id}`,
      what: "Blue",
      why: "The user said so.",
      others: [],
      changed: null,
      ...change,
    });
    const other = { ...session, threadId: ThreadId.make("thread-b") };
    const plain = { ...session, threadId: ThreadId.make("thread-c") };
    const sessions = [session, other, plain];
    const notebook = {
      rules: [
        { id: "rule-1", text: "Never on a Friday", at, off: false },
        { id: "rule-2", text: "Always blue", at, off: true },
      ],
      notes: [{ id: "note-1", text: "Ask about the invoice", at }],
      purposes: {
        [threadId]: { why: "Buyers\ncannot pay", motto: "Pay first", doneWhen: "" },
        [other.threadId]: { why: "", motto: "Pay first", doneWhen: "" },
      },
      decisions: [
        decision("user", { by: "user" }),
        decision("back", { changed: { at, to: "Green" } }),
        ...Array.from({ length: 12 }, (_, index) => decision(`${index}`)),
      ],
    };
    const payload = payloadOf(coordinatorBriefMessage({ text: "Hi", sessions, notebook }));
    expect(payload).toMatchObject({
      rules: [{ id: "rule-1", text: "Never on a Friday" }],
      notes: [{ id: "note-1", text: "Ask about the invoice" }],
      answered: Array.from({ length: 10 }, (_, index) => ({
        session: session.title,
        asked: `Question ${index}`,
        what: "Blue",
      })),
      sessions: [{ purpose: "Buyers cannot pay" }, { purpose: "Pay first" }, {}],
    });
    expect((payload as { sessions: ReadonlyArray<unknown> }).sessions[2]).not.toHaveProperty(
      "purpose",
    );
    const empty = { rules: [], notes: [], purposes: {}, decisions: [] };
    expect(coordinatorBriefMessage({ text: "Hi", sessions, notebook: empty })).toEqual(
      coordinatorBriefMessage({ text: "Hi", sessions }),
    );
  });

  it("keeps the pictures of the user, whose names are no words", () => {
    const record = {
      version: 1,
      kind: "image",
      contextId: "image-1" as ComposerContextId,
      label: "shot.png",
      attachmentId: "attachment-1",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 1,
    } as const;
    const text = `Like ${formatComposerContextReference(record)} please`;
    const message = coordinatorBriefMessage({
      text,
      sessions: [],
      context: { version: 1, records: [record] },
    });
    expect(message.context.records).toMatchObject([{ kind: "coordinator-brief" }, record]);
    expect(readCoordinatorMessage(message).text).toBe("Like please");
    const alone = coordinatorBriefMessage({ text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT, sessions: [] });
    expect(readCoordinatorMessage(alone).text).toBe("");
  });
});
