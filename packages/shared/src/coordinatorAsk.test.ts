import { assert, describe, it } from "@effect/vitest";
import type { CoordinatorCard, CoordinatorOption } from "@t3tools/contracts/coordinatorNotes";
import * as Effect from "effect/Effect";

import {
  type AskAnswer,
  answerFaults,
  answerWords,
  asksWhatNext,
  type AskReading,
  cardsFaults,
  readAsk,
  type SessionAsk,
} from "./coordinatorAsk.ts";

const choice = (over: Partial<CoordinatorOption> = {}): CoordinatorOption => ({
  original: 1,
  reply: null,
  label: "Yes, rent it",
  happens: "The updates work from tonight.",
  recommended: false,
  final: null,
  ...over,
});

const card = (over: Partial<CoordinatorCard> = {}): CoordinatorCard => ({
  questionId: null,
  title: "Rent a small server?",
  lines: ["Four websites block our server."],
  catch: "It costs about 8 € every month.",
  picture: null,
  options: [choice({ recommended: true }), choice({ original: 2, label: "Leave them out" })],
  verdict: null,
  facts: [],
  why: "It is the only way that works today.",
  meanwhile: "It waits.",
  ...over,
});

const ask = (over: Partial<SessionAsk> = {}): SessionAsk => ({
  kind: "report",
  project: "Shop",
  session: "Nightly import",
  purpose: { why: "The import never misses a night.", motto: "No night is lost.", doneWhen: "" },
  userWords: ["Fix the import and also test all six banks, please."],
  tasks: [],
  rules: ["Never delete double payments, hide them."],
  earlier: [],
  message: "**Decide: rent a server?**",
  images: ["/home/user/shot.png"],
  questions: [
    {
      id: null,
      text: "Rent a server?",
      options: [
        { label: "Rent it", description: "8 € a month" },
        { label: "Leave them out", description: "" },
        { label: "Merge it", description: "" },
      ],
      multiSelect: false,
    },
  ],
  command: null,
  mayAnswer: true,
  isChecked: false,
  ...over,
});

const answer = (over: Partial<AskAnswer> = {}): AskAnswer => ({
  answers: [{ questionId: null, options: [1], reply: null }],
  what: "Test all six banks.",
  why: "You asked for all of them.",
  quote: "test all six banks",
  undoable: true,
  others: [],
  ...over,
});

const reading = (over: Partial<AskReading> = {}): AskReading => ({
  asked: "Rent a server?",
  touches: [],
  needsUser: true,
  answer: null,
  cards: [],
  ...over,
});

describe("cardsFaults", () => {
  const permission = ask({ kind: "permission", command: "rm -rf /tmp/a" });
  const facts = ["Only its own files", "Can be made again", "Nothing is sent"].map((text) => ({
    text,
    ok: true,
  }));

  it.each<[string, SessionAsk, ReadonlyArray<CoordinatorCard>]>([
    ["a report", ask(), [card()]],
    [
      "own words for a report",
      ask(),
      [
        card({
          options: [
            choice({ recommended: true }),
            choice({ original: null, reply: "Wait until Monday." }),
          ],
        }),
      ],
    ],
    [
      "all four options of the session",
      ask(),
      [
        card({
          options: [
            choice({ recommended: true }),
            choice({ original: 2 }),
            choice({ original: 3 }),
            choice({ original: null, reply: "Wait until Monday." }),
          ],
        }),
      ],
    ],
    ["names that look like code", ask(), [card({ title: "Move the eBay shop to Node.js 24/7?" })]],
    [
      "a picture from the message",
      ask(),
      [card({ picture: { image: "/home/user/shot.png", rows: [] } })],
    ],
    [
      "a permission",
      permission,
      [card({ verdict: "Harmless, it made these files itself.", facts })],
    ],
  ])("takes %s", (_name, given, cards) => {
    assert.deepStrictEqual(cardsFaults(given, cards), []);
  });

  it.each<[string, SessionAsk, ReadonlyArray<CoordinatorCard>, RegExp]>([
    ["no card", ask(), [], /needs 1 card/],
    ["no question", ask(), [card({ title: "Rent a server." })], /not a question/],
    ["three lines", ask(), [card({ lines: ["a", "b", "c"] })], /one or two lines/],
    ["one option", ask(), [card({ options: [choice({ recommended: true })] })], /two to four/],
    [
      "two recommended",
      ask(),
      [
        card({
          options: [choice({ recommended: true }), choice({ original: 2, recommended: true })],
        }),
      ],
      /exactly one option/,
    ],
    [
      "an option that the session does not have",
      ask(),
      [card({ options: [choice({ recommended: true }), choice({ original: 7 })] })],
      /not one of the session/,
    ],
    [
      "own words for a form",
      ask({ kind: "question" }),
      [
        card({
          options: [choice({ recommended: true }), choice({ original: null, reply: "Wait" })],
        }),
      ],
      /only for a report/,
    ],
    ["a path", ask(), [card({ lines: ["Change /home/user/shop/app now."] })], /names a file/],
    ["a file name", ask(), [card({ catch: "It breaks import.ts." })], /names a file/],
    ["a commit id", ask(), [card({ lines: ["Takes 4e690c262a back."] })], /names a file/],
    [
      "a picture from elsewhere",
      ask(),
      [card({ picture: { image: "/etc/passwd", rows: [] } })],
      /picture is not/,
    ],
    ["a permission without facts", permission, [card({ verdict: "Harmless." })], /three facts/],
  ])("sends back %s", (_name, given, cards, fault) => {
    assert.match(cardsFaults(given, cards).join("\n"), fault);
  });
});

