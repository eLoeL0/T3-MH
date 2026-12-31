import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CoordinatorAsk,
  CoordinatorCheck,
  CoordinatorDecision,
  CoordinatorNotes,
  CoordinatorNotesChange,
} from "@t3tools/contracts/coordinatorNotes";
import { describe, expect, it } from "vite-plus/test";

import {
  applyCoordinatorNotesChange,
  emptyCoordinatorNotes,
  withAsk,
  withCheck,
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

const check = (part: Partial<CoordinatorCheck> = {}): CoordinatorCheck => ({
  threadId: session,
  runId: "run-1",
  since: "message-1",
  after: "2026-12-31T00:00:00.000Z",
  goodFrom: null,
  round: 3,
  state: "stuck",
  checkerId: ThreadId.make("checker"),
  at: NOW,
  summary: "One fault is left.",
  proof: ["Opened the menu on a phone."],
  pictures: ["/tmp/menu.png"],
  faults: [{ what: "The menu is cut off.", how: "Open it on a phone." }],
  earlier: [],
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

  it("lets the user take work with its faults, or have it checked again", () => {
    const stuck = withCheck(emptyCoordinatorNotes, check());
    expect(after(stuck, { type: "check-accept", threadId: session }).checks).toEqual([
      check({ state: "accepted" }),
    ]);
    // Without a result, the same round comes again.
    const unsure = withCheck(emptyCoordinatorNotes, check({ state: "unsure", round: 2 }));
    expect(after(unsure, { type: "check-again", threadId: session }).checks).toEqual([
      check({ state: "waiting", round: 2, checkerId: null }),
    ]);
  });

  it("frees the day's checks when the user wants more of them", () => {
    const { checking } = emptyCoordinatorNotes;
    const full = {
      ...emptyCoordinatorNotes,
      checking: { ...checking, perDay: 1, started: [NOW] },
      checks: [check({ state: "held" })],
    };
    expect(after(full, { type: "check-more" })).toMatchObject({
      checking: { started: [] },
      checks: [{ state: "waiting" }],
    });
    expect(after(full, { type: "check-limit", perDay: 5 }).checking).toEqual({
      ...checking,
      perDay: 5,
      started: [NOW],
    });
  });

  it("forgets the checks without a result when they are switched off, and old work when on", () => {
    const checks = [
      check({ state: "checking" }),
      check({ threadId: ThreadId.make("other"), state: "good" }),
    ];
    const off = after({ ...emptyCoordinatorNotes, checks }, { type: "switch", checks: false });
    expect(off.checks).toEqual([checks[1]]);
    expect(off.checking).toMatchObject({ on: false, from: null });
    expect(after(off, { type: "switch", checks: true }).checking).toMatchObject({
      on: true,
      from: NOW,
    });
  });

  it.each<CoordinatorCheck["state"]>(["waiting", "held", "checking", "good", "faults", "accepted"])(
    "has nothing to take or to repeat while a check is %s",
    (state) => {
      const notes = withCheck(emptyCoordinatorNotes, check({ state }));
      expect(after(notes, { type: "check-accept", threadId: session })).toBe(notes);
      expect(after(notes, { type: "check-again", threadId: session })).toBe(notes);
    },
  );

  it.each<CoordinatorNotesChange>([
    { type: "switch", reads: true },
    { type: "switch", checks: true },
    { type: "check-limit", perDay: 30 },
    { type: "check-more" },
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

  it("holds one check for each session, the newest", () => {
    const notes = withCheck(withCheck(emptyCoordinatorNotes, check()), check({ runId: "run-2" }));
    expect(notes.checks).toEqual([check({ runId: "run-2" })]);
  });

  it("forgets the earlier rounds when the work is good or the user took it", () => {
    const earlier = [{ summary: "One fault.", faults: check().faults }];
    const of = (state: CoordinatorCheck["state"]) =>
      withCheck(emptyCoordinatorNotes, check({ state, earlier })).checks[0]?.earlier;
    expect([of("good"), of("accepted"), of("faults")]).toEqual([[], [], earlier]);
  });

  it("holds the newest 200 decisions", () => {
    let notes = emptyCoordinatorNotes;
    for (let index = 0; index < 205; index++) notes = withDecision(notes, decision(`${index}`));
    expect(notes.decisions).toHaveLength(200);
    expect(notes.decisions[0]?.id).toBe("204");
  });
});
