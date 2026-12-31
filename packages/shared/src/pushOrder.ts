import type { AgentChange, AgentChangeTarget } from "@t3tools/contracts/agentChanges";

import { type AgentReportOption, parseAgentReport } from "./inbox.ts";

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
  /\b(?:not|never|no|none|wait|hold|stop|(?:do|did|does|is|was|must|should|ca|wo)n['’]?t|cannot)\b|\b(?:without|before)\b(?=.*\b(?:push|land|ship|deploy|releas|publish|merg))/i;
/** The sentence tells, asks or plans, whatever its verbs are. */
const NO_ORDER =
  /^\s*(?:and\s+|but\s+|so\s+)?(?:why|how|what|who|where|explain|describe|tomorrow|later|tonight)\b|\b(?:when|once|after|if|until|unless|as\s+soon\s+as)\s+(?:i|we|he|she|they|(?:my|our|the)\s+(?:client|customer|boss|team|colleague)s?)\b/i;
const LATER =
  /\b(?:tomorrow|later|tonight|next\s+(?:week|month|time)|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day|myself|ourselves)\b/i;
/** What to build: "a script to build and deploy". Its verbs are not for the session. */
const PURPOSE =
  /^(?:add|build|create|design|develop|document|implement|make|prepare|write)\b.*\b(?:to|can|could|should|will|would|must|may)\s+(?!(?:the|an?|this|that|these|those|its?|my|our|your|all|each|every|dev|develop|staging|prod|production|main)\b)[a-z]+(?:\s+\w+)?\s*$/i;
/** "Deploy to production fails" talks about a deploy. */
const REPORT =
  /^\w+\s+(?:to|on|onto|into|in)\s+\w+\s+(?:(?:still|always|now|just|also|never|sometimes)\s+)?(?:fail(?:s|ed|ure)?|is|was|does|did|has|had|takes|took|gives|gave|shows|works|worked|breaks|broke|crash(?:es|ed)|hangs|stopped|keeps|returns|needs|button|step|job|script|log|error|page)\b/i;
const VERB =
  "push|land|ship|deploy|release|publish|merge|put|send|roll\\s+back|take\\s+back|revert";
const VERB_ANYWHERE = /\b(?:push|land|ship|deploy|release|publish|merge|go\s+live)\b/i;
const POLITE = /^(?:please\s+)?(?:can|could|would|will)\s+you\s+(?:please\s+)?/i;
const LEAD_IN =
  /^(?:(?:ok(?:ay)?|yes|yep|yeah|sure|great|good|nice|perfect|cool|fine|lgtm|approved|and|then|now|so|also|please|just|only|again|finally|you\s+(?:can|may|could|should)|go\s+ahead(?:\s+and)?|go\s+and|let['’]?s|i\s+want\s+you\s+to)\b\s*)+/i;
const ORDER = new RegExp(
  `(?:^|\\b(?:and|then|also|please|now)\\s+)(${VERB})\\b\\s*(?=$|(?:it|this|that|these|those|them|both|all|everything|now|again|up|out|only|please|pls|already|right\\s+(?:after|away|now)|when|once|after|before|if|without|and|then|to|from|on|onto|into|in|dev|develop|prod|production|main|live|pr|#\\d+|pull\\s+request|(?:my|our|your)|the\\s+(?:lane|branch|change|fix|fixes|changes|rest|lot|work|pr|pull\\s+request|commits?|update|new\\s+version))\\b|#\\d)`,
  "gi",
);
/** What goes out can have a name of its own: "ship the new menu", "release today". */
const OFFER =
  /(?:^|\b(?:and|then|also|now)\s+)(ship|deploy|release|publish)\s+(?=(?:the|today|\d+)\b)/gi;
/** In the user's own words "publish the prices" can describe a page, so only an option offers it. */
const PLAIN_OFFER = /^(?:ship|deploy)$/i;
/** "Ship it, do not email customers" keeps the mail back, not the release. */
const MAILING = /\b(?:e-?mails?|mail|messages?|contact|notify)\b/i;
/** "Once you check it, you push": the agent's own condition, so the rest is its order. */
const AFTER_ITS_WORK = /^\s*(?:once|when|after|as\s+soon\s+as)\s+(?:you|it|everything|all)\b/i;
const GO_LIVE = /^(?:go|make\s+(?:it|this))\s+live\b/i;
const PRODUCTION = /\b(?:production|prod|main|master|live|customers?|users)\b/i;
const DEV = /\b(?:dev|develop|staging|test\s+(?:site|address|server))\b/i;
const PULL_REQUEST = /\b(?:pr|pull\s+request)\b|#\d/i;
const TO_PRODUCTION = /^(?:ship|release|publish)$/i;

const PICKED =
  /^\s*(?:option\s+)?(\d(?!\d)(?:\s*(?:,|\+|&|and)\s*\d(?!\d))*)(?!\s*(?:,|\+|&|and)\s*\d)(?=\s*(?:[.!)]?\s*$|[,+&]|\$[a-z]|(?:but|and|then|please|pls)\b))/i;
/** "2: Ship it" picks option 2 only with its own words. "2. The title is wrong" is a new request. */
const LABELLED = /^\s*(?:option\s+)?(\d)\s*[.):]\s+(.+)/i;
/** What the app sends for an option, with the card's question in front when the card had one. */
const PRESSED = /^\s*(?:([^\n]*\?)\s+)?option\s+\d\s*:\s+([^\n]+)/i;
const PLAIN_YES =
  /^\s*(?:yes|yep|yeah|ok(?:ay)?|sure|do\s+it|go|go\s+ahead)(?:\s+please)?[\s.!]*$/i;

/** A message that opens like this takes back what the one before it ordered. */
const HALT = /^\s*(?:wait|stop|pause|hold|cancel|no|not|don['’]?t)\b/i;

const CARRY_ON =
  /^(?:please\s+)?(?:(?:cont|continue|go\s+on|keep\s+going|carry\s+on|proceed|unpause)(?:\s+(?:please|pls|now|where\s+you\s+left\s+off))?|\/compact|tldr(?:\s+(?:super\s+)?simply)?|now|how\s+much\s+longer)$/i;
const DONE_YET =
  /^(?:are|is|did|has|have|was|were)\s+(?:you|we|it|they|this|that|everything|all)\b(?!.*\bif\b).{0,30}\b(?:done|finished|ready|live|online|open|out|there|installed|built|push(?:ed)?|ship(?:ped)?|land(?:ed)?|merged?|deployed|released|published)\b(?:\s+(?:yet|now|rn))?$/i;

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
function targetsOf(verb: string, clause: string, from: number): ReadonlyArray<AgentChangeTarget> {
  if (PRODUCTION.test(clause)) return both;
  // "Put it on dev and release it": the dev branch belongs to the first verb only.
  if (DEV.test(TO_PRODUCTION.test(verb) ? clause.slice(from) : clause)) return ["dev"];
  if (/^merge$/i.test(verb)) return PULL_REQUEST.test(clause) ? both : [];
  if (/^(?:put|send|roll|take|revert)/i.test(verb)) return [];
  return TO_PRODUCTION.test(verb) ? both : ["dev"];
}

function readClause(
  clause: string,
  sentence: string,
  { ordered, forbidden }: Orders,
  offered: boolean,
) {
  const negated = NEGATION.test(clause);
  if (negated) {
    if (MAILING.test(clause) && !VERB_ANYWHERE.test(clause)) return;
    const production = PRODUCTION.test(clause);
    const dev = DEV.test(clause);
    if (production || dev) {
      if (production) forbidden.add("production");
      if (dev) forbidden.add("dev");
    } else if (VERB_ANYWHERE.test(clause)) add(forbidden, both);
    return;
  }
  if (NO_ORDER.test(sentence)) return;
  const polite = clause.replace(POLITE, "");
  if (sentence.trimEnd().endsWith("?") && polite === clause) return;
  for (const [, command] of clause.matchAll(COMMAND)) {
    add(ordered, PRODUCTION_COMMANDS.has(command!.toLowerCase()) ? both : ["dev"]);
  }
  const words = polite
    .replace(LEAD_IN, "")
    .replace(AFTER_ITS_WORK.test(sentence) ? /^you\s+/i : /^$/, "");
  if (/^(?:i|we)\b/i.test(words) || LATER.test(words) || REPORT.test(words)) return;
  if (GO_LIVE.test(words)) add(ordered, both);
  for (const { 1: verb, index } of words.matchAll(ORDER)) {
    if (!PURPOSE.test(words.slice(0, index))) add(ordered, targetsOf(verb!, words, index));
  }
  for (const { 1: verb, index } of words.matchAll(OFFER)) {
    if (offered || PLAIN_OFFER.test(verb!)) add(ordered, targetsOf(verb!, words, index));
  }
}

function readWords(text: string, orders: Orders, offered = false) {
  const own = text
    .replace(NOT_THE_USERS_WORDS, "\n")
    .replace(NAMES, "it")
    .replace(/\s&\s/g, " and ");
  const paragraphs = own.split(/\n\s*\n/).filter((paragraph) => paragraph.trim() !== "");
  // A long message describes things. What it orders stands at its start or its end.
  const read =
    own.length > LONG && paragraphs.length > 2 ? [paragraphs[0]!, paragraphs.at(-1)!] : paragraphs;
  for (const sentence of read.join("\n").match(/[^.!?\n]+(?:\.(?=\S)[^.!?\n]*)*[.!?]*/g) ?? []) {
    for (const clause of sentence.split(
      /[,;+()]|\s[\u2013\u2014]\s|:(?=\s|$)|\bbut\b|\band\s+(?=(?:do\s+not|don['’]?t|never|not)\b)|[.!?]+$/i,
    )) {
      if (clause.trim() !== "") readClause(clause.trim(), sentence, orders, offered);
    }
  }
}

/** A yes that gives no order of its own answers the card's question. */
function readOption(option: string, question: string, orders: Orders) {
  const own: Orders = { ordered: new Set(), forbidden: new Set() };
  readWords(option, own, true);
  if (
    /^\s*yes\b/i.test(option) &&
    own.ordered.size === 0 &&
    !NEGATION.test(option) &&
    !LATER.test(option)
  ) {
    readWords(question.replace(/\?\s*$/, ""), own, true);
    if (DEV.test(option) && !PRODUCTION.test(option)) own.ordered.delete("production");
  }
  add(orders.ordered, [...own.ordered]);
  add(orders.forbidden, [...own.forbidden]);
}

function pickedNumbers(text: string, options: ReadonlyArray<AgentReportOption>) {
  const numbers = PICKED.exec(text)?.[1]?.match(/\d/g)?.map(Number);
  if (numbers !== undefined) return numbers;
  const [, number, words = ""] = LABELLED.exec(text) ?? [];
  const label = words.trim().toLowerCase();
  return options
    .filter((option) => option.number === Number(number))
    .filter(({ text: own }) => own.toLowerCase().startsWith(label))
    .map((option) => option.number);
}

/**
 * Where the user's message lets its session push. `before` is the agent's message it answers, so
 * "1" and "yes" count as the words of that option. Null when it says nothing about pushing, so an
 * earlier order in the same turn still counts.
 */
export function orderedTargets(text: string, before = ""): ReadonlySet<AgentChangeTarget> | null {
  const orders: Orders = { ordered: new Set(), forbidden: new Set() };
  const { options, ask } = parseAgentReport(before);
  const asked = ask?.question ?? "";
  const picked = pickedNumbers(text, options);
  const [pressed = "", question = picked.length > 0 ? asked : "", words = ""] =
    PRESSED.exec(text) ?? [];
  if (pressed !== "") readOption(words, question, orders);
  else if (picked.length > 0 || PLAIN_YES.test(text)) {
    for (const option of options) {
      if (picked.length > 0 ? picked.includes(option.number) : option.recommended) {
        readOption(option.text, asked, orders);
      }
    }
  }
  readWords(text.slice(pressed.length).replace(PICKED, ""), orders);
  if (orders.ordered.size === 0 && orders.forbidden.size === 0 && !HALT.test(text)) return null;
  return new Set([...orders.ordered].filter((target) => !orders.forbidden.has(target)));
}

/** "cont", "are you done?": asks for nothing new, so the order before it still stands. */
export function onlyCarriesOn(text: string): boolean {
  return text
    .split(/[.!?,\n]+/)
    .map((part) => part.trim())
    .every((part) => part === "" || CARRY_ON.test(part) || DONE_YET.test(part));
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
