import type {
  CoordinatorAsk,
  CoordinatorDecision,
  CoordinatorNotes,
  CoordinatorNotesChange,
} from "@t3tools/contracts/coordinatorNotes";

const MOST_DECISIONS = 200;

export const emptyCoordinatorNotes: CoordinatorNotes = {
  revision: 0,
  reads: true,
  answers: true,
  rules: [],
  notes: [],
  purposes: {},
  asks: [],
  decisions: [],
};

/** A session has one open question at a time, so a newer one takes the place of the older one. */
export const withAsk = (notes: CoordinatorNotes, ask: CoordinatorAsk): CoordinatorNotes => ({
  ...notes,
  asks: [...notes.asks.filter(({ threadId }) => threadId !== ask.threadId), ask],
});

export const withDecision = (
  notes: CoordinatorNotes,
  decision: CoordinatorDecision,
): CoordinatorNotes => ({
  ...notes,
  decisions: [decision, ...notes.decisions].slice(0, MOST_DECISIONS),
});

/** The coordinator writes this decision before its answer goes out, so it says who was first. */
export const answeredByCoordinator = (
  { decisions }: CoordinatorNotes,
  { threadId, askId }: Pick<CoordinatorAsk, "threadId" | "askId">,
) => decisions.find(({ id, by }) => by === "coordinator" && id === `${threadId}:${askId}`);

const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Applies one change. A change that alters nothing gives back the same notebook. */
export function applyCoordinatorNotesChange(
  notes: CoordinatorNotes,
  change: CoordinatorNotesChange,
  made: { readonly now: string; readonly id: string },
): CoordinatorNotes {
  switch (change.type) {
    case "switch": {
      const { reads = notes.reads, answers = notes.answers } = change;
      return reads === notes.reads && answers === notes.answers
        ? notes
        : { ...notes, reads, answers };
    }
    case "rule-add": {
      const known = notes.rules.find(({ text }) => sameWords(text, change.text));
      if (known !== undefined) {
        return applyCoordinatorNotesChange(
          notes,
          { type: "rule-off", id: known.id, off: false },
          made,
        );
      }
      const rule = { id: made.id, text: change.text, at: made.now, off: false };
      return { ...notes, rules: [...notes.rules, rule] };
    }
    case "rule-off": {
      const { id, off } = change;
      return notes.rules.some((rule) => rule.id === id && rule.off !== off)
        ? { ...notes, rules: notes.rules.map((rule) => (rule.id === id ? { ...rule, off } : rule)) }
        : notes;
    }
    case "note-add":
      return notes.notes.some(({ text }) => sameWords(text, change.text))
        ? notes
        : { ...notes, notes: [...notes.notes, { id: made.id, text: change.text, at: made.now }] };
    case "note-remove":
      return notes.notes.some(({ id }) => id === change.id)
        ? { ...notes, notes: notes.notes.filter(({ id }) => id !== change.id) }
        : notes;
    case "purpose": {
      const { [change.threadId]: _before, ...others } = notes.purposes;
      const says = Object.values(change.purpose).some((text) => text.trim() !== "");
      return {
        ...notes,
        purposes: says ? { ...others, [change.threadId]: change.purpose } : others,
      };
    }
    case "mine": {
      const { threadId, askId } = change;
      const ask = notes.asks.find((open) => open.threadId === threadId && open.askId === askId);
      return ask?.state === "raw"
        ? notes
        : withAsk(notes, {
            threadId,
            askId,
            at: ask?.at ?? made.now,
            state: "raw",
            needsUser: ask?.needsUser ?? true,
            cards: [],
          });
    }
    case "decision-changed":
      return notes.decisions.some(({ id }) => id === change.id)
        ? {
            ...notes,
            decisions: notes.decisions.map((decision) =>
              decision.id === change.id
                ? { ...decision, changed: { at: made.now, to: change.to } }
                : decision,
            ),
          }
        : notes;
  }
}
