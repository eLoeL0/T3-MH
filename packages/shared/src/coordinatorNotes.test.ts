import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CoordinatorAsk,
  CoordinatorDecision,
  CoordinatorNotes,
  CoordinatorNotesChange,
} from "@t3tools/contracts/coordinatorNotes";
import { describe, expect, it } from "vite-plus/test";

import {
  applyCoordinatorNotesChange,
  emptyCoordinatorNotes,
  withAsk,
  withDecision,
} from "./coordinatorNotes.ts";

const session = ThreadId.make("session");
const NOW = "2026-12-31T10:00:00.000Z";

const after = (
  notes: CoordinatorNotes,
  ...changes: ReadonlyArray<CoordinatorNotesChange>
): CoordinatorNotes =>
  changes.reduce(
    (current, change, index) =>
      applyCoordinatorNotesChange(current, change, { now: NOW, id: `new-${index}` }),
    notes,
  );

const ask = (part: Partial<CoordinatorAsk> = {}): CoordinatorAsk => ({
  threadId: session,
  askId: "run-1",
  at: NOW,
  state: "reading",
  needsUser: true,
  cards: [],
  ...part,
});

const decision = (id: string): CoordinatorDecision => ({
  id,
  threadId: session,
  projectId: ProjectId.make("project"),
  title: "Tidy the menu",
  at: NOW,
  by: "coordinator",
  asked: "Go on?",
  what: "It goes on.",
  why: "You asked for all of it.",
  others: [],
  changed: null,
});

describe("applyCoordinatorNotesChange", () => {
  it("keeps a forgotten rule, so the user can use it again", () => {
    const added = after(emptyCoordinatorNotes, { type: "rule-add", text: "Never on a Friday" });
    expect(added.rules).toEqual([{ id: "new-0", text: "Never on a Friday", at: NOW, off: false }]);

    const off = after(added, { type: "rule-off", id: "new-0", off: true });
    expect(off.rules).toEqual([{ ...added.rules[0], off: true }]);

    // Saying the same rule again brings it back and makes no second one.
    expect(after(off, { type: "rule-add", text: "never on a friday" }).rules).toEqual(added.rules);
  });

  it("forgets a promise once it is kept", () => {
    const noted = after(emptyCoordinatorNotes, { type: "note-add", text: "Look at the invoice" });
    expect(noted.notes).toEqual([{ id: "new-0", text: "Look at the invoice", at: NOW }]);
    expect(after(noted, { type: "note-remove", id: "new-0" }).notes).toEqual([]);
  });

  it("drops a purpose that says nothing", () => {
    const purpose = { why: "A faster menu", motto: "Fast before pretty", doneWhen: "Under 1 s" };
    const kept = after(emptyCoordinatorNotes, { type: "purpose", threadId: session, purpose });
    expect(kept.purposes).toEqual({ [session]: purpose });
    const empty = { why: " ", motto: "", doneWhen: "" };
    expect(after(kept, { type: "purpose", threadId: session, purpose: empty }).purposes).toEqual(
      {},
    );
  });

  it("leaves a question to the user, also one that the coordinator has not seen yet", () => {
    const mine = { type: "mine", threadId: session, askId: "run-1" } as const;
    const raw = ask({ state: "raw" });
    expect(after(emptyCoordinatorNotes, mine).asks).toEqual([raw]);
    expect(after(withAsk(emptyCoordinatorNotes, ask()), mine).asks).toEqual([raw]);
    const calm = ask({ needsUser: false });
    expect(after(withAsk(emptyCoordinatorNotes, calm), mine).asks).toEqual([
      ask({ state: "raw", needsUser: false }),
    ]);
  });

  it("marks a decision as taken back", () => {
    const notes = withDecision(emptyCoordinatorNotes, decision("one"));
    expect(
      after(notes, { type: "decision-changed", id: "one", to: "Stop" }).decisions[0]?.changed,
    ).toEqual({ at: NOW, to: "Stop" });
  });

  it.each<CoordinatorNotesChange>([
    { type: "switch", reads: true },
    { type: "rule-off", id: "unknown", off: true },
    { type: "note-remove", id: "unknown" },
    { type: "decision-changed", id: "unknown", to: "Stop" },
  ])("gives back the same notebook when $type alters nothing", (change) => {
    expect(after(emptyCoordinatorNotes, change)).toBe(emptyCoordinatorNotes);
  });
});

describe("what the server writes", () => {
  it("holds one question for each session, the newest", () => {
    const notes = withAsk(withAsk(emptyCoordinatorNotes, ask()), ask({ askId: "run-2" }));
    expect(notes.asks).toEqual([ask({ askId: "run-2" })]);
  });

  it("holds the newest 200 decisions", () => {
    let notes = emptyCoordinatorNotes;
    for (let index = 0; index < 205; index++) notes = withDecision(notes, decision(`${index}`));
    expect(notes.decisions).toHaveLength(200);
    expect(notes.decisions[0]?.id).toBe("204");
  });
});
