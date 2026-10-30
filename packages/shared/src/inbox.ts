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
export const INBOX_PROJECT_STEP = 100;

export function inboxPriorityWeight(
  priority: OrchestrationV2InboxPriority | null | undefined,
): number {
  return priority ? PRIORITY_WEIGHT[priority] : PRIORITY_WEIGHT.medium;
}

export function inboxProjectWeight(projectId: string, order: ReadonlyArray<string>): number {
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
- Line one is bold, with nothing above it. It is the one thing they must say back. If nothing is left to decide, it says what happened, for example "**Done: the tests pass and nothing needs you.**" One sentence, under 15 words, no file names, no jargon.
- Then the short version in plain sentences: what you did, what you measured, what you recommend. Under 200 words, no headings. Never give a number you did not measure.
- If anything is left for them to decide, end with this section, in these words:

## Options
1. The move you would make (recommended)
2. A real alternative

Offer one to four options and mark exactly one "(recommended)". Each option is something you would start without another question. The options answer line one.
- If your run left a change they have not approved (edited files, a branch), offer what still needs their decision, for example "Ship it", "Change this part first" or "Throw it away". Never offer what you already did.
- Reading, explaining and answering change nothing, so an answered question ends with no options.

They answer with "Option N: <text>" or a written reply, in this thread. Work on your own branch. Do not merge or push until they pick an option that says so. When they pick "Ship it", land the change the way this project's own instructions say, then say what you did.`;

/** Puts the Inbox brief on a filed task's first message, as a context chip the agent reads in full. */
export function inboxBriefMessage(text: string): {
  readonly text: string;
  readonly context: OrchestrationMessageContext;
} {
  const record: UnknownContextRecord = {
    version: 1,
    kind: INBOX_BRIEF_CONTEXT_KIND,
    contextId: INBOX_BRIEF_CONTEXT_ID as UnknownContextRecord["contextId"],
    label: INBOX_BRIEF_LABEL,
    payload: { instructions: INBOX_AGENT_BRIEF },
  };
  const reference = formatComposerContextReference({
    kind: INBOX_BRIEF_CONTEXT_KIND as UnknownContextRecord["kind"],
    contextId: record.contextId,
    label: INBOX_BRIEF_LABEL,
  });
  return { text: `${text}\n\n${reference}`, context: { version: 1, records: [record] } };
}
