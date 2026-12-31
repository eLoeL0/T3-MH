import { stripInlineMarkdown } from "@t3tools/shared/inbox";
import { stripReplyTags } from "@t3tools/shared/replyTags";

import type { InboxCardModel } from "../inbox/InboxCard";

const NO_SENTENCE = /^(?:#{1,6}\s|\||(?:[-*_]\s*){3,}$|!\[[^\]]*\]\([^)]*\)$|<[^>]+>$)/;
const LIST_MARKS = /^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)+/;
const MOST = 3;

/** Each one stays inline markdown. */
function sentences(body: string): string[] {
  const lines: string[] = [];
  let fenced = false;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```") || line.startsWith("~~~")) {
      fenced = !fenced;
      continue;
    }
    if (fenced || line === "" || NO_SENTENCE.test(line)) continue;
    lines.push(line.replace(LIST_MARKS, ""));
  }
  return lines;
}

function fewest(lines: ReadonlyArray<string>): ReadonlyArray<string> {
  const last = lines.at(-1);
  // The question itself often stands at the end of the report.
  return lines.length > MOST && last !== undefined && /\?\W*$/.test(last)
    ? [...lines.slice(0, MOST - 1), last]
    : lines.slice(0, MOST);
}

/** Line one of many reports only says where the work was: `SITE > OLD SHOP > DEAD`. */
const isPlace = (headline: string) => headline.includes(" > ") && !/\p{Ll}/u.test(headline);
const LEADING_BOLD = /^\*\*([^*]+)\*\*\s*(.*)$/;

/** The question of a report, and the few lines that stand under it. */
export function bubbleText(card: Pick<InboxCardModel, "headline" | "body" | "ask">): {
  readonly title: string;
  readonly lines: ReadonlyArray<string>;
} {
  if (card.ask) return { title: card.ask.question, lines: card.ask.lines };
  const lines = sentences(card.body ?? "");
  const answer = isPlace(card.headline) ? LEADING_BOLD.exec(lines[0] ?? "") : null;
  if (answer === null) return { title: card.headline, lines: fewest(lines) };
  const rest = answer[2] ? [answer[2], ...lines.slice(1)] : lines.slice(1);
  return { title: stripInlineMarkdown(stripReplyTags(answer[1]!)), lines: fewest(rest) };
}

const LABEL_END = /: | — /;

/** `Rent it: It costs 40 € a month` reads faster as a name and a line under it. */
export function optionText(option: {
  readonly label: string;
  readonly description: string | null;
}): {
  readonly label: string;
  readonly description: string | null;
} {
  const label = stripInlineMarkdown(option.label);
  const description = option.description && stripInlineMarkdown(option.description);
  if (description) return { label, description: description === label ? null : description };
  const end = LABEL_END.exec(label);
  if (end === null || end.index === 0) return { label, description: null };
  return { label: label.slice(0, end.index), description: label.slice(end.index + end[0].length) };
}
