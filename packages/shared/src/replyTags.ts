/** Palette names a reply tag may color with. Fixed colors are not part of the grammar. */
const REPLY_TAG_COLORS: ReadonlySet<string> = new Set([
  "ok",
  "warn",
  "err",
  "info",
  "accent",
  "muted",
  "c1",
  "c2",
  "c3",
  "c4",
  "c5",
]);

/** Plain styles the renderer draws; `b i s kbd` are native HTML the sanitizer already allows. */
const REPLY_TAG_STYLES: ReadonlySet<string> = new Set(["hl", "grad", "rainbow", "dim", "u"]);

/** Reliability levels for `<sure LEVEL>`, weakest first. */
export const RELIABILITY_LEVELS = ["concept", "unsure", "untested", "proven", "certain"] as const;

const RELIABILITY_LEVEL_SET: ReadonlySet<string> = new Set(RELIABILITY_LEVELS);

const REPLY_TAG_NAMES: ReadonlySet<string> = new Set([
  ...REPLY_TAG_COLORS,
  ...REPLY_TAG_STYLES,
  "badge",
  "sure",
  "t",
  "text",
  "panel",
  "b",
  "i",
  "s",
  "kbd",
]);

const SURE_TAG = new RegExp(
  `<sure\\s+(${RELIABILITY_LEVELS.join("|")})\\s*>([\\s\\S]*?)(?:<\\/sure>|<\\/>)`,
  "gi",
);
const SURE_OPEN = new RegExp(`^<sure\\s+(${RELIABILITY_LEVELS.join("|")})\\s*>$`, "i");
const TAG = /<\/>|<(\/?)([A-Za-z][A-Za-z0-9]*)(?:\s[^<>]*)?>/g;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

interface Segment {
  readonly code: boolean;
  readonly text: string;
}

function inlineSegments(text: string, segments: Segment[]): void {
  let prose = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "`") {
      prose += text[index];
      index += 1;
      continue;
    }
    let run = index;
    while (text[run] === "`") run += 1;
    const ticks = text.slice(index, run);
    let close = text.indexOf(ticks, run);
    while (close !== -1 && (text[close + ticks.length] === "`" || text[close - 1] === "`")) {
      close = text.indexOf(ticks, close + 1);
    }
    if (close === -1) {
      prose += ticks;
      index = run;
      continue;
    }
    if (prose) segments.push({ code: false, text: prose });
    prose = "";
    segments.push({ code: true, text: text.slice(index, close + ticks.length) });
    index = close + ticks.length;
  }
  if (prose) segments.push({ code: false, text: prose });
}

