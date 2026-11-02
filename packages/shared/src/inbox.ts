import { stripReplyTags } from "./replyTags.ts";
import type {
  OrchestrationMessageContext,
  OrchestrationV2InboxPriority,
  UnknownContextRecord,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "./composerContextReferences.ts";

export const INBOX_PRIORITIES: ReadonlyArray<OrchestrationV2InboxPriority> = [
  "urgent",
  "high",
  "medium",
  "low",
];

export const INBOX_PRIORITY_LABELS: Readonly<Record<OrchestrationV2InboxPriority, string>> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
};

const PRIORITY_WEIGHT: Readonly<Record<OrchestrationV2InboxPriority, number>> = {
  urgent: 9,
  high: 7,
  medium: 5,
  low: 2,
};

/** One project step outweighs any priority, so the most important project never waits behind a side one. */
const INBOX_PROJECT_STEP = 100;

export function inboxPriorityWeight(
  priority: OrchestrationV2InboxPriority | null | undefined,
): number {
  return priority ? PRIORITY_WEIGHT[priority] : PRIORITY_WEIGHT.medium;
}

function inboxProjectWeight(projectId: string, order: ReadonlyArray<string>): number {
  const index = order.indexOf(projectId);
  return index === -1 ? 0 : (order.length - index) * INBOX_PROJECT_STEP;
}

/** The one order the Inbox list and the task queue both use. Higher goes first. */
export function inboxScore(
  item: {
    readonly projectId: string;
    readonly priority: OrchestrationV2InboxPriority | null | undefined;
  },
  projectOrder: ReadonlyArray<string>,
): number {
  return inboxProjectWeight(item.projectId, projectOrder) + inboxPriorityWeight(item.priority);
}

/** `score` from `inboxScore` with the item's own environment's project order. `at` is epoch ms. */
export interface InboxRanked {
  readonly score: number;
  readonly urgent: boolean;
  readonly at: number;
}

/** Needs you: Urgent lifted above everything, then score, then newest activity first. */
export function compareInboxList(a: InboxRanked, b: InboxRanked): number {
  return Number(b.urgent) - Number(a.urgent) || b.score - a.score || b.at - a.at;
}

/** The queue: Urgent first (it does not wait for a slot), then score, then oldest filed first. */
export function compareInboxQueue(a: InboxRanked, b: InboxRanked): number {
  return Number(b.urgent) - Number(a.urgent) || b.score - a.score || a.at - b.at;
}

export const INBOX_BRIEF_CONTEXT_KIND = "inbox-brief";
const INBOX_BRIEF_CONTEXT_ID = "inbox-brief-v1";
const INBOX_BRIEF_LABEL = "Inbox reply format";

export const INBOX_AGENT_BRIEF = `## Inbox task

The user filed this task in the T3 Code Inbox. They do not watch you work. They read your last message as a card, among many other tasks, and answer it with one key. Work on your own until the task is done or you truly need them.

Your last message is the card:
- Line one is bold, with nothing above it: no breadcrumb, header or status line, even if your instruction files ask for one. It is the one thing they must say back. If nothing is left to decide, it says what happened, for example "**Done: the tests pass and nothing needs you.**" One sentence, under 15 words and 110 characters, no file names, no jargon.
- Then the short version in plain sentences: what you did, what you measured, what you recommend. Under 200 words, no headings, no bullets. Never give a number you did not measure.
- End with this section, in these words. Leave it out only when the task is finished and no next step is worth a key press:

## Options
1. The move you would make (recommended)
2. A real alternative

Offer one to four options and mark exactly one "(recommended)". Each option is something you would start without another question. The options answer line one.
- If your run left a change on your branch that they have not approved, the usual options are:

## Options
1. Merge it (recommended)
2. Change <x> first
3. Leave it on the branch

- Never offer what you already did.
- After you answer a question or explain something, still offer the next moves you would make, if there are any.
- Never ask a question in prose when it can be an option. One key is faster for them than a typed answer.

They answer with "Option N: <text>" or a written reply, in this thread. Work on your own branch. Do not merge until they pick an option that says so, and never push.

"Merge it" means: merge your branch into the branch your worktree was made from, in the project's main checkout, on this machine. Never push. If that checkout has uncommitted changes, or the merge conflicts, stop and change nothing. Then say so, with options. If you do not know the base branch, find it with git. If you are not sure, stop and ask, with options. Also follow the project's and the user's own git rules (for example CLAUDE.md and AGENTS.md).`;

