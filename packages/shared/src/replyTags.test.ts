import { describe, expect, it } from "vite-plus/test";
import { toHtml } from "hast-util-to-html";
import type { Element, Nodes, Root } from "hast";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { CHAT_MARKDOWN_REHYPE_PLUGINS, CHAT_MARKDOWN_REMARK_PLUGINS } from "./markdownPipeline.ts";
import {
  cutReplyDetail,
  dropPartialReplyTag,
  foldReplyDetail,
  hasReplyDetail,
  normalizeReplyTags,
  stripReplyTags,
} from "./replyTags.ts";

const FENCE = "```";

describe("stripReplyTags", () => {
  it.each([
    ["Tests <ok>passed</ok>, <badge warn>2 flaky</badge>", "Tests passed, 2 flaky"],
    ['<t color="c3" bold>x</> and <Text color="c4">y</Text>', "x and y"],
    ["press <kbd>Ctrl+C</kbd>, <b>bold</b> <s>gone</s>", "press Ctrl+C, bold gone"],
    ["keep <div>raw</div> and <Foo>x</Foo>", "keep <div>raw</div> and <Foo>x</Foo>"],
    ["code `<ok>` stays", "code `<ok>` stays"],
    ["two ``<ok>`x`</ok>`` ticks", "two ``<ok>`x`</ok>`` ticks"],
    [
      `${FENCE}html\n<ok>a</ok> </>\n${FENCE}\n<ok>b</ok>`,
      `${FENCE}html\n<ok>a</ok> </>\n${FENCE}\nb`,
    ],
    ['<panel title="Next" color="c3">\nGo **now**\n</panel>', "\nGo **now**\n"],
    ["Status <badge ok>PA", "Status PA"],
    ["half <bad", "half <bad"],
    ["a < b and c > d", "a < b and c > d"],
    ["Fix works <sure proven>`vp test` passed</sure>.", "Fix works [proven: `vp test` passed]."],
    [
      'Fixed<more>, <ok>all</> of it</more>. <swap to="It took 19 minutes">19 minutes</swap>',
      "Fixed, all of it. It took 19 minutes",
    ],
  ])("strips %j", (input, expected) => {
    expect(stripReplyTags(input)).toBe(expected);
  });

  it("keeps the reliability level as plain text", () => {
    expect(stripReplyTags("Fix works <sure proven>3 of 3 runs</sure>.")).toBe(
      "Fix works [proven: 3 of 3 runs].",
    );
    expect(stripReplyTags("Idea <sure concept></sure>")).toBe("Idea [concept]");
    expect(stripReplyTags("`<sure proven>x</sure>`")).toBe("`<sure proven>x</sure>`");
  });
});

describe("normalizeReplyTags", () => {
  it.each([
    ["<ok>a <b>b</> c</>", "<ok>a <b>b</b> c</ok>"],
    ["x </> y", "x  y"],
    ['<t color="c2">x</>', '<t color="c2">x</t>'],
    ['<panel title="P">\nhi\n</panel>', '<panel title="P">\n\nhi\n\n</panel>'],
    ["`</>` and `<ok>`", "`</>` and `<ok>`"],
    [`${FENCE}\n<ok>a</>\n${FENCE}`, `${FENCE}\n<ok>a</>\n${FENCE}`],
    ["<div>x</>", "<div>x"],
    ["a <more>b</> c", "a<more> b</more> c"],
    ["Works <more>since 9</more>.", "Works<more> since 9</more>."],
    ["<more>First.</more> Second.", "<more>First. </more>Second."],
    ["open <more>a and <swap to='b'>c", "open a and c"],
    [`<swap to='a "b" > \`c\`'>x</swap>`, '<swap to="a &#34;b&#34; &#62; &#96;c&#96;">x</swap>'],
    [
      'Next:\n<panel title="Next">\n- run **tests**\n</panel>\nAfter **bold**',
      'Next:\n\n<panel title="Next">\n\n- run **tests**\n\n</panel>\n\nAfter **bold**',
    ],
  ])("normalizes %j", (input, expected) => {
    expect(normalizeReplyTags(input)).toBe(expected);
  });
});

describe("dropPartialReplyTag", () => {
  it.each([
    ["Status <badge o", "Status "],
    ["passed</", "passed"],
    ["tail <", "tail "],
    ["Status <badge ok>PA", "Status <badge ok>PA"],
    ["a < b", "a < b"],
    ["code `x <ok`", "code `x <ok`"],
    ['Now <swap to="19 > 15 `min` a <b', "Now "],
    ['Now <swap to="19 > 15"', "Now "],
  ])("trims %j", (input, expected) => {
    expect(dropPartialReplyTag(input)).toBe(expected);
  });
});

