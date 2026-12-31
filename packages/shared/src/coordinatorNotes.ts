import type {
  CoordinatorAsk,
  CoordinatorCheck,
  CoordinatorDecision,
  CoordinatorNotes,
  CoordinatorNotesChange,
  CoordinatorStrictNote,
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
  checking: { on: true, perDay: 30, from: null, started: [] },
  checks: [],
  strict: [],
};

/** A session has one open question at a time, so a newer one takes the place of the older one. */
export const withAsk = (notes: CoordinatorNotes, ask: CoordinatorAsk): CoordinatorNotes => ({
  ...notes,
  asks: [...notes.asks.filter(({ threadId }) => threadId !== ask.threadId), ask],
});

/** Every client gets the whole notebook again with each change. */
const MOST_CHECKS = 100;

/** It has no result yet. */
export const isOpenCheck = ({ state }: Pick<CoordinatorCheck, "state">) =>
  state === "waiting" || state === "held" || state === "checking";

/** Only the newest check of a session counts. Its earlier rounds are inside it until it is over. */
export const withCheck = (notes: CoordinatorNotes, check: CoordinatorCheck): CoordinatorNotes => {
  const isOver = check.state === "good" || check.state === "accepted";
  const others = notes.checks.filter(({ threadId }) => threadId !== check.threadId);
  return {
    ...notes,
    checks: [...others, isOver ? { ...check, earlier: [] } : check].slice(-MOST_CHECKS),
  };
};

export const withDecision = (
  notes: CoordinatorNotes,
  decision: CoordinatorDecision,
): CoordinatorNotes => ({
  ...notes,
  decisions: [decision, ...notes.decisions].slice(0, MOST_DECISIONS),
});

const MOST_STRICT = 200;

/** One note for each permission, and it keeps what the user answered. */
export const withStrictNote = (
  notes: CoordinatorNotes,
  note: CoordinatorStrictNote,
): CoordinatorNotes => ({
  ...notes,
  strict: [note, ...notes.strict.filter(({ id }) => id !== note.id)].slice(0, MOST_STRICT),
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
      const { checking } = notes;
      const { reads = notes.reads, answers = notes.answers, checks = checking.on } = change;
      if (checks === checking.on) {
        return reads === notes.reads && answers === notes.answers
          ? notes
          : { ...notes, reads, answers };
      }
      return {
        ...notes,
        reads,
        answers,
        // Work that ended while the checks were off stays as it is.
        checking: { ...checking, on: checks, from: checks ? made.now : checking.from },
        checks: notes.checks.filter((check) => !isOpenCheck(check)),
      };
    }
    case "check-limit":
      return change.perDay === notes.checking.perDay
        ? notes
        : { ...notes, checking: { ...notes.checking, perDay: change.perDay } };
    case "check-more":
      return notes.checking.started.length === 0
        ? notes
        : {
            ...notes,
            checking: { ...notes.checking, started: [] },
            checks: notes.checks.map((check) =>
              check.state === "held" ? { ...check, state: "waiting" } : check,
            ),
          };
    case "check-again":
    case "check-accept": {
      const check = notes.checks.find(({ threadId }) => threadId === change.threadId);
      if (check === undefined || (check.state !== "stuck" && check.state !== "unsure")) {
        return notes;
      }
      return withCheck(
        notes,
        change.type === "check-accept"
          ? { ...check, state: "accepted" }
          : { ...check, state: "waiting", checkerId: null, at: made.now },
      );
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
