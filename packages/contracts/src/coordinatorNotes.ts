import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

// The coordinator's notebook: the user's rules, what it promised, why each session exists, the
// questions of the sessions in plain words, and what was decided. It lives outside every chat.

/** What happens when the user picks it is said in `happens`; `final` marks what nobody can undo. */
export const CoordinatorOption = Schema.Struct({
  /** The session's own option that this one stands for, counted from 1. */
  original: Schema.NullOr(Schema.Int),
  /** The words that go to the session when there is no `original`. */
  reply: Schema.NullOr(Schema.String),
  label: Schema.String,
  happens: Schema.String,
  recommended: Schema.Boolean,
  /** The consequence, as the words of the second click. Null when it can be undone. */
  final: Schema.NullOr(Schema.String),
});
export type CoordinatorOption = typeof CoordinatorOption.Type;

export const CoordinatorPicture = Schema.Struct({
  /** A picture from the session's message. Null for a drawing of `rows`. */
  image: Schema.NullOr(Schema.String),
  /** Lines of a simple drawing: `from`, an arrow with a check or a cross, `to`. */
  rows: Schema.Array(
    Schema.Struct({ from: Schema.String, to: Schema.String, works: Schema.Boolean }),
  ),
});
export type CoordinatorPicture = typeof CoordinatorPicture.Type;

/** One question of a session as the user reads it. */
export const CoordinatorCard = Schema.Struct({
  /** Which question of a form with several. Null for a report and for a permission. */
  questionId: Schema.NullOr(Schema.String),
  title: Schema.String,
  lines: Schema.Array(Schema.String),
  catch: Schema.NullOr(Schema.String),
  picture: Schema.NullOr(CoordinatorPicture),
  options: Schema.Array(CoordinatorOption),
  /** Only a permission: whether it is safe, in one sentence. */
  verdict: Schema.NullOr(Schema.String),
  facts: Schema.Array(Schema.Struct({ text: Schema.String, ok: Schema.Boolean })),
  why: Schema.String,
  meanwhile: Schema.String,
});
export type CoordinatorCard = typeof CoordinatorCard.Type;

export const CoordinatorAsk = Schema.Struct({
  threadId: ThreadId,
  /** The runtime request, or the run whose last message asks. */
  askId: Schema.String,
  at: IsoDateTime,
  /**
   * `reading`: the coordinator has it, so it does not wait for the user yet. `ready`: `cards` are
   * for the user. `raw`: the user reads the session's own words.
   */
  state: Schema.Literals(["reading", "ready", "raw"]),
  /** False when the session finished what it was asked and only offers what could come next. */
  needsUser: Schema.Boolean,
  cards: Schema.Array(CoordinatorCard),
});
export type CoordinatorAsk = typeof CoordinatorAsk.Type;

export const CoordinatorDecision = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  projectId: ProjectId,
  /** The session's title at that time. */
  title: Schema.String,
  at: IsoDateTime,
  by: Schema.Literals(["coordinator", "user"]),
  asked: Schema.String,
  what: Schema.String,
  /** Why the coordinator answered it alone. Empty for the user's own answer. */
  why: Schema.String,
  /** What the session could do instead. */
  others: Schema.Array(Schema.Struct({ label: Schema.String, happens: Schema.String })),
  /** The user took it back and decided this instead. */
  changed: Schema.NullOr(Schema.Struct({ at: IsoDateTime, to: Schema.String })),
  /** A step that no session asked for: faults of a check, or open tasks. Absent for an answer. */
  step: Schema.optionalKey(Schema.Literals(["faults", "go-on"])),
});
export type CoordinatorDecision = typeof CoordinatorDecision.Type;

export const CoordinatorRule = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  at: IsoDateTime,
  off: Schema.Boolean,
});
export type CoordinatorRule = typeof CoordinatorRule.Type;

export const CoordinatorNote = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  at: IsoDateTime,
});
export type CoordinatorNote = typeof CoordinatorNote.Type;

/** Why a session exists. The session reads it with its instructions, so compaction keeps it. */
export const CoordinatorPurpose = Schema.Struct({
  why: Schema.String,
  motto: Schema.String,
  doneWhen: Schema.String,
});
export type CoordinatorPurpose = typeof CoordinatorPurpose.Type;

/** Something that the person would meet. The words go to the session as a task. */
export const CoordinatorFault = Schema.Struct({
  what: Schema.String,
  /** What to do to see it, what happens, and what should happen. */
  how: Schema.String,
});
export type CoordinatorFault = typeof CoordinatorFault.Type;

