import type { AgentChange, AgentChangeTarget } from "@t3tools/contracts/agentChanges";

import { parseAgentReport } from "./inbox.ts";

// The push lock opens only on the user's own word, so this reads one message the careful way:
// what is not clearly an order is none, and the user then gets a button to press.

type Named = Pick<AgentChange, "title" | "branch">;

const NOT_THE_USERS_WORDS =
  /```[\s\S]*?(?:```|$)|<pasted_content\b[\s\S]*?(?:<\/pasted_content\b[^>]*>|$)|^\s*>.*$/gim;
/** Names and quotes say what, never whether. */
const NAMES = /`[^`\n]*`|"[^"\n]*"|“[^”\n]*”/g;
const COMMAND = /(?:^|\s)[/$]git:(land-full|land|push-full|push|ship|surgical-push)(?![\w-])/gi;
const PRODUCTION_COMMANDS = new Set(["push-full", "ship", "surgical-push"]);

const NEGATION =
  /\b(?:not|never|no|none|without|wait|hold|stop|before|(?:do|did|does|is|was|must|should|ca|wo)n['’]?t|cannot)\b/i;
const VERB =
  "push|land|ship|deploy|release|publish|merge|put|send|roll\\s+back|take\\s+back|revert";
const VERB_ANYWHERE = /\b(?:push|land|ship|deploy|release|publish|merge|go\s+live)\b/i;
const POLITE = /^(?:please\s+)?(?:can|could|would|will)\s+you\s+(?:please\s+)?/i;
const LEAD_IN =
  /^(?:(?:ok(?:ay)?|yes|yep|yeah|sure|great|good|nice|perfect|cool|fine|lgtm|approved|and|then|now|so|also|please|just|again|finally|you\s+(?:can|may|could|should)|go\s+ahead(?:\s+and)?|go\s+and|let['’]?s|i\s+want\s+you\s+to)\b\s*)+/i;
const ORDER = new RegExp(
  `(?:^|\\b(?:and|then|also|please|now)\\s+)(${VERB})\\b\\s*(?=$|(?:it|this|that|these|those|them|both|all|everything|now|again|up|out|only|please|and|then|to|from|on|onto|into|in|dev|develop|prod|production|main|live|pr|#\\d+|pull\\s+request|my|our|the\\s+(?:lane|branch|change|fix|fixes|changes|rest|lot|work|pr|pull\\s+request|commits?|update|new\\s+version))\\b|#\\d)`,
  "gi",
);
const GO_LIVE = /^(?:go|make\s+(?:it|this))\s+live\b/i;
const PRODUCTION = /\b(?:production|prod|main|master|live|customers?|users)\b/i;
const DEV = /\b(?:dev|develop|staging)\b/i;
const PULL_REQUEST = /\b(?:pr|pull\s+request)\b|#\d/i;
const TO_PRODUCTION = /^(?:ship|release|publish)$/i;

const PICKED =
  /^\s*(?:option\s+)?(\d(?:\s*(?:,|\+|&|and)\s*\d)*)(?=\s*(?:$|[,+&.):]|\b(?:but|and|then)\b))/i;
const PLAIN_YES =
  /^\s*(?:yes|yep|yeah|ok(?:ay)?|sure|do\s+it|go|go\s+ahead)(?:\s+please)?[\s.!]*$/i;