/** Splits Markdown into prose and code, so tags inside code spans and fences stay literal. */
function segmentsOf(markdown: string): Segment[] {
  const segments: Segment[] = [];
  const lines = markdown.split(/(?<=\n)/);
  let prose = "";
  let fence: string | null = null;
  let fenced = "";
  for (const line of lines) {
    if (fence !== null) {
      fenced += line;
      const closing = new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`);
      if (closing.test(line.replace(/\n$/, ""))) {
        segments.push({ code: true, text: fenced });
        fence = null;
        fenced = "";
      }
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    if (open?.[1]) {
      inlineSegments(prose, segments);
      prose = "";
      fence = open[1];
      fenced = line;
      continue;
    }
    prose += line;
  }
  inlineSegments(prose, segments);
  if (fenced) segments.push({ code: true, text: fenced });
  return segments;
}

/** Removes known reply tags and `</>` outside code, keeping their inner text. */
export function stripReplyTags(text: string): string {
  if (!text.includes("<")) return text;
  // A pill whose evidence holds a code span opens and closes in different prose segments.
  const open: Array<{ readonly name: string; readonly pill: boolean }> = [];
  const close = (at: number) => (at !== -1 && open.splice(at).at(0)?.pill ? "]" : "");
  const stripped = segmentsOf(text)
    .map((segment) =>
      segment.code
        ? segment.text
        : segment.text
            .replace(SURE_TAG, (_tag, level: string, evidence: string) =>
              evidence.trim()
                ? `[${level.toLowerCase()}: ${evidence.trim()}]`
                : `[${level.toLowerCase()}]`,
            )
            .replace(TAG, (tag, slash: string | undefined, name: string | undefined) => {
              if (name === undefined) return close(open.length - 1);
              const lower = name.toLowerCase();
              if (!REPLY_TAG_NAMES.has(lower)) return tag;
              if (slash) return close(open.findLastIndex((entry) => entry.name === lower));
              const level = lower === "sure" ? SURE_OPEN.exec(tag)?.[1] : undefined;
              open.push({ name: lower, pill: level !== undefined });
              return level === undefined ? "" : `[${level.toLowerCase()}: `;
            }),
    )
    .join("");
  return open.some((entry) => entry.pill) ? `${stripped}]` : stripped;
}

// A panel tag line must stand alone as an HTML block: a blank line on each side of it.
function separatePanelLines(text: string): string {
  return text
    .replace(/([^\n])\n([ \t]*<\/?panel\b[^<>\n]*>[ \t]*)$/gim, "$1\n\n$2")
    .replace(/^([ \t]*<\/?panel\b[^<>\n]*>[ \t]*)\n(?![ \t]*\n)/gim, "$1\n\n");
}

const PARTIAL_TAG = /<\/?(?:[A-Za-z][^<>]*)?$/;

/** While a reply streams, hides a tag that is still arriving at the end of the text. */
export function dropPartialReplyTag(text: string): string {
  if (!text.includes("<")) return text;
  const last = segmentsOf(text).at(-1);
  if (last === undefined || last.code) return text;
  const partial = PARTIAL_TAG.exec(last.text);
  return partial ? text.slice(0, text.length - partial[0].length) : text;
}

/**
 * Prepares Markdown for the HTML parser: `</>` becomes the close tag it means, and a
 * `<panel>` line gets blank lines around its body so Markdown inside still parses.
 */
export function normalizeReplyTags(markdown: string): string {
  if (!markdown.includes("</>") && !/<panel\b/i.test(markdown)) return markdown;
  const open: string[] = [];
  return segmentsOf(markdown)
    .map((segment) => {
      if (segment.code) return segment.text;
      const closed = segment.text.replace(
        TAG,
        (tag, slash: string | undefined, name: string | undefined) => {
          if (name === undefined) {
            const innermost = open.pop();
            return innermost === undefined ? "" : `</${innermost}>`;
          }
          if (!REPLY_TAG_NAMES.has(name.toLowerCase())) return tag;
          if (slash) {
            const at = open.findLastIndex((entry) => entry.toLowerCase() === name.toLowerCase());
            if (at !== -1) open.splice(at);
          } else {
            open.push(name);
          }
          return tag;
        },
      );
      return separatePanelLines(closed);
    })
    .join("");
}

const T_TAG_STYLES = new Set(["bold", "italic", "underline", "strike", "dim"]);

interface ReplyTagHastNode {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: ReplyTagHastNode[];
}

function paletteAttribute(properties: Record<string, unknown>): string | undefined {
  const color = properties.color;
  if (typeof color === "string" && REPLY_TAG_COLORS.has(color.toLowerCase())) {
    return color.toLowerCase();
  }
  return Object.keys(properties).find((key) => REPLY_TAG_COLORS.has(key));
}

function replyTagElement(
  name: string,
  properties: Record<string, unknown>,
): { tagName: string; properties: Record<string, unknown> } | null {
  if (REPLY_TAG_COLORS.has(name)) {
    return { tagName: "span", properties: { dataReplyTag: "color", dataReplyColor: name } };
  }
  if (REPLY_TAG_STYLES.has(name)) return { tagName: "span", properties: { dataReplyTag: name } };
  const color = paletteAttribute(properties);
  if (name === "badge") {
    return {
      tagName: "span",
      properties: { dataReplyTag: "badge", dataReplyColor: color ?? "accent" },
    };
  }
  if (name === "sure") {
    const level = Object.keys(properties).find((key) => RELIABILITY_LEVEL_SET.has(key));
    return level === undefined
      ? null
      : { tagName: "span", properties: { dataReplyTag: "sure", dataReplyLevel: level } };
  }
  if (name === "t" || name === "text") {
    const styles = Object.keys(properties).filter((key) => T_TAG_STYLES.has(key));
    return {
      tagName: "span",
      properties: {
        dataReplyTag: "t",
        ...(color === undefined ? {} : { dataReplyColor: color }),
        ...(styles.length === 0 ? {} : { dataReplyStyles: styles.join(" ") }),
      },
    };
  }
  if (name === "panel") {
    const title = properties.title;
    return {
      tagName: "div",
      properties: {
        dataReplyTag: "panel",
        ...(color === undefined ? {} : { dataReplyColor: color }),
        ...(typeof title === "string" && title.trim() ? { dataReplyTitle: title.trim() } : {}),
      },
    };
  }
  return null;
}

function textOf(node: ReplyTagHastNode): string {
  return node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");
}

const MAX_PILL_EVIDENCE = 80;
const NOT_PILL_CONTENT = new Set([
  "a",
  "p",
  "div",
  "ul",
  "ol",
  "li",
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
]);

function holdsLinkOrBlock(node: ReplyTagHastNode): boolean {
  return (node.children ?? []).some(
    (child) =>
      (child.type === "element" && NOT_PILL_CONTENT.has(child.tagName ?? "")) ||
      holdsLinkOrBlock(child),
  );
}

/** Runs after `rehype-raw`: turns known reply tags into the spans and blocks the chat CSS styles. */
export function rehypeReplyTags() {
  const visit = (node: ReplyTagHastNode) => {
    if (node.type === "element" && node.tagName !== undefined) {
      const mapped = replyTagElement(node.tagName, node.properties ?? {});
      if (mapped) {
        node.tagName = mapped.tagName;
        node.properties = mapped.properties;
        const level = mapped.properties.dataReplyLevel;
        if (typeof level === "string") {
          const evidence = textOf(node).trim();
          if (evidence.length > MAX_PILL_EVIDENCE || holdsLinkOrBlock(node)) {
            node.properties = {};
          } else {
            node.properties = { ...mapped.properties, ...(evidence ? { title: evidence } : {}) };
            node.children = [{ type: "text", value: level }];
          }
        }
      }
    }
    node.children?.forEach(visit);
  };
  return visit;
}