const DETAIL_CASES: ReadonlyArray<readonly [source: string, short: string, long: string]> = [
  [
    "**The import works again since 09:40<more>, after 3 hours without updates</more>.**",
    "**The import works again since 09:40.**",
    "**The import works again since 09:40, after 3 hours without updates.**",
  ],
  [
    '- <swap to="The nightly import takes 19 minutes, up from 15">From 15 to 19 minutes now</swap>.',
    "- From 15 to 19 minutes now.",
    "- The nightly import takes 19 minutes, up from 15.",
  ],
  // Spaces around hidden words.
  ["Up <more>again </more>since <more>09:40</more>.", "Up since.", "Up again since 09:40."],
  ["T <more>a</more> <more>b</more>, c", "T, c", "T a b, c"],
  ["**Bold <more>x</more>** and A<more> x </more>B", "**Bold** and A B", "**Bold x** and A x B"],
  ["<more>First.</more> Second.", "Second.", "First. Second."],
  ["One\n<more>Two</more>\nThree", "One\nThree", "One\nTwo\nThree"],
  ["**<more>x</more>** y", "y", "**x** y"],
  // Lists.
  ["- a\n- <more>x</more>\n- c", "- a\n- c", "- a\n- x\n- c"],
  ["- a\n<more>- x\n- y</more>\n- c", "- a\n- c", "- a\n- x\n- y\n- c"],
  ["- a\n  - <more>x</more>\n- c", "- a\n- c", "- a\n  - x\n- c"],
  ["- [ ] <more>x</more>\n- [ ] y", "- [ ] y", "- [ ] x\n- [ ] y"],
  ["1. a\n2. <more>x</more>\n3. c\n4. d", "1. a\n2. c\n3. d", "1. a\n2. x\n3. c\n4. d"],
  ["1. <more>x</more>\n2. b\n3. c", "1. b\n2. c", "1. x\n2. b\n3. c"],
  [
    "1. a\n2. <more>x</more>\n3. c\n\nThen:\n\n1. d\n2. e",
    "1. a\n2. c\n\nThen:\n\n1. d\n2. e",
    "1. a\n2. x\n3. c\n\nThen:\n\n1. d\n2. e",
  ],
  ["3. a <more>x</more>\n5. b", "3. a\n5. b", "3. a x\n5. b"],
  ["- a\n\n<more>\n\n- x\n- y\n\n</more>\n\n- c", "- a\n- c", "- a\n- x\n- y\n- c"],
  ["<more>\n1. x\n</more>\n2. b", "1. b", "1. x\n2. b"],
  ["- a\n\n  <more>\n\n  x\n\n  </more>\n- b", "- a\n- b", "- a\n\n  x\n- b"],
  // Blocks.
  [
    `Intro\n\n<more>\n\n- x\n\n${FENCE}sh\nls\n\n</more>\n${FENCE}\n\n</more>\n\nEnd`,
    "Intro\n\nEnd",
    `Intro\n\n- x\n\n${FENCE}sh\nls\n\n</more>\n${FENCE}\n\nEnd`,
  ],
  ["Intro\n<more>\nx\n</more>\nEnd", "Intro\n\nEnd", "Intro\n\nx\n\nEnd"],
  ["Text <more>x.\n\ny.</more>\n\nEnd", "Text\n\nEnd", "Text x.\n\ny.\n\nEnd"],
  ["> a\n>\n> <more>\n> x\n> </more>\n>\n> c", "> a\n>\n> c", "> a\n>\n> x\n>\n> c"],
  ["A\n\n## <more>Proof</more>\n\n<more>\n\nx\n\n</more>", "A", "A\n\n## Proof\n\nx"],
  // Code, other tags and closers.
  ["Use `<more>` and `</more>`", "Use `<more>` and `</more>`", "Use `<more>` and `</more>`"],
  [
    `${FENCE}\n<more>x</more>\n${FENCE}`,
    `${FENCE}\n<more>x</more>\n${FENCE}`,
    `${FENCE}\n<more>x</more>\n${FENCE}`,
  ],
  ["a <more>see `x </more>` now</more> b", "a b", "a see `x </more>` now b"],
  ["a <more>b</> <ok>c</>", "a <ok>c</>", "a b <ok>c</>"],
  ["a <more><warn>x</warn></more>", "a", "a <warn>x</warn>"],
  ["a <more>b </ok>c</more> d", "a d", "a b </ok>c d"],
  // The long words are plain text.
  ['<swap to="say &quot;hi&quot; > a">x</swap>', "x", 'say "hi" > a'],
  [
    '<swap to="1. *x* a_b `c` &lt;ok&gt; &amp;lt; [z](u)">x</swap>',
    "x",
    "1\\. \\*x\\* a_b \\`c\\` &lt;ok> &amp;lt; \\[z](u)",
  ],
  // Tags without a partner lose nothing.
  ["a <more>b\n\nc", "a b\n\nc", "a b\n\nc"],
  ['It works<swap to=" since 09:40"></swap>.', "It works.", "It works since 09:40."],
  ['**It<swap to=" now"></swap>** <swap to=" a ">b</swap>c', "**It** bc", "**It now** a c"],
  ['**Safe:**<swap to=" y"> z</swap>', "**Safe:** z", "**Safe:** y"],
  ['a <swap to="b">c', "a c", "a c"],
  ["a</more> b</swap>", "a b", "a b"],
  ['a <swap to="b', 'a <swap to="b', 'a <swap to="b'],
  // An empty reply would be worse than a long one.
  ["<more>x</more>", "x", "x"],
];

