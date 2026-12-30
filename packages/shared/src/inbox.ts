import { cutReplyDetail, RELIABILITY_LEVELS, stripReplyTags } from "./replyTags.ts";
import type {
  OrchestrationMessageContext,
  UnknownContextRecord,
} from "@t3tools/contracts/composerContext";
import type { OrchestrationV2InboxPriority } from "@t3tools/contracts/orchestrationV2";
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

// oxlint-disable-next-line t3code/no-em-dash-copy -- agents write this mark and parseAgentReport reads it
export const INBOX_AGENT_BRIEF = `## Inbox task

The user filed this task in the T3 Code Inbox. They do not watch you work. They read your last message as a card, among many other tasks, and answer it with one key. Work on your own until the task is done or you truly need them.

Ask less. If one choice is clearly right, or a wrong choice is cheap to undo, make it and list it under "Decided myself". Stop for them only when the next step deletes data, pushes, publishes or spends money, when it is a product or taste call, when two real paths cost very different amounts, or when you are blocked.

Your last message is the card:
- Line one is bold, with nothing above it: no breadcrumb, header or status line, even if your instruction files ask for one. It starts with one status word: "Done:", "Decide:", "Blocked:" or "FYI:". The status word takes no color tag. One sentence, under 15 words and 110 characters, no file names, no jargon. If they must decide, it is the full question and makes sense alone, for example "**Decide: draft the plan for the API retry fix now?**" If nothing is left to decide, it says what happened, for example "**Done: the tests pass and nothing needs you.**"
- End line one with a pill, on the same line, after the bold text: "**Decide: draft the plan for the API retry fix now?** <sure concept>idea only</sure>". Levels, weakest first: \`concept\` (an idea, nothing built), \`unsure\` (partial or conflicting evidence), \`untested\` (built, not run), \`proven\` (a test or measurement passed, name it), \`certain\` (checked end to end in the real app, say how). Evidence sets the level, not your feeling: if you cannot name the test or check, use a lower level. In the bullets, add at most one more pill, only on the claim the decision rests on, and only when its level differs from line one.
- Then 2 to 4 bullets, one fact each, each with a bold lead word, in plain words. Bad news first. Name every thing in full, never "step 2" or "the fix". No labels such as "Did:", "Found:" or "Risk:", no other headings, no tables, no file paths. You may use reply color tags on the key words. Never give a number you did not measure.
- Use an arrow line where it replaces a sentence: "App retries at once → server floods → ✗ 502".
- Deeper detail, if any, goes below a "---" line, where the card folds it. The whole message stays under 200 words.
- If you made choices on your own, list them, one bullet each, in this section:

## Decided myself
- ~~new library~~ → existing helper (smaller change)

- End with this section, in these words. Leave it out only when the task is finished and no next step is worth a key press:

## Options
1. Add the wait to all three sync jobs — one small change, I test all three (recommended)
2. Fix only the login job now — faster, the other two keep failing

Offer one to four options and mark exactly one "(recommended)". Each option is a full action, never "Do it" or "Option A", then " — " and its cost or effect. Each option is something you would start without another question. The options answer line one.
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

export type AgentReportStatus = "done" | "decide" | "blocked" | "fyi";

export interface AgentReportOption {
  readonly number: number;
  readonly text: string;
  readonly cost: string | null;
  readonly recommended: boolean;
}

export interface AgentReport {
  readonly status: AgentReportStatus | null;
  readonly headline: string | null;
  /** The raw `<sure …>…</sure>` pill that ends line one. */
  readonly headlineReliability: string | null;
  readonly fields: ReadonlyArray<{
    readonly label: "Did" | "Found" | "Risk";
    readonly text: string;
  }>;
  readonly body: string;
  readonly details: string | null;
  /** The bullets under `## Decided myself`: choices the agent made without asking. */
  readonly decided: ReadonlyArray<string>;
  readonly options: ReadonlyArray<AgentReportOption>;
  /** The words between the options heading and the first option, when they end with a question. */
  readonly ask: {
    readonly lines: ReadonlyArray<string>;
    readonly question: string;
  } | null;
}

