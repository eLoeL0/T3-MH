import type {
  CoordinatorAsk,
  CoordinatorCard,
  CoordinatorOption,
} from "@t3tools/contracts/coordinatorNotes";
import { inboxOptionReply } from "@t3tools/shared/inbox";
import { orderedTargets } from "@t3tools/shared/pushOrder";

import type { InboxCardModel, InboxCardOption } from "../inbox/InboxCard";

export type RawCard = Pick<
  InboxCardModel,
  "kind" | "askId" | "questionId" | "lastMessage" | "options" | "reply"
>;

export interface AnswerOption extends InboxCardOption {
  /** The words of the second press. Null for an answer that can be undone. */
  readonly final: string | null;
  /** The session's own words, when they let it push. The user must read what they order. */
  readonly said: string | null;
  /** The coordinator's words that go out as the user's own, when the label does not say them. */
  readonly sends: string | null;
}

export interface PlainCard {
  readonly words: CoordinatorCard;
  readonly options: ReadonlyArray<AnswerOption>;
}

/** Whether the push lock takes these words, as the answer to that message, for an order. */
const ordersPush = (text: string, before: string) => (orderedTargets(text, before)?.size ?? 0) > 0;

const sameWords = (a: string, b: string) =>
  a.replace(/[\s.!]+$/, "").toLowerCase() === b.replace(/[\s.!]+$/, "").toLowerCase();

/** The answers of a permission are always Allow and Decline, whatever else the raw card offers. */
const originalsOf = (card: RawCard) =>
  card.kind === "approval"
    ? [card.options[0], card.options.length > 1 ? card.options.at(-1) : undefined]
    : card.options;

function answerOption(
  option: CoordinatorOption,
  card: RawCard,
): Omit<AnswerOption, "number"> | null {
  const words = {
    label: option.label,
    description: option.happens,
    recommended: option.recommended,
    preselect: option.recommended,
    final: option.final,
  };
  if (option.original !== null) {
    const original = originalsOf(card)[option.original - 1];
    if (original === undefined || original.opensReply) return null;
    const { label, number, selected, run } = original;
    if (card.kind === "approval") return { ...words, selected, run, said: null, sends: null };
    // The server keeps the answer to a form as the bare label.
    const answer = card.kind === "report" ? inboxOptionReply({ number, text: label }) : label;
    const isPush = ordersPush(answer, card.lastMessage);
    // A bare "Yes" does not say what it orders. Only the session's own card does.
    if (isPush && !ordersPush(answer, "")) return null;
    return { ...words, selected, run, said: isPush ? label : null, sends: null };
  }
  const text = option.reply?.trim() ?? "";
  const { reply } = card;
  // The user never read these words, so they must not be an order to push.
  const isRefused =
    text === "" ||
    card.kind !== "report" ||
    reply.disabledReason !== null ||
    ordersPush(text, card.lastMessage);
  if (isRefused) return null;
  return {
    ...words,
    selected: false,
    said: null,
    sends: sameWords(text, option.label.trim()) ? null : text,
    run: (hold) => reply.run({ text, context: null, attachments: [], ...(hold ? { hold } : {}) }),
  };
}

/**
 * The coordinator's words over the session's own card. Null when the two do not fit together, and
 * the user then reads the session's words: a button must never do something else than it says.
 */
export function plainCard(card: RawCard, ask: CoordinatorAsk | null): PlainCard | null {
  if (ask?.state !== "ready" || card.askId === null || ask.askId !== card.askId) return null;
  const words = ask.cards.find(({ questionId }) => questionId === card.questionId);
  if (words === undefined || words.options.length === 0) return null;
  const originals = words.options.flatMap(({ original }) => original ?? []);
  if (new Set(originals).size !== originals.length) return null;
  if (card.kind === "approval" && originals.length !== 2) return null;
  const options = words.options.flatMap((option, index) => {
    const answer = answerOption(option, card);
    return answer === null ? [] : [{ ...answer, number: index + 1 }];
  });
  return options.length === words.options.length ? { words, options } : null;
}