describe("cutReplyDetail", () => {
  it.each(DETAIL_CASES)("reads %j", (source, short, long) => {
    expect(cutReplyDetail(source, "short")).toBe(short);
    expect(cutReplyDetail(source, "long")).toBe(long);
  });

  it.each([
    ["Up <more>hidden words", "Up", "Up hidden words"],
    ["Up <more>hidden</mor", "Up", "Up hidden"],
    ['Took <swap to="19 `min` > 15', "Took ", "Took "],
    ['Took <swap to="19 minutes">19 m', "Took 19 m", "Took 19 minutes"],
    ["- a\n- <more>hidden", "- a", "- a\n- hidden"],
  ])("streams %j", (source, short, long) => {
    expect(cutReplyDetail(source, "short", { streaming: true })).toBe(short);
    expect(cutReplyDetail(source, "long", { streaming: true })).toBe(long);
  });

  it("never shows a hidden word or a tag while a reply arrives", () => {
    const reply = [
      "**Works since 09:40<more>, HIDDEN `HIDDEN` 3 hours</more>.**",
      '- <swap to="HIDDEN 19 > 15 `HIDDEN` a <b">From 15 to 19</swap>.',
      "- <more>HIDDEN</>\n\n<more>\n\n- HIDDEN\n\n```sh\nHIDDEN\n```\n\n</more>\n\nEnd.",
    ].join("\n");
    for (let end = 0; end <= reply.length; end += 1) {
      expect(cutReplyDetail(reply.slice(0, end), "short", { streaming: true })).not.toMatch(/HI|</);
    }
  });
});

describe("hasReplyDetail", () => {
  it.each([
    [`a <more>${"b".repeat(81)}</more>`, true],
    [`<swap to="${"b".repeat(82)}">a</>`, true],
    // A button for a few words more is not worth a click.
    [`a <more>${"b".repeat(79)}</more>`, false],
    ["a <more>b", false],
    ["`<more>b</more>`", false],
    ["a <ok>b</ok>", false],
  ])("reads %j", (source, expected) => {
    expect(hasReplyDetail(source)).toBe(expected);
  });
});

describe("foldReplyDetail", () => {
  const fold = (long: string) =>
    `<details>\n<summary>Show more context</summary>\n\n${long}\n\n</details>`;

  const x = "x".repeat(90);

  it.each([
    ["Plain <ok>x</ok>\n\n## Options\n1. A\n", "Plain <ok>x</ok>\n\n## Options\n1. A\n"],
    [`Up<more>, ${x}</more>.`, `Up.\n\n${fold(`Up, ${x}.`)}`],
    [
      `Up<more>, ${x}</more>.\n\n## Options\n\n1. A\n2. B`,
      `Up.\n\n${fold(`Up, ${x}.`)}\n\n## Options\n\n1. A\n2. B`,
    ],
    [
      `Up.\n\n## Options\n\n1. A<more>, ${x}</more>`,
      `Up.\n\n${fold(`Up.\n\n## Options\n\n1. A, ${x}`)}\n\n## Options\n\n1. A`,
    ],
    [
      `Up<more>, ${x}</more>.\n\n${FENCE}\n## Options\n${FENCE}`,
      `Up.\n\n${FENCE}\n## Options\n${FENCE}\n\n${fold(`Up, ${x}.\n\n${FENCE}\n## Options\n${FENCE}`)}`,
    ],
    // The phone gets the few words more in the text itself.
    ["Up<more>, x</more>.", "Up, x."],
  ])("folds %j", (source, expected) => {
    expect(foldReplyDetail(source)).toBe(expected);
  });
});

