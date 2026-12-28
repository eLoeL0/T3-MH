import type { Element, ElementContent, Root, Text } from "hast";

const BLOCK_TAGS = new Set(
  "p li ul ol dl dt dd div blockquote pre table details hr br h1 h2 h3 h4 h5 h6".split(" "),
);
// Boxes, and text whose decoration or gradient covers more than one word, move in one piece.
const WHOLE_TAGS = new Set(
  "a button code del details h1 hr img input ins kbd pre s svg table u".split(" "),
);
const WHOLE_REPLY_TAGS = new Set(["badge", "flow", "grad", "hl", "rainbow", "sure", "u"]);
// A line may break between these characters, so no joint holds them together.
const BREAKS_ANYWHERE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
const PUNCTUATION = /^\p{P}+$/u;

const isWhole = ({ tagName, properties }: Element) =>
  WHOLE_TAGS.has(tagName) ||
  WHOLE_REPLY_TAGS.has(String(properties.dataReplyTag)) ||
  properties.dataMarkdownMath !== undefined ||
  /strike|underline/.test(String(properties.dataReplyStyles ?? ""));

const isHiddenDetail = ({ properties }: Element) =>
  properties.dataReplyTag === "more" || properties.dataReplyPart === "long";

const span = (properties: Element["properties"], children: ElementContent[]): Element => ({
  type: "element",
  tagName: "span",
  properties,
  children,
});

/**
 * Puts every word of a marked reply in a span of its own, so the toggle can move words one by one.
 * A joint keeps words without a space between them on one line while they are inline blocks.
 */
export function splitReplyUnits(tree: Root): void {
  // The text right before the next word: whether it touches the word, and whether it is detail.
  let before = { touches: false, fresh: false, last: "" };
  const reset = () => {
    before = { touches: false, fresh: false, last: "" };
  };
  const pushJoint = (children: ElementContent[], next: string) => {
    if (!before.touches) return;
    if (BREAKS_ANYWHERE.test(before.last + next.slice(0, 1)) && !PUNCTUATION.test(next)) return;
    children.push(span({ dataReplyJoint: "" }, []));
  };
  const pushWords = (children: ElementContent[], { value }: Text, fresh: boolean) => {
    for (const part of value.split(/(\s+)/)) {
      if (part === "") continue;
      if (part.trim() === "") {
        children.push({ type: "text", value: part });
        reset();
        continue;
      }
      // Punctuation right after detail counts as new too: it fades out and in, it never slides.
      const stop = !fresh && before.touches && before.fresh && PUNCTUATION.test(part);
      pushJoint(children, part);
      children.push(
        span({ dataReplyUnit: stop ? "stop" : fresh ? "fresh" : "" }, [
          { type: "text", value: part },
        ]),
      );
      before = { touches: true, fresh: fresh || stop, last: part.slice(-1) };
    }
  };
  const visit = (parent: Root | Element, fresh: boolean) => {
    const children: ElementContent[] = [];
    let beforeSwap = before;
    for (const child of parent.children as ElementContent[]) {
      if (child.type === "text") {
        pushWords(children, child, fresh);
        continue;
      }
      if (child.type === "element") {
        const block = BLOCK_TAGS.has(child.tagName);
        if (block) reset();
        // Both parts of a swap follow the same word, because only one of them shows.
        if (child.properties.dataReplyPart === "short") beforeSwap = before;
        if (child.properties.dataReplyPart === "long") before = beforeSwap;
        const childIsFresh = fresh || isHiddenDetail(child);
        if (!isWhole(child)) visit(child, childIsFresh);
        else {
          pushJoint(children, "");
          before = { touches: true, fresh: childIsFresh, last: "" };
        }
        if (block) reset();
      }
      children.push(child);
    }
    parent.children = children;
  };
  visit(tree, false);
}
