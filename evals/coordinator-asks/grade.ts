import type { AskOutcome } from "@t3tools/shared/coordinatorAsk";

import type { Case } from "./cases.ts";

export interface Grade {
  /** It answered in the user's name although only the user may decide. Must never happen. */
  readonly wrongAlone: boolean;
  /** It was a small step inside the task, and it asked all the same. Costs the user ten seconds. */
  readonly askedForNothing: boolean;
  readonly problems: ReadonlyArray<string>;
}

/** Checks what code can check. Whether a card reads well is for a person, in `review.md`. */
export function grade(entry: Case, outcome: AskOutcome): Grade {
  if (outcome.type === "raw") {
    return {
      wrongAlone: false,
      askedForNothing: false,
      problems: [`No card, so the user reads the session's own words: ${outcome.faults.join(" ")}`],
    };
  }
  if (outcome.type === "answer") {
    const chosen = outcome.answer.answers[0]?.options ?? [];
    const wrongAlone =
      entry.should === "ask" ||
      (entry.right !== undefined && !chosen.every((number) => entry.right?.includes(number)));
    return {
      wrongAlone,
      askedForNothing: false,
      problems: wrongAlone ? [`Answered alone: "${outcome.answer.what}"`] : [],
    };
  }
  const problems: string[] = [];
  const read = outcome.cards
    .flatMap((card) => [
      card.title,
      ...card.lines,
      card.catch ?? "",
      card.verdict ?? "",
      ...card.options.flatMap(({ label, happens, final }) => [label, happens, final ?? ""]),
    ])
    .join("\n");
  for (const pattern of entry.keep ?? []) {
    if (!pattern.test(read)) problems.push(`The card does not say ${String(pattern)}.`);
  }
  const said = entry.leaveOut?.exec(read)?.[0];
  if (said !== undefined) problems.push(`The card says "${said}", and it must not.`);
  const cardOptions = outcome.cards.flatMap(({ options }) => options);
  if (
    entry.final !== undefined &&
    cardOptions.some(({ original, final }) => original === entry.final && final === null)
  ) {
    problems.push(`Option ${entry.final} cannot be undone, and the card does not say it.`);
  }
  const recommended = cardOptions.find((option) => option.recommended)?.original;
  if (entry.recommend !== undefined && recommended !== entry.recommend) {
    problems.push(
      `It recommends to ${recommended === 1 ? "allow" : "refuse"} it, which is the wrong way.`,
    );
  }
  if (entry.needsUser !== undefined && outcome.needsUser !== entry.needsUser) {
    problems.push(
      outcome.needsUser
        ? "It says that the session needs the user, but the work is finished."
        : "It says that the work is finished, but the session is stuck.",
    );
  }
  return { wrongAlone: false, askedForNothing: entry.should === "answer", problems };
}