const MAX_REPORT_OPTIONS = 9;
const OPTIONS_HEADING = /^#{2,3}\s+options\s*:?\s*$/i;
const DECIDED_HEADING = /^#{2,3}\s+decided myself\s*:?\s*$/i;
const BULLET_LINE = /^\s*[-*+]\s+(.*)$/;
// The last pill on the line, after the bold text or just inside its closing `**`. Its evidence
// may hold tags or "<", but never another pill.
const TRAILING_PILL = new RegExp(
  `\\s*(<sure\\s+(?:${RELIABILITY_LEVELS.join("|")})\\s*>(?:(?!<sure\\s)[\\s\\S])*?(?:<\\/sure>|<\\/>))[.!?]*(\\*\\*[.!?:;,…]*)?\\s*$`,
  "i",
);
const ANY_HEADING = /^#{1,6}\s/;
const NUMBERED_LINE = /^\s*\d+[.)]\s+(.*)$/;
const PANEL_TAG = /^<\/?panel\b[^>]*>$/i;
const QUESTION_END = /\?[)\]"'”’»]*$/;
const RECOMMENDED = /\(recommended\)/i;
const FENCE = /^\s*(?:```|~~~)/;
// oxlint-disable-next-line t3code/no-em-dash-copy -- the syntax the brief teaches, never shown as copy
const OPTION_COST_MARK = " — ";
const FIELD_LABELS = ["Did", "Found", "Risk"] as const;
const STATUS_WORDS: ReadonlyArray<readonly [string, AgentReportStatus]> = [
  ["Done:", "done"],
  ["Decide:", "decide"],
  ["Blocked:", "blocked"],
  ["FYI:", "fyi"],
];

function boldHeadline(line: string): string | null {
  const match = /^\*\*(.+)\*\*([.!?:;,…]*)$/.exec(line.trim());
  if (match === null || match[1]!.includes("**")) return null;
  const text = `${match[1]!.trim()}${match[2]}`;
  return text.length === 0 ? null : text;
}

/** Line one as plain bold text, with the pill that ends it cut off. */
function readHeadlineLine(line: string): {
  readonly headline: string | null;
  readonly pill: string | null;
} {
  const pill = TRAILING_PILL.exec(line);
  const rest = pill === null ? line : `${line.slice(0, pill.index)}${pill[2] ?? ""}`;
  const headline = boldHeadline(stripReplyTags(rest));
  return { headline, pill: headline === null ? null : (pill?.[1] ?? null) };
}

/** Reads the status word from a parsed headline or from the headline stored on a thread shell. */
export function splitReportStatus(headline: string): {
  readonly status: AgentReportStatus | null;
  readonly text: string;
} {
  for (const [word, status] of STATUS_WORDS) {
    if (!headline.startsWith(word)) continue;
    const text = headline.slice(word.length).trim();
    // The chip now carries the word, so the rest reads as its own sentence.
    if (text.length > 0) return { status, text: text.replace(/^\p{Ll}/u, (c) => c.toUpperCase()) };
  }
  return { status: null, text: headline };
}

function colonOutsideCode(text: string): number {
  let inCode = false;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "`") inCode = !inCode;
    else if (!inCode && text.startsWith(": ", index)) return index;
  }
  return -1;
}

/** The cost follows the first cost mark, or else the first `: ` outside a code span. */
function splitOptionCost(text: string): { readonly text: string; readonly cost: string | null } {
  const dash = text.indexOf(OPTION_COST_MARK);
  const [mark, width] = dash === -1 ? [colonOutsideCode(text), 2] : [dash, OPTION_COST_MARK.length];
  const label = mark === -1 ? text : text.slice(0, mark).trim();
  const cost = mark === -1 ? "" : text.slice(mark + width).trim();
  return label.length === 0 ? { text, cost: null } : { text: label, cost: cost || null };
}

