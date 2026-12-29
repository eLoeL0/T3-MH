import { markdownFlowLineLookup } from "@t3tools/shared/markdownChunks";
import { hasReplyDetail, replyView } from "@t3tools/shared/replyTags";

const KEEP_VISIBLE =
  /[\d?⚠🔴🟠🟡\p{Sc}]|\b(?:not|never|no|cannot|must|need|please|you|risk\w*|warn\w*|fail\w*|error\w*|block\w*|skip\w*|untested|unverified|unknown|pending|cost\w*|require\w*|remaining|but|however|danger\w*|unsafe|lost|loss|delet\w*)\b|n['’]t\b/iu;

/** Some Codex models return ordinary Markdown even with the smart reply instructions. */
export function markCodexReplyDetail(text: string): string {
  if (/^\s*[[{"]|<\/?(?:more|swap)\b/i.test(text) || text.trim().split(/\s+/, 91).length <= 90)
    return text;
  const kind = markdownFlowLineLookup(text);
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (/^#{2,3}\s+Options\s*:?\s*$/i.test(line)) break;
    if (!line.includes(".") || /[|`<>[\]~]/.test(line) || kind(index + 1) !== "paragraph") continue;
    // Keep the main assertion of each line and never cut through Markdown formatting.
    const parts = line.split(/(?<=\p{Ll}[.!])(?= +\p{Lu})/u);
    if (parts.some((part) => /[*_]/.test(part.replace(/\*\*[^*]+\*\*/g, "").replace(/^\* /, ""))))
      continue;
    const first = parts[0]!;
    const proof = first.search(/ (?:by \p{L}+ing|using) /u);
    if (
      proof > 0 &&
      first.endsWith(".") &&
      /\b(?:reproduced|verified|confirmed|tested|checked|measured)\b/i.test(
        first.slice(0, proof),
      ) &&
      !KEEP_VISIBLE.test(first.slice(proof)) &&
      !/[*_]/.test(first.slice(proof))
    ) {
      parts[0] = first.slice(0, proof) + `<more>${first.slice(proof, -1)}</more>.`;
    }
    lines[index] = parts
      .map((part, i) => (i === 0 || KEEP_VISIBLE.test(part) ? part : `<more>${part}</more>`))
      .join("");
  }
  const marked = lines.join("\n");
  return marked !== text && hasReplyDetail(marked) && replyView(marked, "long") === text
    ? marked
    : text;
}
