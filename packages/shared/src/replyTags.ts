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

/** Attribute text up to its closing quote. Like any inline HTML, it cannot cross a blank line. */
const quoted = (quote: string) => `[^${quote}\\n]*(?:\\n(?![ \\t]*\\r?\\n)[^${quote}\\n]*)*`;
const SWAP_OPEN = `<swap\\s+to\\s*=\\s*(?:"(${quoted('"')})"|'(${quoted("'")})')[^<>"']*>`;
const SWAP_ATTRIBUTE = new RegExp(
  `<swap\\s+to\\s*=\\s*(?:"${quoted('"')}(?:"|$)|'${quoted("'")}(?:'|$))`,
  "iy",
);
const PARTIAL_SWAP = new RegExp(
  `<swap\\s+to\\s*=\\s*(?:"${quoted('"')}"?|'${quoted("'")}'?)[ \\t]*$`,
  "i",
);

interface Segment {
  readonly code: boolean;
  readonly text: string;
}

function inlineSegments(text: string, segments: Segment[]): void {
  let prose = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] === "<") {
      // The long words of a `<swap>` are plain text, so a backtick in them opens no code span.
      SWAP_ATTRIBUTE.lastIndex = index;
      const attribute = SWAP_ATTRIBUTE.exec(text)?.[0];
      if (attribute !== undefined) {
        prose += attribute;
        index += attribute.length;
        continue;
      }
    }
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

const DETAIL_HINT = /<\/?(?:more|swap)\b/i;
const DETAIL_TAG = new RegExp(`${SWAP_OPEN}|${TAG.source}`, "gi");

interface DetailTag {
  readonly name: "more" | "swap";
  readonly start: number;
  readonly end: number;
  readonly close: boolean;
  /** The long words of a `<swap>`, as written in the attribute. */
  readonly to?: string | undefined;
  mate?: DetailTag;
}