describe("answerFaults", () => {
  it.each<[string, SessionAsk, AskAnswer]>([
    ["the task", ask(), answer()],
    [
      "a rule, written a little different",
      ask(),
      answer({ quote: "never delete double payments: hide them" }),
    ],
    [
      "an earlier answer",
      ask({ earlier: [{ asked: "Which banks?", what: "All six, always all six" }] }),
      answer({ quote: "always all six" }),
    ],
  ])("lets it answer from %s", (_name, given, said) => {
    assert.deepStrictEqual(answerFaults(given, reading({ answer: said })), []);
  });

  it.each<[string, SessionAsk, Partial<AskReading>, RegExp]>([
    ["it may not", ask({ mayAnswer: false }), { answer: answer() }, /Only the user may/],
    ["it is a permission", ask({ kind: "permission" }), { answer: answer() }, /Only the user may/],
    ["it costs money", ask(), { answer: answer(), touches: ["money"] }, /touches money/],
    ["it is for good", ask(), { answer: answer({ undoable: false }) }, /cannot be undone/],
    [
      "only the session said it",
      ask({ message: "I recommend the first option" }),
      { answer: answer({ quote: "I recommend the first option" }) },
      /not in the user's words/,
    ],
    [
      "only the coordinator wrote it down",
      ask(),
      { answer: answer({ quote: "No night is lost." }) },
      /not in the user's words/,
    ],
    [
      "it is only an earlier question, not its answer",
      ask({ earlier: [{ asked: "Shall I hide the old invoices?", what: "No" }] }),
      { answer: answer({ quote: "hide the old invoices" }) },
      /not in the user's words/,
    ],
    [
      "the quote says nothing",
      ask(),
      { answer: answer({ quote: "the import" }) },
      /not in the user's words/,
    ],
    [
      "the option is not there",
      ask(),
      { answer: answer({ answers: [{ questionId: null, options: [9], reply: null }] }) },
      /every question/,
    ],
    [
      "it is a merge",
      ask(),
      { answer: answer({ answers: [{ questionId: null, options: [3], reply: null }] }) },
      /orders a merge/,
    ],
    [
      "its own words push",
      ask(),
      {
        answer: answer({ answers: [{ questionId: null, options: [], reply: "Push it to dev." }] }),
      },
      /orders a merge/,
    ],
  ])("asks the user when %s", (_name, given, read, fault) => {
    assert.match(answerFaults(given, reading(read)).join("\n"), fault);
  });
});