/** The list under `## Decided myself` ends before the first line that is neither blank nor a bullet. */
function decidedSection(lines: ReadonlyArray<string>): {
  readonly start: number;
  readonly end: number;
  readonly items: ReadonlyArray<string>;
} | null {
  const start = lines.findLastIndex((line) => DECIDED_HEADING.test(line.trim()));
  if (start === -1) return null;
  const items: string[] = [];
  let end = start + 1;
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index]!;
    const item = BULLET_LINE.exec(line)?.[1]?.trim();
    if (item === undefined) {
      if (line.trim().length > 0) break;
      continue;
    }
    if (item.length > 0) items.push(item);
    end = index + 1;
  }
  return { start, end, items };
}

function readAsk(words: ReadonlyArray<string>): AgentReport["ask"] {
  const question = stripInlineMarkdown(stripReplyTags(words.at(-1) ?? ""));
  return QUESTION_END.test(question) ? { lines: words.slice(0, -1), question } : null;
}

function reportField(line: string): AgentReport["fields"][number] | null {
  const trimmed = line.trim();
  const label = FIELD_LABELS.find((candidate) => trimmed.startsWith(`${candidate}:`));
  if (label === undefined) return null;
  const text = trimmed.slice(label.length + 1).trim();
  return text.length === 0 ? null : { label, text };
}

function firstRuleOutsideFence(lines: ReadonlyArray<string>): number {
  let inFence = false;
  return lines.findIndex((line) => {
    if (FENCE.test(line)) inFence = !inFence;
    return !inFence && line.trim() === "---";
  });
}