function detailTagsOf(segments: ReadonlyArray<Segment>): DetailTag[] {
  const tags: DetailTag[] = [];
  const open: Array<{ readonly name: string; readonly tag?: DetailTag }> = [];
  // Where `open` holds detail tags, so finding the innermost one is not a scan.
  const openDetails: number[] = [];
  const reopen = (length: number) => {
    open.length = length;
    while ((openDetails.at(-1) ?? -1) >= length) openDetails.pop();
  };
  let offset = 0;
  const close = (name: DetailTag["name"], start: number, end: number, mate?: DetailTag) => {
    const tag: DetailTag = { name, start, end, close: true };
    if (mate) {
      tag.mate = mate;
      mate.mate = tag;
    }
    tags.push(tag);
  };
  for (const segment of segments) {
    for (const match of segment.code ? [] : segment.text.matchAll(DETAIL_TAG)) {
      const [source, double, single, slash, written] = match;
      const start = offset + match.index;
      const end = start + source.length;
      const to = double ?? single;
      if (to === undefined && written === undefined) {
        const innermost = open.at(-1)?.tag;
        reopen(Math.max(0, open.length - 1));
        if (innermost) close(innermost.name, start, end, innermost);
        continue;
      }
      const name = to === undefined ? written!.toLowerCase() : "swap";
      const at = slash ? open.findLastIndex((entry) => entry.name === name) : -1;
      if (name !== "more" && name !== "swap") {
        if (!REPLY_TAG_NAMES.has(name)) continue;
        if (!slash) open.push({ name });
        // A color tag that closes inside a detail tag does not end the detail tag.
        else if (at > (openDetails.at(-1) ?? -1)) reopen(at);
      } else if (slash) {
        close(name, start, end, open[at]?.tag);
        if (at !== -1) reopen(at);
      } else if (to !== undefined || name === "more" || !/["']/.test(source)) {
        const tag: DetailTag = { name, start, end, close: false, to };
        tags.push(tag);
        openDetails.push(open.length);
        open.push({ name, tag });
      }
    }
    offset += segment.text.length;
  }
  return tags;
}

const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  quot: '"',
  amp: "&",
  lt: "<",
  gt: ">",
  apos: "'",
  nbsp: "\u00A0",
};
const CHARACTER_REFERENCE = /&(?:(quot|amp|lt|gt|apos|nbsp)|#(\d{1,7})|#x([\da-f]{1,6}));/gi;
const MARKUP_CHARACTER =
  /\\(?=[!-/:-@[-`{-~]|$)|[*`[|]|~(?=~)|(?<=\S)~|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu;

/** Plain attribute text as Markdown that shows it literally. */
function longWords(to: string, startsBlock: boolean): string {
  const text = to
    .trim()
    .replace(/\s*\n\s*/g, " ")
    .replace(
      CHARACTER_REFERENCE,
      (reference, name: string | undefined, decimal: string, hex: string, at: number, all) => {
        const next = String(all).slice(at + reference.length, at + reference.length + 40);
        // `&amp;lt;` shows as `&lt;`, so its ampersand has to stay encoded.
        if (name?.toLowerCase() === "amp" && /^#?\w+;/.test(next)) return reference;
        if (name !== undefined) return NAMED_CHARACTERS[name.toLowerCase()]!;
        const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
        const valid = code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
        return valid ? String.fromCodePoint(code) : reference;
      },
    )
    .replace(MARKUP_CHARACTER, "\\$&")
    // An entity, not a backslash, because the tag patterns here do not know escapes.
    .replace(/<(?=[A-Za-z/!?])/g, "&lt;");
  return startsBlock
    ? text
        .replace(/^(\d{1,9})(?=[.)](?:\s|$))/, "$1\\")
        .replace(/^(?=>|(?:[-+]|#{1,6})(?:\s|$))/, "\\")
    : text;
}

interface Cut {
  readonly start: number;
  end: number;
  /** The words this cut hides. A cut without them only drops a tag. */
  readonly hidden?: { readonly from: number; to: number };
  readonly insert?: string;
}

const NOT_SPACE = /[^\s]|$/g;
const INLINE_SPACE = /[ \t]*/y;

function skip(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  const match = pattern.exec(text);
  return match === null ? from : pattern === NOT_SPACE ? match.index : from + match[0].length;
}

/** What to take out of the source for one view, in order, without overlaps. */
function cutsFor(
  markdown: string,
  tags: ReadonlyArray<DetailTag>,
  view: "short" | "long",
  streaming: boolean,
): Cut[] {
  const cuts: Cut[] = [];
  let until = 0;
  for (const tag of tags) {
    if (tag.start < until) continue;
    const end = tag.mate?.end ?? (streaming ? markdown.length : undefined);
    if (tag.close || end === undefined || (tag.name === "swap" && tag.to === undefined)) {
      cuts.push({ start: tag.start, end: tag.end });
      continue;
    }
    const hidden = { from: tag.end, to: tag.mate?.start ?? markdown.length };
    const hides =
      tag.name === "more"
        ? view === "short"
        : view === "long"
          ? tag.to!.trim() === ""
          : tag.mate !== undefined && skip(NOT_SPACE, markdown, tag.end) >= hidden.to;
    if (hides) {
      const last = cuts.at(-1);
      if (last?.hidden && skip(INLINE_SPACE, markdown, last.end) === tag.start) {
        last.end = end;
        last.hidden.to = hidden.to;
      } else {
        cuts.push({ start: tag.start, end, hidden });
      }
    } else if (tag.name === "swap" && view === "long") {
      cuts.push({ start: tag.start, end, insert: tag.to! });
    } else {
      cuts.push({ start: tag.start, end: tag.end });
      continue;
    }
    until = end;
  }
  return cuts;
}

/** Everything that can stand before the first word of a line. */
const BLOCK_PREFIX =
  /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(?:\[[ xX]\][ \t]+|#{1,6}[ \t]+)?$/;
const LINE_END = /[ \t]*(?:\r?\n|$)/y;
const HOLDS_BLOCKS = /\n[ \t]*(?:\r?\n|```|~~~)/;
const ATTACHES = /^[.,;:!?)\]}…»”%]/;
const OPENS = /[\s([{"'`“„«*_~>]$/;
const STARTS_WORD = /^(?:[\p{L}\p{N}([{`“„«$@#]|<[^/])/u;
/** A space here would double another one, or keep the marks before it from opening emphasis. */
const TAKES_NO_SPACE = /(?:^|[\s([{"'`“„«])[*_~]*$/;

/** How the words on both sides of hidden text meet, so no space is doubled, lost, or left over. */
function seamOf(
  markdown: string,
  hidden: { from: number; to: number },
  before: string,
  next: number,
) {
  const spaceAt = (at: number) => /\s/.test(markdown[at] ?? "\n");
  const after = markdown.slice(next, next + 2);
  const startsInSpace = hidden.to > hidden.from && spaceAt(hidden.from);
  const endsInSpace = hidden.to > hidden.from && spaceAt(hidden.to - 1);
  return {
    dropBefore: spaceAt(next) || ATTACHES.test(after) || (!endsInSpace && !STARTS_WORD.test(after)),
    needsSpace:
      !spaceAt(next) &&
      ((endsInSpace && !ATTACHES.test(after) && (startsInSpace || !OPENS.test(before))) ||
        (startsInSpace && /^[\p{L}\p{N}]/u.test(after))),
  };
}

interface ViewLine {
  readonly text: string;
  readonly code: boolean;
}

/** A place where whole lines were taken out. */
interface ViewGap {
  /** A tag stood alone on its line, so it also separated the blocks around it. */
  readonly hard: boolean;
  readonly holdsBlocks: boolean;
  /** The ordered item numbers that went away here. */
  readonly numbers: { readonly first: number; readonly last: number } | null;
}

function orderedNumbers(prefix: string, hidden: string): ViewGap["numbers"] {
  const numbers: number[] = [];
  let indent: string | undefined;
  for (const match of `${prefix}${hidden}`.matchAll(/(?:^|\n)([ \t]*)(\d{1,9})[.)][ \t]/g)) {
    indent ??= match[1]!;
    if (match[1] === indent) numbers.push(Number(match[2]));
  }
  return numbers.length === 0 ? null : { first: numbers[0]!, last: numbers.at(-1)! };
}

const EMPTY_WRAPPERS = ["**", "__", "~~", "*", "_"];

/** Applies the cuts and splits the result into lines, with a gap where whole lines went away. */
function cutLines(
  markdown: string,
  segments: ReadonlyArray<Segment>,
  cuts: ReadonlyArray<Cut>,
): Array<ViewLine | ViewGap> {
  const codeBlocks: Array<{ readonly start: number; readonly end: number }> = [];
  let offset = 0;
  for (const { code, text } of segments) {
    if (code && text.includes("\n")) codeBlocks.push({ start: offset, end: offset + text.length });
    offset += text.length;
  }
  const entries: Array<ViewLine | ViewGap> = [];
  let line: string[] = [];
  let lineStart = 0;
  let codeBlock = 0;
  let newline = -1;
  let position = 0;
  let skipSpace = false;

  const endLine = (next: number) => {
    while ((codeBlocks[codeBlock]?.end ?? Infinity) <= lineStart) codeBlock += 1;
    entries.push({
      text: line.join(""),
      code: (codeBlocks[codeBlock]?.start ?? Infinity) <= lineStart,
    });
    line = [];
    lineStart = next;
  };
  const copyUntil = (end: number) => {
    while (position < end) {
      if (skipSpace) {
        position = Math.min(end, skip(INLINE_SPACE, markdown, position));
        if (position === end) return;
        skipSpace = false;
      }
      if (newline < position) {
        newline = markdown.indexOf("\n", position);
        if (newline === -1) newline = markdown.length;
      }
      if (newline >= end) {
        line.push(markdown.slice(position, end));
        position = end;
      } else {
        if (newline > position) line.push(markdown.slice(position, newline));
        position = newline + 1;
        endLine(position);
      }
    }
  };
  const dropTrailingSpace = () => {
    for (let last = line.at(-1); last !== undefined; last = line.at(-1)) {
      let end = last.length;
      while (end > 0 && (last[end - 1] === " " || last[end - 1] === "\t")) end -= 1;
      if (end === last.length) return;
      if (end > 0) {
        line[line.length - 1] = last.slice(0, end);
        return;
      }
      line.pop();
    }
  };
  // `**<more>x</more>**` leaves a pair of marks around nothing, which Markdown shows as text.
  const dropEmptyWrapper = (): boolean => {
    const last = line.at(-1) ?? "";
    const tag = last.endsWith(">")
      ? /^<([A-Za-z][A-Za-z0-9]*)(?:\s[^<>]*)?>$/.exec(last.slice(last.lastIndexOf("<")))
      : null;
    let opening = 0;
    let closing = 0;
    if (tag && REPLY_TAG_NAMES.has(tag[1]!.toLowerCase())) {
      const name = `</${tag[1]!}>`;
      const next = markdown.slice(position, position + name.length);
      closing =
        next.toLowerCase() === name.toLowerCase() ? name.length : next.startsWith("</>") ? 3 : 0;
      opening = closing === 0 ? 0 : tag[0].length;
    } else {
      const mark = EMPTY_WRAPPERS.find(
        (candidate) =>
          last.endsWith(candidate) &&
          markdown.startsWith(candidate, position) &&
          /^[\s([{"'“„>*_~]?$/.test(last.slice(0, -candidate.length).slice(-1)),
      );
      opening = closing = mark?.length ?? 0;
    }
    if (closing === 0) return false;
    if (opening === last.length) line.pop();
    else line[line.length - 1] = last.slice(0, -opening);
    position += closing;
    return true;
  };

  for (let index = 0; index < cuts.length; index += 1) {
    const { start, end, hidden, insert } = cuts[index]!;
    copyUntil(start);
    position = end;
    for (let next = cuts[index + 1]; next?.start === position; next = cuts[index + 1]) {
      if (next.hidden || next.insert !== undefined) break;
      position = next.end;
      index += 1;
    }
    while (hidden && dropEmptyWrapper());
    const prefix = line.length === 0 ? "" : line.length === 1 ? line[0]! : null;
    const startsBlock = prefix !== null && BLOCK_PREFIX.test(prefix);
    if (insert !== undefined) {
      const before = line.slice(-3).join("").slice(-16);
      if (/^\s/.test(insert) && !TAKES_NO_SPACE.test(before)) line.push(" ");
      line.push(longWords(insert, startsBlock));
      if (/\s$/.test(insert) && STARTS_WORD.test(markdown.slice(position, position + 2))) {
        line.push(" ");
      }
      skipSpace = false;
      continue;
    }
    const lineEnd = skip(LINE_END, markdown, position);
    const endsLine = lineEnd > position || position === markdown.length;
    const holdsWholeLine = startsBlock && endsLine;
    const isTagLine = holdsWholeLine && /^[ \t>]*$/.test(prefix);
    const separates = isTagLine && !prefix.includes(">");
    if (hidden) {
      const words = markdown.slice(hidden.from, hidden.to);
      const holdsBlocks = HOLDS_BLOCKS.test(words);
      if (holdsWholeLine) {
        entries.push({
          hard: separates && /^[ \t]*\r?\n/.test(words),
          holdsBlocks,
          numbers: orderedNumbers(prefix, words),
        });
        line = [];
        position = lineEnd;
        lineStart = position;
      } else if (startsBlock) {
        skipSpace = true;
      } else if (holdsBlocks) {
        dropTrailingSpace();
        endLine(endsLine ? lineEnd : position);
        entries.push({ hard: false, holdsBlocks, numbers: null });
        position = lineStart;
        if (!endsLine) {
          line = [/^[ \t]*/.exec(words.slice(words.lastIndexOf("\n") + 1))![0]];
          skipSpace = true;
        }
      } else {
        const before = line.at(-1)?.slice(-1) ?? "";
        const seam = seamOf(markdown, hidden, before, position);
        const spaced = before === " " || before === "\t";
        if (spaced && seam.dropBefore) dropTrailingSpace();
        else if (!spaced && seam.needsSpace) line.push(" ");
      }
    } else if (isTagLine) {
      entries.push({ hard: separates, holdsBlocks: false, numbers: null });
      line = [];
      position = lineEnd;
      lineStart = position;
    } else if (startsBlock) {
      // `- <more>` with its text on the next line: the text moves up to its marker.
      if (endsLine) position = skip(NOT_SPACE, markdown, position);
      skipSpace = true;
    }
  }
  copyUntil(markdown.length);
  endLine(markdown.length);
  return entries;
}

const QUOTE_PREFIX = /^(?:[ \t]{0,3}>[ \t]?)*/;
const ITEM_START = /^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+|$)/;
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const STARTS_BLOCK = /^[ \t]*(?:#{1,6}[ \t]|>|```|~~~)/;

interface OpenItem {
  /** The column where the text of the item starts. */
  readonly content: number;
  readonly kind: string;
  readonly number: number;
  /** What the numbers of this list go down by, because items before them are hidden. */
  readonly shift: number;
}

function itemStart(text: string) {
  const quote = QUOTE_PREFIX.exec(text)![0].length;
  const body = text.slice(quote);
  const match = RULE.test(body) ? null : ITEM_START.exec(body);
  if (!match) return null;
  const [, space, marker, digits, delimiter, gap] = match;
  const column = columnsOf(space!);
  return {
    column,
    content: column + marker!.length + (gap!.length > 4 ? 1 : Math.max(1, gap!.length)),
    kind: delimiter ?? marker!,
    number: digits === undefined ? null : Number(digits),
    digitsAt: quote + space!.length,
    digitsLength: digits?.length ?? 0,
  };
}

const columnsOf = (space: string) => space.replaceAll("\t", "    ").length;

/** Joins the lines around each gap as if the lines in it had never been written. */
function closeGaps(entries: ReadonlyArray<ViewLine | ViewGap>): string {
  const out: string[] = [];
  let items: OpenItem[] = [];
  let numbers: ViewGap["numbers"] = null;
  let gapBefore = false;
  let blankBefore = true;
  let codeBefore = false;
  const isBlank = (entry: ViewLine) => !entry.code && /^[\s>]*$/.test(entry.text);
  const level = (column: number) => {
    const at = items.findIndex((item) => item.content > column);
    return at === -1 ? items.length : at;
  };

  const continuesList = (line: ViewLine): boolean => {
    const item = line.code ? null : itemStart(line.text);
    if (!item || items.length === 0) return false;
    const sibling = items[level(item.column)];
    if (!sibling) return item.number === null || item.number === 1;
    return sibling.kind === item.kind && (item.number === null || item.number >= sibling.number);
  };
  const startsWithoutBlank = (line: ViewLine): boolean => {
    if (line.code || codeBefore || STARTS_BLOCK.test(line.text)) return true;
    const item = items.length === 0 ? itemStart(line.text) : null;
    return item !== null && (item.number === null || item.number === 1);
  };
  const write = (line: ViewLine) => {
    let { text } = line;
    const item = line.code ? null : itemStart(text);
    if (item) {
      const at = level(item.column);
      const sibling = items[at]?.kind === item.kind ? items[at] : undefined;
      const written = item.number ?? 0;
      const follows = sibling !== undefined && written > sibling.number;
      let shift = follows ? sibling.shift : 0;
      if (gapBefore && follows && written > sibling.number + 1) {
        shift = sibling.number + sibling.shift + 1 - written;
      } else if (!follows && numbers?.last === written - 1) {
        shift = numbers.first - written;
      }
      if (shift !== 0) {
        const end = item.digitsAt + item.digitsLength;
        text = `${text.slice(0, item.digitsAt)}${written + shift}${text.slice(end)}`;
      }
      items = items.slice(0, at);
      items.push({ content: item.content, kind: item.kind, number: written, shift });
    } else if (line.code ? !codeBefore : blankBefore || STARTS_BLOCK.test(text)) {
      const body = text.slice(QUOTE_PREFIX.exec(text)![0].length);
      items.length = level(columnsOf(/^[ \t]*/.exec(body)![0]));
    }
    out.push(text);
    numbers = null;
    gapBefore = false;
    blankBefore = false;
    codeBefore = line.code;
  };

  for (let index = 0; index < entries.length;) {
    const blanks: string[] = [];
    const gaps: ViewGap[] = [];
    let blankAbove = false;
    let blankBelow = false;
    let next: ViewLine | undefined;
    for (; index < entries.length; index += 1) {
      const entry = entries[index]!;
      if ("hard" in entry) {
        gaps.push(entry);
        blankBelow = false;
      } else if (isBlank(entry)) {
        blanks.push(entry.text);
        if (gaps.length === 0) blankAbove = true;
        else blankBelow = true;
      } else {
        next = entry;
        index += 1;
        break;
      }
    }
    if (gaps.length === 0) {
      for (const blank of blanks) out.push(blank);
      blankBefore ||= blanks.length > 0;
    } else if (next) {
      if (out.length > 0) {
        const separated = blanks.length > 0 || gaps.some((gap) => gap.holdsBlocks);
        blankBefore = gaps.some((gap) => gap.hard)
          ? !continuesList(next) && (separated || !startsWithoutBlank(next))
          : (blankAbove && blankBelow) || (separated && !continuesList(next));
        if (blankBefore) out.push(blanks[0] ?? "");
      }
      gapBefore = true;
      const hidden = gaps.flatMap((gap) => gap.numbers ?? []);
      numbers = hidden[0] ? { first: hidden[0].first, last: hidden.at(-1)!.last } : null;
    }
    if (next) write(next);
  }
  return out.join("\n");
}

/** Up to about one line of text, a button to show the rest costs the reader more than the rest. */
const SMALL_DETAIL_CHARACTERS = 80;

/** `replyView` before small detail is let through. */
export function cutReplyDetail(
  markdown: string,
  view: "short" | "long",
  options?: { readonly streaming?: boolean },
): string {
  const streaming = options?.streaming === true;
  const text = streaming ? dropPartialReplyTag(markdown) : markdown;
  if (!DETAIL_HINT.test(text)) return text;
  const segments = segmentsOf(text);
  const cuts = cutsFor(text, detailTagsOf(segments), view, streaming);
  if (cuts.length === 0) return text;
  const shown = closeGaps(cutLines(text, segments, cuts));
  // A reply that hides all of its text would show nothing, so it shows everything.
  if (view === "short" && !streaming && shown.trim() === "") return cutReplyDetail(text, "long");
  return shown;
}

/**
 * Markdown for one view; other reply tags stay. Same string back when there is no detail tag.
 * A finished reply with only a little detail reads the same in both views: the long one.
 * `streaming` also hides text whose `<more>` has not closed yet, and a tag still arriving.
 */
export function replyView(
  markdown: string,
  view: "short" | "long",
  options?: { readonly streaming?: boolean },
): string {
  const shown = cutReplyDetail(markdown, view, options);
  if (view === "long" || options?.streaming || !DETAIL_HINT.test(markdown)) return shown;
  const long = cutReplyDetail(markdown, "long");
  return long.length - shown.length <= SMALL_DETAIL_CHARACTERS ? long : shown;
}

/** The two views of a finished reply differ, so the reader needs a way to the long one. */
export function hasReplyDetail(markdown: string): boolean {
  return (
    DETAIL_HINT.test(markdown) && replyView(markdown, "short") !== cutReplyDetail(markdown, "long")
  );
}

const OPTIONS_HEADING = /^#{2,3}[ \t]+options[ \t]*:?[ \t]*\r?$/gim;

/** The text before the last `## Options` heading outside code, and the rest. */
function splitAtOptions(markdown: string): readonly [head: string, options: string] {
  let at = -1;
  let offset = 0;
  for (const { code, text } of segmentsOf(markdown)) {
    for (const match of code ? [] : text.matchAll(OPTIONS_HEADING)) {
      const start = offset + match.index;
      if (start === 0 || markdown[start - 1] === "\n") at = start;
    }
    offset += text.length;
  }
  return at === -1
    ? [markdown.trim(), ""]
    : [markdown.slice(0, at).trim(), markdown.slice(at).trim()];
}

/**
 * Phone form: short head, `<details>` fold with the long head, then the Options section. Same
 * string back without detail tags.
 */
export function foldReplyDetail(markdown: string): string {
  const short = replyView(markdown, "short");
  const long = replyView(markdown, "long");
  if (short === long) return long;
  const [head, options] = splitAtOptions(short);
  const [longHead, longOptions] = splitAtOptions(long);
  const fold = options === longOptions ? longHead : long.trim();
  return [head, `<details>\n<summary>Show more context</summary>\n\n${fold}\n\n</details>`, options]
    .filter((part) => part !== "")
    .join("\n\n");
}

/** Removes known reply tags and `</>` outside code, keeping their inner text and the long view. */
export function stripReplyTags(source: string): string {
  if (!source.includes("<")) return source;
  const text = replyView(source, "long");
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
  if (!PARTIAL_TAG.test(text) && !PARTIAL_SWAP.test(text)) return text;
  const last = segmentsOf(text).at(-1);
  if (last === undefined || last.code) return text;
  const partial = PARTIAL_SWAP.exec(last.text) ?? PARTIAL_TAG.exec(last.text);
  return partial ? text.slice(0, text.length - partial[0].length) : text;
}

const BLOCK_START = /\n(?=[ \t]*(?:\r?\n|$|(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]|>|```|~~~))/g;
const OPENS_WITH_BLOCK = /^[ \t]*(?:\r?\n|(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]|>)/;

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * Detail tags as the HTML parser needs them: closed ones only, each in one paragraph or alone
 * between blank lines, with the spaces a view drops inside the part it hides.
 */
function detailMarkup(markdown: string): string {
  if (!DETAIL_HINT.test(markdown)) return markdown;
  const segments = segmentsOf(markdown);
  const tags = detailTagsOf(segments);
  if (tags.length === 0) return markdown;
  const fences: Array<{ readonly start: number; readonly end: number }> = [];
  let offset = 0;
  for (const { code, text } of segments) {
    if (code && text.includes("\n")) fences.push({ start: offset, end: offset + text.length });
    offset += text.length;
  }
  const edits: Edit[] = [];
  let fence = 0;
  let until = 0;
  let lineStart = 0;
  let newline = markdown.indexOf("\n");
  let taken = 0;

  const markWords = (tag: DetailTag, mate: DetailTag, startsLine: boolean, endsLine: boolean) => {
    const isSpace = (at: number) => /\s/.test(markdown[at] ?? "\n");
    const hidden = { from: tag.end, to: mate.start };
    const seam = seamOf(markdown, hidden, markdown[tag.start - 1] ?? "", mate.end);
    let { start } = tag;
    let wordsEnd = mate.start;
    let { end } = mate;
    if (startsLine) {
      if (!endsLine) end = skip(INLINE_SPACE, markdown, end);
    } else if (isSpace(start - 1)) {
      while (seam.dropBefore && start > taken && isSpace(start - 1)) start -= 1;
    } else if (seam.needsSpace) {
      while (wordsEnd > tag.end && isSpace(wordsEnd - 1)) wordsEnd -= 1;
    }
    edits.push({ start, end: tag.end, text: `<more>${markdown.slice(start, tag.start)}` });
    edits.push({
      start: wordsEnd,
      end,
      text: `${markdown.slice(mate.end, end)}</more>${markdown.slice(wordsEnd, mate.start)}`,
    });
    taken = end;
  };

  const markMore = (tag: DetailTag, mate: DetailTag) => {
    const before = markdown.slice(lineStart, tag.start);
    const prefix = BLOCK_PREFIX.exec(before)?.[0];
    const words = markdown.slice(tag.end, mate.start);
    const endsLine = mate.end === markdown.length || skip(LINE_END, markdown, mate.end) > mate.end;
    const isTagLine = prefix !== undefined && /^[ \t]*\r?\n/.test(words);
    const isQuoted = /^[ \t]*>/.test(before);

    // Where the first and the last hidden block start, outside code.
    let first = -1;
    let last = -1;
    if (isTagLine || (prefix !== undefined && OPENS_WITH_BLOCK.test(words))) {
      first = last = tag.end;
    }
    while ((fences[fence]?.end ?? Infinity) <= tag.end) fence += 1;
    let inside = fence;
    for (const match of words.matchAll(BLOCK_START)) {
      const at = tag.end + match.index;
      while ((fences[inside]?.end ?? Infinity) <= at) inside += 1;
      if ((fences[inside]?.start ?? Infinity) <= at) continue;
      if (first === -1) first = at;
      last = at;
    }
    if (first === -1 || (isQuoted && !(isTagLine && endsLine))) {
      markWords(tag, mate, prefix !== undefined, endsLine);
      return;
    }

    // Each tag gets a line of its own. A paragraph that is only partly hidden keeps an inline
    // pair for its part.
    const opensBlock = prefix !== undefined && (first === tag.end || prefix.trim() === "");
    const nextText = skip(NOT_SPACE, markdown, opensBlock ? tag.end : first);
    const blank = isQuoted ? `\n${prefix!.trimEnd()}` : "\n";
    const indent = isQuoted
      ? prefix!
      : opensBlock
        ? " ".repeat(prefix.length)
        : /[ \t]*$/.exec(
            markdown.slice(markdown.lastIndexOf("\n", nextText - 1) + 1, nextText),
          )![0];
    const closeLine = `${blank}\n${indent}</more>${blank}`;
    if (opensBlock) {
      const ownLine = /^[ \t>]*$/.test(prefix) ? `\n${prefix}` : "";
      const content = isTagLine ? "" : `\n${indent}`;
      edits.push({
        start: tag.start,
        end: tag.end,
        text: `${ownLine}<more>${blank}${content}`,
      });
    } else {
      const hasHead = skip(NOT_SPACE, markdown, tag.end) < first;
      edits.push({ start: tag.start, end: tag.end, text: hasHead ? "<more>" : "" });
      if (hasHead) edits.push({ start: first, end: first, text: "</more>" });
    }
    const holdsMiddle = opensBlock || (endsLine ? nextText < mate.start : last > first);
    if (holdsMiddle && !opensBlock) {
      edits.push({ start: first, end: first, text: `\n\n${indent}<more>\n` });
    }
    if (endsLine) {
      edits.push({ start: mate.start, end: mate.end, text: holdsMiddle ? closeLine : "" });
    } else {
      if (holdsMiddle) edits.push({ start: last, end: last, text: closeLine });
      const tail = skip(NOT_SPACE, markdown, last);
      const marker = /^(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]+)*/.exec(
        markdown.slice(tail, mate.start),
      )![0];
      const start = Math.min(tail + marker.length, mate.start);
      const hasTail = start < mate.start;
      if (hasTail) edits.push({ start, end: start, text: "<more>" });
      edits.push({ start: mate.start, end: mate.end, text: hasTail ? "</more>" : "" });
    }
    taken = mate.end;
  };

  for (const tag of tags) {
    while (newline !== -1 && newline < tag.start) {
      lineStart = newline + 1;
      newline = markdown.indexOf("\n", lineStart);
    }
    const { mate } = tag;
    if (mate && tag.name === "swap" && (tag.close ? mate.to : tag.to) !== undefined) {
      const to = tag.to
        ?.replaceAll(/\s/g, " ")
        .replaceAll(/["<>`|]/g, (character) => `&#${character.charCodeAt(0)};`);
      edits.push({
        start: tag.start,
        end: tag.end,
        text: tag.close ? "</swap>" : `<swap to="${to}">`,
      });
    } else if (mate && !tag.close && tag.name === "more" && tag.start >= until) {
      until = mate.end;
      markMore(tag, mate);
    } else if (!(tag.close && tag.end === until)) {
      edits.push({ start: tag.start, end: tag.end, text: "" });
    }
  }

  let text = "";
  let position = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
    // Spaces that moved into a `<more>` can hold no other edit, so an overlap is a nested tag.
    text += markdown.slice(position, Math.max(position, edit.start)) + edit.text;
    position = Math.max(position, edit.end);
  }
  return text + markdown.slice(position);
}

/**
 * Prepares Markdown for the HTML parser: `</>` becomes the close tag it means, and a `<panel>`
 * line or a `<more>` around blocks gets blank lines around its body so Markdown inside still
 * parses.
 */
export function normalizeReplyTags(source: string): string {
  const markdown = detailMarkup(source);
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

const BLOCKS = new Set([...NOT_PILL_CONTENT].filter((tagName) => tagName !== "a"));
const LISTS = new Set(["ul", "ol"]);

const isElement = (node: ReplyTagHastNode | undefined, tagNames?: ReadonlySet<string>) =>
  node?.type === "element" && (tagNames === undefined || tagNames.has(node.tagName ?? ""));
const isSpace = (node: ReplyTagHastNode) => node.type === "text" && !node.value?.trim();
const isMore = (node: ReplyTagHastNode | undefined) => node?.properties?.dataReplyTag === "more";

function holdsBlock(node: ReplyTagHastNode): boolean {
  return (node.children ?? []).some((child) => isElement(child, BLOCKS) || holdsBlock(child));
}

const element = (
  tagName: string,
  properties: Record<string, unknown>,
  children: ReplyTagHastNode[],
): ReplyTagHastNode => ({ type: "element", tagName, properties, children });

const moreElement = (children: ReplyTagHastNode[]) =>
  element(holdsBlock({ children }) ? "div" : "span", { dataReplyTag: "more" }, children);

/** Moves the items of a hidden list into the visible list beside it, each hidden by itself. */
function hideItems(list: ReplyTagHastNode): ReplyTagHastNode[] {
  return (list.children ?? []).map((item) =>
    isElement(item, new Set(["li"])) && item.properties?.dataReplyOnlyMore === undefined
      ? {
          ...item,
          properties: { ...item.properties, dataReplyOnlyMore: "" },
          children: [moreElement(item.children ?? [])],
        }
      : item,
  );
}

/** One item with paragraphs gives every item of a Markdown list paragraphs. */
function matchItemSpacing(list: ReplyTagHastNode) {
  // A hidden item holds its content one level down, inside its `<more>`.
  const contents = (list.children ?? []).flatMap((item) => {
    if (item.type !== "element") return [];
    const hidden = item.properties?.dataReplyOnlyMore === undefined ? undefined : item.children;
    return hidden?.length === 1 && isMore(hidden[0]) ? hidden : [item];
  });
  const isParagraph = (node: ReplyTagHastNode) => node.tagName === "p";
  if (!contents.some((content) => content.children?.some(isParagraph))) return;
  for (const content of contents) {
    const children = content.children ?? [];
    if (children.some(isParagraph)) continue;
    const block = children.findIndex((child) => isElement(child, BLOCKS));
    const end = block === -1 ? children.length : block;
    content.children = [element("p", {}, children.slice(0, end)), ...children.slice(end)];
    if (isMore(content)) content.tagName = "div";
  }
}

/** `<more>` around whole items splits their list in the HTML, which Markdown shows as one. */
function joinSplitLists(children: ReplyTagHastNode[]): ReplyTagHastNode[] {
  if (!children.some((child) => isMore(child) && child.tagName === "div")) return children;
  const out: ReplyTagHastNode[] = [];
  let joinable = false;
  const joined = new Set<ReplyTagHastNode>();
  const append = (list: ReplyTagHastNode, items: ReplyTagHastNode[]) => {
    list.children!.push(...items);
    joined.add(list);
  };
  const before = () => out.findLast((node) => !isSpace(node));
  children.forEach((child, index) => {
    const previous = before();
    if (joinable && isElement(child, LISTS) && previous?.tagName === child.tagName) {
      append(previous!, child.children ?? []);
      joinable = false;
      return;
    }
    if (!isSpace(child)) joinable = false;
    if (!isMore(child) || child.tagName !== "div") {
      out.push(child);
      return;
    }
    const hidden = (child.children ?? []).filter((node) => !isSpace(node));
    if (isElement(hidden[0], LISTS) && previous?.tagName === hidden[0]!.tagName) {
      append(previous!, hideItems(hidden.shift()!));
      joinable = hidden.length === 0;
      if (joinable) return;
    }
    const next = children.slice(index + 1).find((node) => !isSpace(node));
    const last = hidden.at(-1);
    if (isElement(last, LISTS) && next?.tagName === last!.tagName) {
      hidden.pop();
      if (hidden.length > 0) out.push({ ...child, children: hidden });
      const list = { ...last, children: hideItems(last!) };
      out.push(list);
      joined.add(list);
      joinable = true;
      return;
    }
    out.push({ ...child, children: hidden });
  });
  for (const list of joined) {
    const { dataReplyOnlyMore: _, ...properties } = list.properties ?? {};
    list.properties = holdsOnlyMore(list) ? { ...properties, dataReplyOnlyMore: "" } : properties;
    matchItemSpacing(list);
  }
  return out;
}

/** Nothing but `<more>` in it, so the short view leaves the whole block out. */
function holdsOnlyMore(node: ReplyTagHastNode): boolean {
  const shown = (node.children ?? []).filter(
    (child) => !isSpace(child) && !(child.type === "element" && child.tagName === "input"),
  );
  return (
    shown.length > 0 &&
    shown.every(
      (child) =>
        isMore(child) || child.properties?.dataReplyOnlyMore !== undefined || holdsOnlyMore(child),
    )
  );
}

/** Runs after `rehype-raw`: turns known reply tags into the spans and blocks the chat CSS styles. */
export function rehypeReplyTags() {
  const visit = (node: ReplyTagHastNode): boolean => {
    let hidesWords = false;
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
      } else if (node.tagName === "more") {
        hidesWords = true;
        node.tagName = holdsBlock(node) ? "div" : "span";
        node.properties = { dataReplyTag: "more" };
      } else if (node.tagName === "swap" && typeof node.properties?.to === "string") {
        const long = node.properties.to;
        node.tagName = "span";
        node.properties = { dataReplyTag: "swap" };
        node.children = [
          element("span", { dataReplyPart: "short" }, node.children ?? []),
          element("span", { dataReplyPart: "long" }, [{ type: "text", value: long }]),
        ];
      }
    }
    for (const child of node.children ?? []) hidesWords = visit(child) || hidesWords;
    if (hidesWords) {
      node.children = joinSplitLists(node.children!);
      if (isElement(node, BLOCKS) && !isMore(node) && holdsOnlyMore(node)) {
        node.properties = { ...node.properties, dataReplyOnlyMore: "" };
      }
    }
    return hidesWords;
  };
  return (tree: ReplyTagHastNode) => {
    visit(tree);
  };
}
