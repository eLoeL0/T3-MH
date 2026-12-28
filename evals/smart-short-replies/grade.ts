import { hasReplyDetail, replyView, stripReplyTags } from "@t3tools/shared/replyTags";
import type { Case } from "./cases.ts";

/** The section asks for 90; the rest is tolerance for how words are counted. */
export const MAX_SHORT_WORDS = 110;

const CODE = /(`{3,}|~{3,})[\s\S]*?(?:\1|$)|(`+)[^\n]*?\2/g;
const TAG =
  /<(\/?)(more|swap|ok|warn|err|info|accent|muted|c[1-5]|badge|hl|grad|kbd|t|panel|sure)?((?:\s(?:"[^"]*"|[^">])*)?)>/g;

/** The parser forgives broken marks, so read them strictly here. */
function markProblems(reply: string): string[] {
  const problems: string[] = [];
  const text = reply.replace(CODE, "`code`");
  const open: Array<{ readonly name: string; readonly end: number }> = [];
  for (const match of text.matchAll(TAG)) {
    const [tag, slash, name, attributes = ""] = match;
    if (slash === "") {
      if (name === undefined) continue;
      if (name === "more" && open.some((entry) => entry.name === "more")) {
        problems.push("<more> inside <more>");
      }
      if (name === "swap") {
        // An empty `to` is fine: those words show only in the short version.
        const to = /^\s+to="([^"]*)"\s*$/.exec(attributes)?.[1];
        if (to === undefined) problems.push(`<swap> without a usable to: ${tag}`);
        else if (/[*`\n<]/.test(to)) problems.push(`<swap to> is not plain words: ${to}`);
      }
      open.push({ name, end: match.index + tag.length });
      continue;
    }
    const top = open.pop();
    if (top === undefined || (name !== undefined && name !== top.name)) {
      problems.push(`${tag} closes nothing that is open`);
    } else if (top.name === "swap" && /[*`\n<]/.test(text.slice(top.end, match.index))) {
      problems.push(`<swap> is not plain words: ${text.slice(top.end, match.index)}`);
    }
  }
  for (const { name } of open) problems.push(`<${name}> is never closed`);
  return problems;
}

export const shortText = (reply: string) => stripReplyTags(replyView(reply, "short")).trim();

export const countWords = (text: string) =>
  text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

export function grade(reply: string, entry: Case): ReadonlyArray<string> {
  if (reply.trim() === "") return ["empty reply"];
  if (entry.control && hasReplyDetail(reply)) return ["marks in a reply that is already short"];
  const short = shortText(reply);
  const words = countWords(short);
  return [
    ...markProblems(reply),
    ...(words > MAX_SHORT_WORDS ? [`short view has ${words} words`] : []),
    ...entry.mustStayShort
      .filter((pattern) => !pattern.test(short))
      .map((pattern) => `short view lacks ${pattern}`),
  ];
}