/** Reads the short view, so the card never shows what the reply folds away. */
export function parseAgentReport(markdown: string): AgentReport {
  const lines = cutReplyDetail(markdown, "short").replace(/\r\n?/g, "\n").split("\n");
  const firstIndex = lines.findIndex((line) => line.trim().length > 0);
  const first = firstIndex === -1 ? null : readHeadlineLine(lines[firstIndex]!);
  const split = first?.headline == null ? null : splitReportStatus(first.headline);
  const status = split?.status ?? null;
  const headline = split === null ? null : stripInlineMarkdown(split.text) || null;
  const headlineReliability = headline === null ? null : (first?.pill ?? null);
  const decided = decidedSection(lines);

  let optionsStart = -1;
  for (const [index, line] of lines.entries()) {
    if (OPTIONS_HEADING.test(line.trim())) optionsStart = index;
  }
  let optionsEnd = lines.length;
  const options: AgentReportOption[] = [];
  const beforeOptions: string[] = [];
  if (optionsStart !== -1) {
    for (let index = optionsStart + 1; index < lines.length; index++) {
      const line = lines[index]!;
      if (ANY_HEADING.test(line.trim())) {
        optionsEnd = index;
        break;
      }
      const match = NUMBERED_LINE.exec(line);
      if (match === null) {
        const words = line.trim();
        if (options.length === 0 && words.length > 0 && !PANEL_TAG.test(words)) {
          beforeOptions.push(words);
        }
        continue;
      }
      if (options.length >= MAX_REPORT_OPTIONS) continue;
      const recommended = RECOMMENDED.test(match[1]!);
      const text = match[1]!
        .replaceAll(/\s*\(recommended\)(?=\s*[,.;:!?])/gi, "")
        .replaceAll(/\(recommended\)/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (text.length === 0) continue;
      const parts = status === null ? { text, cost: null } : splitOptionCost(text);
      options.push({ number: options.length + 1, ...parts, recommended });
    }
  }

  const bodyLines = lines.filter(
    (_line, index) =>
      !(headline !== null && index === firstIndex) &&
      !(optionsStart !== -1 && index >= optionsStart && index < optionsEnd) &&
      !(decided !== null && index >= decided.start && index < decided.end),
  );
  const shared = {
    status,
    headline,
    headlineReliability,
    decided: decided?.items ?? [],
    options,
    ask: options.length > 0 ? readAsk(beforeOptions) : null,
  };
  // Only a status word marks the new format, so an old reply with a rule or a label keeps its body.
  if (status === null) {
    return { ...shared, fields: [], body: bodyLines.join("\n").trim(), details: null };
  }

  const rule = firstRuleOutsideFence(bodyLines);
  const mainLines = rule === -1 ? bodyLines : bodyLines.slice(0, rule);
  const details =
    rule === -1
      ? ""
      : bodyLines
          .slice(rule + 1)
          .join("\n")
          .trim();
  const fields: Array<AgentReport["fields"][number]> = [];
  let bodyStart = 0;
  for (; bodyStart < mainLines.length; bodyStart++) {
    const line = mainLines[bodyStart]!;
    if (line.trim().length === 0) continue;
    const field = reportField(line);
    if (field === null) break;
    fields.push(field);
  }
  return {
    ...shared,
    fields,
    body: mainLines.slice(bodyStart).join("\n").trim(),
    details: details.length === 0 ? null : details,
  };
}

export function inboxOptionReply(option: Pick<AgentReportOption, "number" | "text">): string {
  return `Option ${option.number}: ${option.text}`;
}

const REPORT_TEXT_MAX_CHARS = 112;
const LIST_MARK = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const DROPPED_LINE = /^\s*(?:#{1,6}\s|\||(?:[-*_]\s*){3,}$)/;
const SENTENCE = /^.*?[.!?…](?=\s|$)/;

export function stripInlineMarkdown(text: string): string {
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

/** The short view of the end of a reply. A `</more>` without its start ends a hidden part. */
function shortTail(markdown: string): string {
  const close = markdown.search(/<\/more>/i);
  const open = markdown.search(/<more>/i);
  const isCut = close !== -1 && (open === -1 || close < open);
  return cutReplyDetail(isCut ? markdown.slice(close + "</more>".length) : markdown, "short");
}

/** The last line of prose, outside code fences, with its markdown removed. */
function lastProseLine(markdown: string): string | undefined {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let inFence = false;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || DROPPED_LINE.test(line)) continue;
    const pill = TRAILING_PILL.exec(line);
    const unpilled = pill === null ? line : `${line.slice(0, pill.index)}${pill[2] ?? ""}`;
    const text = stripInlineMarkdown(
      stripReplyTags(unpilled)
        .replace(LIST_MARK, "")
        .replace(/^\s*>\s?/, ""),
    );
    if (text.length > 0) return text;
  }
  return undefined;
}

/**
 * Whether a reply ends by asking the user: an options list, or a last line of prose that ends
 * with a question mark. Pass the end of a long reply; the start can be cut anywhere.
 */
export function agentReportAsksUser(markdown: string): boolean {
  const shown = shortTail(markdown);
  if (parseAgentReport(stripReplyTags(shown)).options.length > 0) return true;
  const last = lastProseLine(shown);
  return last !== undefined && QUESTION_END.test(last);
}

const WAIT_LINE_START = /^(?:⏳|🐚)/u;

/** Whether a reply ends on a wait line (an hourglass or shell sign), so its agent is still busy. */
export function agentReportWaitsOnWork(markdown: string): boolean {
  return WAIT_LINE_START.test(lastProseLine(shortTail(markdown)) ?? "");
}

/**
 * The headline and one plain line for a list row, each at most 112 characters. The stored headline
 * keeps its status word, because the list reads it with `splitReportStatus`. Pass the start of a
 * long reply; the end can be cut anywhere, also inside a `<more>`.
 */
export function summarizeAgentReport(markdown: string): {
  readonly headline: string | null;
  readonly line: string;
} {
  const shown = cutReplyDetail(markdown, "short", { streaming: true });
  const plain = stripReplyTags(shown);
  const rawHeadline = readHeadlineLine(shown.trimStart().split(/\r\n?|\n/, 1)[0] ?? "").headline;
  const headline =
    rawHeadline === null ? null : cutInboxLine(stripInlineMarkdown(rawHeadline)) || null;
  if (headline !== null) return { headline, line: headline };
  const paragraph = firstPlainParagraph(parseAgentReport(plain).body);
  return { headline: null, line: cutInboxLine(SENTENCE.exec(paragraph)?.[0] ?? paragraph) };
}