/** The newest check of a session's finished work. */
export const CoordinatorCheck = Schema.Struct({
  threadId: ThreadId,
  /** The run whose result is checked. */
  runId: Schema.String,
  /** The user's newest message in the session. The rounds count from there. */
  since: Schema.String,
  /** What the session changed after this is not checked yet. */
  after: IsoDateTime,
  /** Good checks without a gap cover what it changed after this, up to `after`. */
  goodFrom: Schema.NullOr(IsoDateTime),
  /** From 1. */
  round: Schema.Int,
  /**
   * `waiting`: for a free checker. `held`: the day's checks are used up. `faults`: they went to
   * the session. `stuck`: faults after the last round, so the user decides. `unsure`: no result, so
   * the work is not checked. `accepted`: the user takes it with its faults.
   */
  state: Schema.Literals([
    "waiting",
    "held",
    "checking",
    "good",
    "faults",
    "stuck",
    "unsure",
    "accepted",
  ]),
  /** The thread of the checker, hidden from every list. Null until it starts. */
  checkerId: Schema.NullOr(ThreadId),
  at: IsoDateTime,
  /** The result in one sentence. */
  summary: Schema.String,
  /** What the checker did and saw. */
  proof: Schema.Array(Schema.String),
  /** Paths of its screenshots. */
  pictures: Schema.Array(Schema.String),
  faults: Schema.Array(CoordinatorFault),
  /** The rounds before this one, oldest first. */
  earlier: Schema.Array(
    Schema.Struct({ summary: Schema.String, faults: Schema.Array(CoordinatorFault) }),
  ),
});
export type CoordinatorCheck = typeof CoordinatorCheck.Type;

export const CoordinatorChecking = Schema.Struct({
  on: Schema.Boolean,
  perDay: Schema.Int,
  /** Work that ended before this is never checked. Null until the server starts with it. */
  from: Schema.NullOr(IsoDateTime),
  /** When the checks of the last 24 hours started. */
  started: Schema.Array(IsoDateTime),
});
export type CoordinatorChecking = typeof CoordinatorChecking.Type;

/** What the strict checker would do with a permission. In the trial it only writes it down. */
export const CoordinatorStrictNote = Schema.Struct({
  /** The session and its request. */
  id: Schema.String,
  threadId: ThreadId,
  at: IsoDateTime,
  /** The command in one plain sentence. */
  what: Schema.String,
  /** `allow`: once, after an hour without an answer. `rewrite`: back for a simpler command. */
  would: Schema.Literals(["allow", "rewrite", "ask"]),
  why: Schema.String,
  /** Null until the user answers. */
  user: Schema.NullOr(Schema.Literals(["allowed", "refused"])),
});
export type CoordinatorStrictNote = typeof CoordinatorStrictNote.Type;

export const CoordinatorNotes = Schema.Struct({
  revision: NonNegativeInt,
  /** Puts questions of the sessions on the map into plain words. */
  reads: Schema.Boolean,
  /** Answers the clear ones without the user. Only counts while it reads. */
  answers: Schema.Boolean,
  rules: Schema.Array(CoordinatorRule),
  notes: Schema.Array(CoordinatorNote),
  purposes: Schema.Record(ThreadId, CoordinatorPurpose),
  asks: Schema.Array(CoordinatorAsk),
  /** Newest first. */
  decisions: Schema.Array(CoordinatorDecision),
  // A notebook from before the checks has none of these, and it must stay readable.
  checking: CoordinatorChecking.pipe(
    Schema.withDecodingDefault(Effect.succeed({ on: true, perDay: 30, from: null, started: [] })),
  ),
  checks: Schema.Array(CoordinatorCheck).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Newest first. */
  strict: Schema.Array(CoordinatorStrictNote).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type CoordinatorNotes = typeof CoordinatorNotes.Type;

const RuleText = TrimmedNonEmptyString.check(Schema.isMaxLength(300));

export const CoordinatorNotesChange = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("switch"),
    reads: Schema.optionalKey(Schema.Boolean),
    answers: Schema.optionalKey(Schema.Boolean),
    checks: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ type: Schema.Literal("rule-add"), text: RuleText }),
  Schema.Struct({ type: Schema.Literal("rule-off"), id: Schema.String, off: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("note-add"), text: RuleText }),
  Schema.Struct({ type: Schema.Literal("note-remove"), id: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("purpose"),
    threadId: ThreadId,
    purpose: CoordinatorPurpose,
  }),
  /** The user answers it themselves, so the coordinator stops to read it. */
  Schema.Struct({ type: Schema.Literal("mine"), threadId: ThreadId, askId: Schema.String }),
  /** The user took a decision back. The client that sends this also tells the session. */
  Schema.Struct({
    type: Schema.Literal("decision-changed"),
    id: Schema.String,
    to: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
  }),
  Schema.Struct({
    type: Schema.Literal("check-limit"),
    perDay: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
  }),
  /** The day's checks are used up, and the user wants the same number again now. */
  Schema.Struct({ type: Schema.Literal("check-more") }),
  Schema.Struct({ type: Schema.Literal("check-again"), threadId: ThreadId }),
  /** The user takes the work with the faults that are left. */
  Schema.Struct({ type: Schema.Literal("check-accept"), threadId: ThreadId }),
]);
export type CoordinatorNotesChange = typeof CoordinatorNotesChange.Type;

export class CoordinatorNotesError extends Schema.TaggedError<CoordinatorNotesError>()(
  "CoordinatorNotesError",
  {
    message: Schema.String,
    /** `mine` came too late: the coordinator gave its answer already. */
    isAnswered: Schema.optionalKey(Schema.Boolean),
    cause: Schema.optional(Schema.Defect()),
  },
) {}