/** A message that opens like this takes back what the one before it ordered. */
const HALT = /^\s*(?:wait|stop|hold|cancel|no|not|don['’]?t)\b/i;

const LONG = 800;

interface Orders {
  readonly ordered: Set<AgentChangeTarget>;
  readonly forbidden: Set<AgentChangeTarget>;
}

const both: ReadonlyArray<AgentChangeTarget> = ["dev", "production"];
const add = (set: Set<AgentChangeTarget>, targets: ReadonlyArray<AgentChangeTarget>) => {
  for (const target of targets) set.add(target);
};

/** Production includes dev, because a project goes live through it. */
function targetsOf(verb: string, clause: string): ReadonlyArray<AgentChangeTarget> {
  if (PRODUCTION.test(clause)) return both;
  if (DEV.test(clause)) return ["dev"];
  if (/^merge$/i.test(verb)) return PULL_REQUEST.test(clause) ? both : [];
  if (/^(?:put|send|roll|take|revert)/i.test(verb)) return [];
  return TO_PRODUCTION.test(verb) ? both : ["dev"];
}

function readClause(clause: string, asked: boolean, { ordered, forbidden }: Orders) {
  const negated = NEGATION.test(clause);
  if (negated) {
    const production = PRODUCTION.test(clause);
    const dev = DEV.test(clause);
    if (production || dev) {
      if (production) forbidden.add("production");
      if (dev) forbidden.add("dev");
    } else if (VERB_ANYWHERE.test(clause)) add(forbidden, both);
    return;
  }
  const polite = clause.replace(POLITE, "");
  if (asked && polite === clause) return;
  for (const [, command] of clause.matchAll(COMMAND)) {
    add(ordered, PRODUCTION_COMMANDS.has(command!.toLowerCase()) ? both : ["dev"]);
  }
  const words = polite.replace(LEAD_IN, "");
  if (GO_LIVE.test(words)) add(ordered, both);
  for (const [, verb] of words.matchAll(ORDER)) add(ordered, targetsOf(verb!, words));
}

function readWords(text: string, orders: Orders) {
  const own = text.replace(NOT_THE_USERS_WORDS, "\n").replace(NAMES, "it");
  const paragraphs = own.split(/\n\s*\n/).filter((paragraph) => paragraph.trim() !== "");
  // A long message describes things. What it orders stands at its start or its end.
  const read =
    own.length > LONG && paragraphs.length > 2 ? [paragraphs[0]!, paragraphs.at(-1)!] : paragraphs;
  for (const sentence of read.join("\n").match(/[^.!?\n]+(?:\.(?=\S)[^.!?\n]*)*[.!?]*/g) ?? []) {
    const asked = sentence.trimEnd().endsWith("?");
    for (const clause of sentence.split(
      /[,;+()]|:(?=\s|$)|\bbut\b|\band\s+(?=(?:do\s+not|don['’]?t|never|not)\b)|[.!?]+$/i,
    )) {
      if (clause.trim() !== "") readClause(clause.trim(), asked, orders);
    }
  }
}

/**
 * Where the user's message lets its session push. `before` is the agent's message it answers, so
 * "1" and "yes" count as the words of that option. Null when it says nothing about pushing, so an
 * earlier order in the same turn still counts.
 */
export function orderedTargets(text: string, before = ""): ReadonlySet<AgentChangeTarget> | null {
  const orders: Orders = { ordered: new Set(), forbidden: new Set() };
  const picked = PICKED.exec(text)?.[1]?.match(/\d/g)?.map(Number) ?? [];
  if (picked.length > 0 || PLAIN_YES.test(text)) {
    for (const option of parseAgentReport(before).options) {
      if (picked.length > 0 ? picked.includes(option.number) : option.recommended) {
        readWords(option.text, orders);
      }
    }
  }
  readWords(text.replace(PICKED, ""), orders);
  if (orders.ordered.size === 0 && orders.forbidden.size === 0 && !HALT.test(text)) return null;
  return new Set([...orders.ordered].filter((target) => !orders.forbidden.has(target)));
}

const quoted = ({ title }: Pick<Named, "title">) => `"${title.replace(/["“”`]/g, "'")}"`;
const named = (change: Named) =>
  change.branch === null ? quoted(change) : `${quoted(change)} (branch \`${change.branch}\`)`;
const list = (changes: ReadonlyArray<Named>) =>
  changes.length === 1
    ? ` ${named(changes[0]!)}.`
    : `\n${changes.map((change) => `- ${named(change)}`).join("\n")}`;

/** The message behind a push button. The lock reads it like any other message of the user. */
export function pushOrderText(target: AgentChangeTarget, changes: ReadonlyArray<Named>): string {
  return target === "dev"
    ? `Push to dev:${list(changes)}\nOnly ${changes.length === 1 ? "this change" : "these changes, together in one go"}, with this project's own commands and checks. Do not touch production. Tell me in one line when it is there.`
    : `Push to production:${list(changes)}\nUse this project's own way to go live, with its checks. If it ships dev as a whole, everything on dev goes with it. Tell me in one line when it is live.`;
}

export function takeBackText(change: Named): string {
  return `Take back from production: ${named(change)}. Use this project's own way to undo a release, with its checks. Tell me in one line when it is gone.`;
}

export function notGoodText(change: Named, text: string): string {
  return `Not good yet: ${named(change)}. Change this:\n${text.trim()}`;
}
