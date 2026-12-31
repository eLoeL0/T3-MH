import type {
  CoordinatorAsk,
  CoordinatorCard,
  CoordinatorOption,
} from "@t3tools/contracts/coordinatorNotes";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import type { InboxCardOption } from "../inbox/InboxCard";
import { plainCard, type RawCard } from "./plainWords";

const option = (number: number, label: string, more: Partial<InboxCardOption> = {}) => ({
  number,
  label,
  description: null,
  recommended: false,
  preselect: false,
  selected: false,
  run: vi.fn(),
  ...more,
});

const raw = (more: Partial<RawCard> = {}): RawCard => ({
  kind: "report",
  askId: "run-1",
  questionId: null,
  lastMessage: "",
  options: [option(1, "Approach B", { recommended: true, preselect: true }), option(2, "Wait")],
  reply: { disabledReason: null, run: vi.fn() },
  ...more,
});

const plain = (original: number | null, more: Partial<CoordinatorOption> = {}) => ({
  original,
  reply: null,
  label: `Plain ${original}`,
  happens: "It costs 4 € a month.",
  recommended: false,
  final: null,
  ...more,
});

const words = (more: Partial<CoordinatorCard> = {}): CoordinatorCard => ({
  questionId: null,
  title: "Rent a small server?",
  lines: ["The old one is full."],
  catch: null,
  picture: null,
  options: [plain(2), plain(1, { recommended: true })],
  verdict: null,
  facts: [],
  why: "It is cheap.",
  meanwhile: "It waits.",
  ...more,
});

const ask = (cards: ReadonlyArray<CoordinatorCard>, more: Partial<CoordinatorAsk> = {}) => ({
  threadId: ThreadId.make("thread"),
  askId: "run-1",
  at: "2026-12-30T10:00:00.000Z",
  state: "ready" as const,
  needsUser: true,
  cards,
  ...more,
});

