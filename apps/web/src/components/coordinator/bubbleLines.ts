const NO_SENTENCE = /^(?:#{1,6}\s|\||(?:[-*_]\s*){3,}$|!\[[^\]]*\]\([^)]*\)$|<[^>]+>$)/;
const LIST_MARKS = /^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)+/;
const MOST = 3;

/** The few lines of a report that stand under its question. Each one stays inline markdown. */
export function bubbleLines(body: string): string[] {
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
  const last = lines.at(-1);
  // The question itself often stands at the end of the report.
  return lines.length > MOST && last !== undefined && /\?\W*$/.test(last)
    ? [...lines.slice(0, MOST - 1), last]
    : lines.slice(0, MOST);
}