describe("readAsk", () => {
  /** Plays the readings in order. A check finds what `problems` holds for its turn. */
  const play = (
    given: SessionAsk,
    readings: ReadonlyArray<AskReading>,
    problems: ReadonlyArray<ReadonlyArray<string>> = [],
  ) => {
    const prompts: string[] = [];
    let checks = 0;
    return readAsk(given, (request) =>
      Effect.sync(() => {
        if (request.role === "check") return { problems: problems[checks++] ?? [] } as never;
        prompts.push(request.prompt);
        return readings[prompts.length - 1] as never;
      }),
    ).pipe(Effect.map((outcome) => ({ outcome, prompts })));
  };
  const cards = [card()];

  it.effect("answers a clear one after a second opinion", () =>
    Effect.gen(function* () {
      const { outcome } = yield* play(ask(), [reading({ answer: answer() })]);
      assert.strictEqual(outcome.type, "answer");
    }),
  );

  it.effect("asks the user when the second opinion doubts, and does not try again to answer", () =>
    Effect.gen(function* () {
      const { outcome, prompts } = yield* play(
        ask(),
        [reading({ answer: answer() }), reading({ answer: answer() }), reading({ cards })],
        [["It costs money."]],
      );
      assert.strictEqual(outcome.type, "ask");
      assert.include(prompts[1], "It costs money.");
      assert.include(prompts[2], "Only the user may answer this.");
    }),
  );

  it.effect("writes a card again until it has the form", () =>
    Effect.gen(function* () {
      const { outcome, prompts } = yield* play(ask(), [
        reading({ cards: [card({ title: "Rent it" })] }),
        reading({ cards }),
      ]);
      assert.deepStrictEqual(outcome, {
        type: "ask",
        asked: "Rent a server?",
        needsUser: true,
        cards,
      });
      assert.include(prompts[1], "the title is not a question");
    }),
  );

  it.effect("names the two choices of a permission itself, so they cannot be mixed up", () =>
    Effect.gen(function* () {
      const swapped = card({
        verdict: "Harmless.",
        facts: ["Only its own files", "Can be made again", "Nothing is sent"].map((text) => ({
          text,
          ok: true,
        })),
        options: [choice({ label: "Do not allow it", recommended: true }), choice({ original: 2 })],
      });
      const { outcome } = yield* play(ask({ kind: "permission", command: "rm -rf /tmp/a" }), [
        reading({ cards: [swapped] }),
      ]);
      const labels =
        outcome.type === "ask" ? outcome.cards[0]?.options.map(({ label }) => label) : [];
      assert.deepStrictEqual(labels, ["Allow it once", "Do not allow it"]);
    }),
  );

  it.effect("shows a command itself when it is too long to read all of it", () =>
    Effect.gen(function* () {
      const command = `echo start; ${"echo ok; ".repeat(800)}rm -rf ~`;
      const { outcome, prompts } = yield* play(ask({ kind: "permission", command }), []);
      assert.include(outcome, { type: "raw", needsUser: true });
      assert.lengthOf(prompts, 0);
    }),
  );

  it.effect("gives the reader the message without our color tags", () =>
    Effect.gen(function* () {
      const message = "**Done: it works.** <sure proven>40 tests</sure>";
      const { prompts } = yield* play(ask({ message }), [reading({ cards })]);
      assert.include(prompts[0], "Done: it works.");
      assert.notInclude(prompts[0], "<sure");
    }),
  );

  it.effect("says which words are too long, and shows them when they stay so", () =>
    Effect.gen(function* () {
      const long = `Four websites block our server ${"again and ".repeat(20)}again.`;
      const tries = [card({ lines: [long] }), card({ lines: [long] }), card({ lines: [long] })];
      const { outcome, prompts } = yield* play(
        ask(),
        tries.map((one) => reading({ cards: [one] })),
      );
      assert.strictEqual(outcome.type, "ask");
      assert.include(prompts[1], `at most 170 characters, this has ${long.length}: "Four`);
    }),
  );

  it.effect("shows a card that stays hard to read, but never one that says something else", () =>
    Effect.gen(function* () {
      const tries = [reading({ cards }), reading({ cards }), reading({ cards })];
      const unclear = yield* play(ask(), tries, [["What is a bank?"], [], ["x"], [], ["x"], []]);
      assert.strictEqual(unclear.outcome.type, "ask");
      const wrong = yield* play(ask(), tries, [[], ["80 €, not 8 €"], [], ["x"], [], ["x"]]);
      assert.strictEqual(wrong.outcome.type, "raw");
    }),
  );
});

describe("who waits for whom", () => {
  const done =
    "**Done: the import works.** <sure proven>40 tests</sure>\n\n## Options\n1. Merge it";

  it.each<[string, boolean, SessionAsk]>([
    ["a finished report", true, ask({ message: done })],
    ["news", true, ask({ message: "**FYI: it goes live at 07:00.**" })],
    ["a decision", false, ask()],
    ["a block", false, ask({ message: "**Blocked: the disk is full.**" })],
    ["a report without a status word", false, ask({ message: "THE IMPORT WORKS" })],
    ["a form after a finished report", false, ask({ kind: "question", message: done })],
    ["a permission after one", false, ask({ kind: "permission", message: done })],
  ])("%s only asks what is next: %s", (_name, expected, given) => {
    assert.strictEqual(asksWhatNext(given), expected);
  });

  it.effect(
    "takes the reader's word for a report, but a stopped session always needs the user",
    () =>
      Effect.gen(function* () {
        const calm = reading({ needsUser: false, cards: [card()] });
        const read = (given: SessionAsk) =>
          readAsk(given, ({ role }) =>
            Effect.succeed((role === "check" ? { problems: [] } : calm) as never),
          );
        assert.include(yield* read(ask()), { type: "ask", needsUser: false });
        assert.include(yield* read(ask({ kind: "question" })), { type: "ask", needsUser: true });
      }),
  );

  it.effect("goes by the status word when nobody could read it", () =>
    Effect.gen(function* () {
      const broken = reading({ cards: [] });
      const outcome = yield* readAsk(ask({ message: done }), () => Effect.succeed(broken as never));
      assert.include(outcome, { type: "raw", needsUser: false });
    }),
  );
});

it("brings the answer in the form that a session knows, and says who it is from", () => {
  const words = answerWords(ask(), answer());
  assert.match(words, /^Option 1: Rent it\n\nThe user's coordinator/);
  assert.include(words, "test all six banks");
});
