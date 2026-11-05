interface FlowHastNode {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: FlowHastNode[];
}

const ARROW = " → ";
const MAX_SEGMENTS = 8;
const MAX_SEGMENT_TEXT = 72;
const TRAILING_NOTE = /(\s*)(\([^()]*\)\.?)$/;
const MAX_KEY = 24;

const MARKS: ReadonlyArray<readonly [string, string]> = [
  ["✓", "ok"],
  ["✗", "err"],
  ["⚠", "warn"],
  ["●", "warn"],
  ["○", "muted"],
];

const NOT_INLINE = new Set([
  "p",
  "div",
  "ul",
  "ol",
  "pre",
  "blockquote",
  "table",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "input",
]);

const text = (value: string): FlowHastNode => ({ type: "text", value });

const span = (tag: string, children: FlowHastNode[], mark?: string): FlowHastNode => ({
  type: "element",
  tagName: "span",
  properties: { dataReplyTag: tag, ...(mark === undefined ? {} : { dataReplyMark: mark }) },
  children,
});

function textOf(node: FlowHastNode): string {
  return node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");
}

/** Splits inline children into source lines at `br` and newlines, keeping each separator. */
function linesOf(children: FlowHastNode[]): Array<{ line: FlowHastNode[]; end: FlowHastNode[] }> {
  const lines: Array<{ line: FlowHastNode[]; end: FlowHastNode[] }> = [];
  let line: FlowHastNode[] = [];
  for (const child of children) {
    if (child.type === "element" && child.tagName === "br") {
      lines.push({ line, end: [child] });
      line = [];
      continue;
    }
    if (child.type !== "text" || !child.value?.includes("\n")) {
      line.push(child);
      continue;
    }
    const parts = child.value.split("\n");
    parts.forEach((part, index) => {
      if (part) line.push(text(part));
      if (index < parts.length - 1) {
        lines.push({ line, end: [text("\n")] });
        line = [];
      }
    });
  }
  lines.push({ line, end: [] });
  return lines;
}

function segmentsOf(line: FlowHastNode[]): FlowHastNode[][] {
  const segments: FlowHastNode[][] = [[]];
  for (const node of line) {
    if (node.type !== "text" || !node.value?.includes(ARROW)) {
      segments.at(-1)?.push(node);
      continue;
    }
    node.value.split(ARROW).forEach((part, index) => {
      if (index > 0) segments.push([]);
      if (part) segments.at(-1)?.push(text(part));
    });
  }
  return segments;
}

/** Moves whitespace at the edges of a segment out of it, so the chip holds only its content. */
function trimEdges(segment: FlowHastNode[]): {
  before: string;
  body: FlowHastNode[];
  after: string;
} {
  const body = [...segment];
  let before = "";
  let after = "";
  const first = body[0];
  if (first?.type === "text") {
    const value = first.value ?? "";
    const trimmed = value.trimStart();
    before = value.slice(0, value.length - trimmed.length);
    if (trimmed) body[0] = text(trimmed);
    else body.shift();
  }
  const last = body.at(-1);
  if (last?.type === "text") {
    const value = last.value ?? "";
    const trimmed = value.trimEnd();
    after = value.slice(trimmed.length);
    if (trimmed) body[body.length - 1] = text(trimmed);
    else body.pop();
  }
  return { before, body, after };
}

function markOf(body: FlowHastNode[]): string | undefined {
  const only = body.length === 1 ? body[0] : undefined;
  if (only?.type === "element" && only.tagName === "del") return "struck";
  const start = textOf({ children: body });
  return MARKS.find(([symbol]) => start.startsWith(symbol))?.[1];
}

function keyOf(segment: FlowHastNode[]): { key: FlowHastNode; rest: FlowHastNode[] } | null {
  const first = segment[0];
  if (first?.type === "element" && first.tagName === "strong") {
    const key = textOf(first);
    const rest = segment.slice(1);
    const restText = textOf({ children: rest });
    if (!key.endsWith(":") || key.length > MAX_KEY || !/^\s/.test(restText) || !restText.trim()) {
      return null;
    }
    return { key: first, rest };
  }
  if (first?.type !== "text") return null;
  const value = first.value ?? "";
  const colon = value.indexOf(":");
  if (colon === -1 || colon + 1 > MAX_KEY || !/\s/.test(value[colon + 1] ?? "")) return null;
  const rest = [text(value.slice(colon + 1)), ...segment.slice(1)];
  if (!textOf({ children: rest }).trim()) return null;
  return { key: text(value.slice(0, colon + 1)), rest };
}

/** Splits a closing `(reason)` off the last segment, so it reads as a note, not a chip. */
function splitNote(
  segment: FlowHastNode[],
): { body: FlowHastNode[]; gap: string; note: string } | null {
  const last = segment.at(-1);
  const value = last?.type === "text" ? (last.value ?? "") : "";
  const match = TRAILING_NOTE.exec(value);
  if (match === null) return null;
  const head = value.slice(0, match.index);
  const body = [...segment.slice(0, -1), ...(head ? [text(head)] : [])];
  if (!textOf({ children: body }).trim()) return null;
  return { body, gap: match[1]!, note: match[2]! };
}

function flowOf(line: FlowHastNode[]): FlowHastNode | null {
  const segments = segmentsOf(line);
  if (segments.length < 2 || segments.length > MAX_SEGMENTS) return null;
  const note = splitNote(segments.at(-1)!);
  if (note) segments[segments.length - 1] = note.body;
  const texts = segments.map((segment) => textOf({ children: segment }).trim());
  if (texts.some((value) => !value || value.length > MAX_SEGMENT_TEXT)) return null;
  const flow: FlowHastNode[] = [];
  segments.forEach((segment, index) => {
    let content = segment;
    if (index === 0) {
      const keyed = keyOf(segment);
      if (keyed) {
        flow.push(span("key", [keyed.key]));
        content = keyed.rest;
      }
    } else {
      flow.push(span("arrow", [text(ARROW)]));
    }
    const { before, body, after } = trimEdges(content);
    if (before) flow.push(text(before));
    flow.push(span("chip", body, markOf(body)));
    if (after) flow.push(text(after));
  });
  if (note) {
    if (note.gap) flow.push(text(note.gap));
    flow.push(span("note", [text(note.note)]));
  }
  return span("flow", flow);
}

function drawFlows(children: FlowHastNode[]): FlowHastNode[] {
  if (!children.some((child) => child.type === "text" && child.value?.includes(ARROW))) {
    return children;
  }
  return linesOf(children).flatMap(({ line, end }) => {
    const { before, body, after } = trimEdges(line);
    const flow = flowOf(body);
    if (!flow) return [...line, ...end];
    return [...(before ? [text(before)] : []), flow, ...(after ? [text(after)] : []), ...end];
  });
}

/** Runs after `rehypeReplyTags`: draws a line like `a → b → ✓ c` as a row of chips. */
export function rehypeReplyFlows() {
  const visit = (node: FlowHastNode) => {
    if (node.type === "element" && (node.tagName === "pre" || node.tagName === "code")) return;
    const children = node.children;
    if (children === undefined) return;
    const inlineOnly = !children.some(
      (child) => child.type === "element" && NOT_INLINE.has(child.tagName ?? ""),
    );
    if (node.type === "element" && (node.tagName === "p" || node.tagName === "li") && inlineOnly) {
      node.children = drawFlows(children);
      return;
    }
    children.forEach(visit);
  };
  return visit;
}