describe("rehypeReplyTags", () => {
  const processor = unified()
    .use(remarkParse)
    .use(CHAT_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(CHAT_MARKDOWN_REHYPE_PLUGINS);
  const treeOf = (markdown: string) =>
    processor.runSync(processor.parse(normalizeReplyTags(markdown))) as Root;
  /** Removes line breaks between blocks, which show nothing. */
  const html = (tree: Root) =>
    toHtml(tree)
      .replace(/\s+/g, " ")
      .replace(
        / ?(<\/?(?:p|li|ul|ol|h2|pre|blockquote|div|table|thead|tbody|tr|th|td)\b[^>]*>) ?/g,
        "$1",
      )
      .trim();

  /** The tree as CSS shows it: one part hidden, the wrappers without a look of their own. */
  function shown(tree: Root, view: "short" | "long"): Root {
    const visit = (node: Nodes): Nodes[] => {
      if (node.type !== "element") return [node];
      const { dataReplyTag, dataReplyPart, dataReplyOnlyMore, ...properties } = node.properties;
      const isMore = dataReplyTag === "more" || dataReplyOnlyMore !== undefined;
      if ((view === "short" && isMore) || (dataReplyPart && dataReplyPart !== view)) return [];
      const children = node.children.flatMap(visit) as Element["children"];
      return dataReplyTag === "more" || dataReplyTag === "swap" || dataReplyPart
        ? children
        : [{ ...node, properties: { ...properties, dataReplyTag }, children }];
    };
    return { ...tree, children: tree.children.flatMap(visit) as Root["children"] };
  }

  it.each([
    ["a <more>b</more> c", '<p>a<span data-reply-tag="more"> b</span> c</p>'],
    [
      '<swap to="l &amp; *m*">s</swap>',
      '<p><span data-reply-tag="swap"><span data-reply-part="short">s</span><span data-reply-part="long">l &#x26; *m*</span></span></p>',
    ],
    [
      "a\n\n<more>\n\nb\n\nc\n\n</more>",
      '<p>a</p><div data-reply-tag="more"><p>b</p><p>c</p></div>',
    ],
    [
      "- a\n- <more>b</more>",
      '<ul><li>a</li><li data-reply-only-more=""><span data-reply-tag="more">b</span></li></ul>',
    ],
    [
      "- a\n\n<more>\n\n- b\n\n</more>\n\n- c",
      '<ul><li>a</li><li data-reply-only-more=""><span data-reply-tag="more">b</span></li><li>c</li></ul>',
    ],
    ["`<more>`", '<p><code data-inline-code="">&#x3C;more></code></p>'],
  ])("maps %j", (source, expected) => {
    expect(html(treeOf(source))).toBe(expected);
  });

  it.each([
    ...DETAIL_CASES.map(([source]) => source).filter(
      (source) =>
        // Blank lines inside an item give its list paragraphs, which only one view can have.
        !source.startsWith("- a\n\n  <more>") &&
        // An emptied emphasis stays as an element without words.
        !source.startsWith("**<more>") &&
        source !== "<more>x</more>",
    ),
    "- a\n\n- b\n\n<more>\n\n- x\n\n</more>\n\n- c",
    "1. a\n\n<more>\n\n2. x\n3. y\n\n</more>\n\n4. d",
    "- <more>x\n- y</more>\n- c",
    "Text <more>x.\n\ny.\n\nz</more> end.",
    "- a\n\n<more>\n\n- x\n\nBetween\n\n- y\n\n</more>\n\nEnd",
    '| a |\n|-|\n| 1 <more>x</more> <swap to="p|q">s</swap> |',
  ])("shows each view of %j as its own Markdown would", (source) => {
    const tree = treeOf(source);
    for (const view of ["short", "long"] as const) {
      expect(html(shown(tree, view))).toBe(html(shown(treeOf(cutReplyDetail(source, view)), view)));
    }
  });
});