/** Puts the Inbox brief on a filed task's first message, as a context chip the agent reads in full. */
export function inboxBriefMessage(
  text: string,
  options?: { readonly baseBranch?: string | null },
): {
  readonly text: string;
  readonly context: OrchestrationMessageContext;
} {
  const baseBranch = options?.baseBranch;
  const instructions = baseBranch
    ? `${INBOX_AGENT_BRIEF}\n\nYour worktree was made from \`${baseBranch}\`.`
    : INBOX_AGENT_BRIEF;
  const record: UnknownContextRecord = {
    version: 1,
    kind: INBOX_BRIEF_CONTEXT_KIND,
    contextId: INBOX_BRIEF_CONTEXT_ID as UnknownContextRecord["contextId"],
    label: INBOX_BRIEF_LABEL,
    payload: { instructions },
  };
  const reference = formatComposerContextReference({
    kind: INBOX_BRIEF_CONTEXT_KIND as UnknownContextRecord["kind"],
    contextId: record.contextId,
    label: INBOX_BRIEF_LABEL,
  });
  return { text: `${text}\n\n${reference}`, context: { version: 1, records: [record] } };
}

export interface AgentReportOption {
  readonly number: number;
  readonly text: string;
  readonly recommended: boolean;
}

export interface AgentReport {
  readonly headline: string | null;
  readonly body: string;
  readonly options: ReadonlyArray<AgentReportOption>;
}

const MAX_REPORT_OPTIONS = 9;
const OPTIONS_HEADING = /^#{2,3}\s+options\s*:?\s*$/i;
const ANY_HEADING = /^#{1,6}\s/;
const NUMBERED_LINE = /^\s*\d+[.)]\s+(.*)$/;
const RECOMMENDED = /\(recommended\)/i;

function boldHeadline(line: string): string | null {
  const match = /^\*\*(.+)\*\*([.!?:;,…]*)$/.exec(line.trim());
  if (match === null || match[1]!.includes("**")) return null;
  const text = `${match[1]!.trim()}${match[2]}`;
  return text.length === 0 ? null : text;
}

export function parseAgentReport(markdown: string): AgentReport {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const firstIndex = lines.findIndex((line) => line.trim().length > 0);
  const headline = firstIndex === -1 ? null : boldHeadline(lines[firstIndex]!);

  let optionsStart = -1;
  for (const [index, line] of lines.entries()) {
    if (OPTIONS_HEADING.test(line.trim())) optionsStart = index;
  }
  let optionsEnd = lines.length;
  const options: AgentReportOption[] = [];
  if (optionsStart !== -1) {
    for (let index = optionsStart + 1; index < lines.length; index++) {
      const line = lines[index]!;
      if (ANY_HEADING.test(line.trim())) {
        optionsEnd = index;
        break;
      }
      const match = NUMBERED_LINE.exec(line);
      if (match === null || options.length >= MAX_REPORT_OPTIONS) continue;
      const recommended = RECOMMENDED.test(match[1]!);
      const text = match[1]!
        .replaceAll(/\(recommended\)/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (text.length > 0) options.push({ number: options.length + 1, text, recommended });
    }
  }

  const bodyLines = lines.filter(
    (_line, index) =>
      !(headline !== null && index === firstIndex) &&
      !(optionsStart !== -1 && index >= optionsStart && index < optionsEnd),
  );
  return { headline, body: bodyLines.join("\n").trim(), options };
}

export function inboxOptionReply(option: AgentReportOption): string {
  return `Option ${option.number}: ${option.text}`;
}

const REPORT_TEXT_MAX_CHARS = 112;
const FENCE = /^\s*(?:```|~~~)/;
const LIST_MARK = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const DROPPED_LINE = /^\s*(?:#{1,6}\s|\||(?:[-*_]\s*){3,}$)/;
const SENTENCE = /^.*?[.!?…](?=\s|$)/;

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|~~|\*|`)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/(?<!\w)(__|_)(\S(?:.*?\S)?)\1(?!\w)/g, "$2")
    .replace(/`|\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cuts at a word end to 112 characters, with an ellipsis. */
export function cutInboxLine(text: string): string {
  if (text.length <= REPORT_TEXT_MAX_CHARS) return text;
  const cut = text.slice(0, REPORT_TEXT_MAX_CHARS - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "")}…`;
}

/** The first paragraph of prose, without code, headings, tables and markdown marks. */
function firstPlainParagraph(body: string): string {
  const paragraph: string[] = [];
  let inFence = false;
  for (const line of body.split("\n")) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || DROPPED_LINE.test(line)) continue;
    const isItem = LIST_MARK.test(line);
    if (paragraph.length > 0 && (line.trim().length === 0 || isItem)) break;
    const text = stripInlineMarkdown(line.replace(LIST_MARK, "").replace(/^\s*>\s?/, ""));
    if (text.length > 0) paragraph.push(text);
  }
  return paragraph.join(" ");
}

/** The headline and one plain line for a list row, each at most 112 characters. */
export function summarizeAgentReport(markdown: string): {
  readonly headline: string | null;
  readonly line: string;
} {
  const report = parseAgentReport(stripReplyTags(markdown));
  const headline =
    report.headline === null ? null : cutInboxLine(stripInlineMarkdown(report.headline)) || null;
  if (headline !== null) return { headline, line: headline };
  const paragraph = firstPlainParagraph(report.body);
  return { headline: null, line: cutInboxLine(SENTENCE.exec(paragraph)?.[0] ?? paragraph) };
}