describe("plainCard", () => {
  it("puts the plain words over the session's own options, in their own order", () => {
    const card = raw();
    const shown = plainCard(card, ask([words()]))!;
    expect(shown.words.title).toBe("Rent a small server?");
    expect(shown.options).toMatchObject([
      { number: 1, label: "Plain 2", preselect: false },
      { number: 2, label: "Plain 1", description: "It costs 4 € a month.", preselect: true },
    ]);
    shown.options[1]!.run();
    expect(card.options[0]!.run).toHaveBeenCalledOnce();
    expect(card.options[1]!.run).not.toHaveBeenCalled();
  });

  it("sends the coordinator's words for an answer that the session did not offer", () => {
    const card = raw();
    const options = [plain(1, { recommended: true }), plain(null, { reply: "Try it for a week." })];
    plainCard(card, ask([words({ options })]))!.options[1]!.run();
    expect(card.reply.run).toHaveBeenCalledExactlyOnceWith({
      text: "Try it for a week.",
      context: null,
      attachments: [],
    });
  });

  it("knows the two answers of a permission, and never shows the one for the whole session", () => {
    const card = raw({
      kind: "approval",
      askId: "request-1",
      options: [option(1, "Allow"), option(2, "Allow for this session"), option(3, "Decline")],
    });
    const shown = plainCard(
      card,
      ask([words({ options: [plain(1), plain(2)] })], { askId: "request-1" }),
    )!;
    expect(shown.options).toHaveLength(2);
    shown.options[1]!.run();
    expect(card.options[2]!.run).toHaveBeenCalledOnce();
    expect(card.options[1]!.run).not.toHaveBeenCalled();
  });

  it("takes the card of the question that the form stands at", () => {
    const cards = [
      words({ questionId: "a", title: "A?" }),
      words({ questionId: "b", title: "B?" }),
    ];
    const shown = plainCard(raw({ kind: "input", questionId: "b" }), ask(cards));
    expect(shown?.words.title).toBe("B?");
  });

  it("shows the session's own words with an answer that lets it push", () => {
    const card = raw({ options: [option(1, "Push it to production"), option(2, "Wait")] });
    const shown = plainCard(card, ask([words({ options: [plain(1), plain(2)] })]))!;
    expect(shown.options.map(({ said }) => said)).toEqual(["Push it to production", null]);
  });

  it("shows them for a form too, whose answer the push lock reads as the user's word", () => {
    const options = [option(1, "Push it to production"), option(2, "Wait")];
    const card = raw({ kind: "input", options });
    const shown = plainCard(
      card,
      ask([words({ options: [plain(1, { label: "Finish it" }), plain(2)] })]),
    )!;
    expect(shown.options.map(({ said }) => said)).toEqual(["Push it to production", null]);
  });

  it("shows the words that go out when they are not the words of the button", () => {
    const options = [
      plain(null, { label: "Try it first", reply: "Rent it for a week, then ask me again." }),
      plain(null, { label: "Try it for a week", reply: " Try it for a week. " }),
      plain(1),
    ];
    const shown = plainCard(raw(), ask([words({ options })]))!;
    expect(shown.options.map(({ sends }) => sends)).toEqual([
      "Rent it for a week, then ask me again.",
      null,
      null,
    ]);
  });

  const reply = (text: string) => [plain(1), plain(null, { reply: text })];
  const pushes = "Ready.\n\n## Options\n1. Push it to production (recommended)\n2. Wait";
  it.each<[string, RawCard, CoordinatorAsk | null]>([
    ["nothing to say", raw(), null],
    ["it still reads", raw(), ask([words()], { state: "reading" })],
    ["it gave up", raw(), ask([], { state: "raw" })],
    ["the session asks something else by now", raw({ askId: "run-2" }), ask([words()])],
    ["the session's message is not here yet", raw({ askId: null }), ask([words()])],
    ["no card", raw(), ask([])],
    ["a card for another question", raw({ questionId: "b" }), ask([words({ questionId: "a" })])],
    ["an option that is not there", raw(), ask([words({ options: [plain(1), plain(3)] })])],
    ["the same option twice", raw(), ask([words({ options: [plain(1), plain(1)] })])],
    ["no options at all", raw(), ask([words({ options: [] })])],
    [
      "an option that only opens the box",
      raw({
        options: [option(1, "Merge it"), option(2, "Change something", { opensReply: true })],
      }),
      ask([words()]),
    ],
    ["an option without anything behind it", raw(), ask([words({ options: reply("  ") })])],
    [
      "own words for a form",
      raw({ kind: "input" }),
      ask([words({ options: reply("Try it for a week.") })]),
    ],
    [
      "own words for a session that takes none",
      raw({ reply: { disabledReason: "Not started.", run: vi.fn() } }),
      ask([words({ options: reply("Try it for a week.") })]),
    ],
    [
      "own words that order a push",
      raw(),
      ask([words({ options: reply("Fix it and push it to production.") })]),
    ],
    // The push lock reads "yes" as the recommended option of the session's message.
    [
      "a yes that would order a push",
      raw({ lastMessage: pushes }),
      ask([words({ options: [plain(2), plain(null, { reply: "Yes" })] })]),
    ],
    // Its own words alone would not say what they order.
    [
      "a yes in a form that orders the push of the message before",
      raw({ kind: "input", lastMessage: pushes, options: [option(1, "Yes"), option(2, "No")] }),
      ask([words()]),
    ],
    [
      "a yes to a question that is the push",
      raw({
        lastMessage: "Push it to production?\n\n## Options\nPush it to production?\n1. Yes\n2. No",
        options: [option(1, "Yes"), option(2, "No")],
      }),
      ask([words()]),
    ],
    [
      "a permission that hides one of the two answers",
      raw({
        kind: "approval",
        options: [option(1, "Allow"), option(2, "Session"), option(3, "Decline")],
      }),
      ask([words({ options: [plain(1)] })]),
    ],
    [
      "a permission that can no longer be answered",
      raw({ kind: "approval", options: [] }),
      ask([words()]),
    ],
  ])("shows the session's own words: %s", (_name, card, open) => {
    expect(plainCard(card, open)).toBeNull();
  });
});
