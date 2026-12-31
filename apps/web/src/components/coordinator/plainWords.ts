import type {
  CoordinatorAsk,
  CoordinatorCard,
  CoordinatorOption,
} from "@t3tools/contracts/coordinatorNotes";
import { orderedTargets } from "@t3tools/shared/pushOrder";

import type { InboxCardModel, InboxCardOption } from "../inbox/InboxCard";

export type RawCard = Pick<
  InboxCardModel,
  "kind" | "askId" | "questionId" | "headline" | "ask" | "options" | "reply"
>;

export interface AnswerOption extends InboxCardOption {
  /** The words of the second press. Null for an answer that can be undone. */
  readonly final: string | null;
  /** The session's own words, when they let it push. The user must read what they order. */
  readonly said: string | null;
}

export interface PlainCard {
  readonly words: CoordinatorCard;
  readonly options: ReadonlyArray<AnswerOption>;
}

/** Whether the session may push once these words are the user's answer to its message. */
function ordersPush(text: string, card: RawCard): boolean {
  const message = [
    "## Options",
    card.ask?.question ?? card.headline,
    ...card.options.map(
      ({ number, label, recommended }) =>
        `${number}. ${label}${recommended ? " (recommended)" : ""}`,
    ),
  ].join("\n");
  return (orderedTargets(text, message)?.size ?? 0) > 0;
}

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
    const isPush = card.kind === "report" && ordersPush(`Option ${number}: ${label}`, card);
    return { ...words, selected, run, said: isPush ? label : null };
  }
  const text = option.reply?.trim() ?? "";
  const { reply } = card;
  // The user never read these words, so they must not be an order to push.
  const isRefused =
    text === "" ||
    card.kind !== "report" ||
    reply.disabledReason !== null ||
    ordersPush(text, card);
  if (isRefused) return null;
  return {
    ...words,
    selected: false,
    said: null,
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
