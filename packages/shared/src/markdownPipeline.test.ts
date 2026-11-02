import { expect, it } from "vite-plus/test";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { CHAT_MARKDOWN_REHYPE_PLUGINS, CHAT_MARKDOWN_REMARK_PLUGINS } from "./markdownPipeline.ts";

it("preserves in-app thread links through the shared Markdown sanitizer", () => {
  const processor = unified()
    .use(remarkParse)
    .use(CHAT_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(CHAT_MARKDOWN_REHYPE_PLUGINS);
  const tree = processor.runSync(
    processor.parse(
      '[Open thread](t3-thread://v1/thread)\n\n<t3-thread://v2/environment/thread:a%3A1>\n\n<a href="javascript:alert(1)">Unsafe</a>',
    ),
  );
  expect(tree.children[0]).toMatchObject({
    tagName: "p",
    children: [
      {
        tagName: "a",
        properties: { href: "t3-thread://v1/thread" },
        children: [{ type: "text", value: "Open thread" }],
      },
    ],
  });
  expect(tree.children[2]).toMatchObject({
    tagName: "p",
    children: [
      {
        tagName: "a",
        properties: { href: "t3-thread://v2/environment/thread:a%3A1" },
        children: [{ type: "text", value: "t3-thread://v2/environment/thread:a%3A1" }],
      },
    ],
  });
  expect(JSON.stringify(tree)).not.toContain("javascript:");
});

it("keeps backslashes that CommonMark would read as escapes in prose Windows paths", () => {
  const processor = unified()
    .use(remarkParse)
    .use(CHAT_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(CHAT_MARKDOWN_REHYPE_PLUGINS);
  type Node = { type: string; value?: string; tagName?: string; children?: Node[] };
  const text = (node: Node): string =>
    node.type === "text"
      ? (node.value ?? "")
      : node.tagName === "code"
        ? `<code>${(node.children ?? []).map(text).join("")}</code>`
        : (node.children ?? []).map(text).join("");
  const render = (markdown: string) => text(processor.runSync(processor.parse(markdown)) as Node);

  expect(
    render(String.raw`Saved to C:\Users\me\.t3\_build and (C:\.scratch) and C:/work\.config.`),
  ).toBe(String.raw`Saved to C:\Users\me\.t3\_build and (C:\.scratch) and C:/work\.config.`);
  expect(render(String.raw`Escaped C:\\Users\\me`)).toBe(String.raw`Escaped C:\\Users\\me`);
  expect(render(String.raw`See C:\x and \*this\* and Note:\*that\*.`)).toBe(
    String.raw`See C:\x and *this* and Note:*that*.`,
  );
  expect(render(String.raw`${"`"}C:\me\.t3${"`"} and C:\me\.t3`)).toBe(
    String.raw`<code>C:\me\.t3</code> and C:\me\.t3`,
  );
});

it("keeps an image on its own line under a label but leaves inline images inline", () => {
  const processor = unified()
    .use(remarkParse)
    .use(CHAT_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(CHAT_MARKDOWN_REHYPE_PLUGINS);
  type Node = { type: string; value?: string; tagName?: string; children?: Node[] };
  const shape = (node: Node): string =>
    node.type === "text"
      ? (node.value ?? "")
      : node.tagName === "br" || node.tagName === "img"
        ? `<${node.tagName}>`
        : (node.children ?? []).map(shape).join("");
  const render = (markdown: string) => shape(processor.runSync(processor.parse(markdown)) as Node);

  expect(
    render("**Palette**\n![Palette](/tmp/palette.png)\n**Hero** (dark)\n![Hero](/tmp/hero.png)"),
  ).toBe("Palette<br>\n<img><br>\nHero (dark)<br>\n<img>");
  expect(render("Built [![CI](/ci.svg)](/ci)\nand wrapped")).toBe("Built <img>\nand wrapped");
  expect(render("Hard-wrapped\nprose")).toBe("Hard-wrapped\nprose");
});

type ReplyTagHastNode = {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: ReplyTagHastNode[];
};

function replyTagElements(markdown: string) {
  const processor = unified()
    .use(remarkParse)
    .use(CHAT_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(CHAT_MARKDOWN_REHYPE_PLUGINS);
  const tree = processor.runSync(processor.parse(markdown)) as ReplyTagHastNode;
  const found: Array<{
    tagName: string | undefined;
    properties: Record<string, unknown> | undefined;
    text: string;
    children: ReplyTagHastNode[] | undefined;
  }> = [];
  const text = (node: ReplyTagHastNode): string =>
    node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(text).join("");
  const visit = (node: ReplyTagHastNode) => {
    if (node.type === "element" && node.properties?.dataReplyTag !== undefined) {
      found.push({
        tagName: node.tagName,
        properties: node.properties,
        text: text(node).trim(),
        children: node.children,
      });
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  return found;
}

it("maps reply tags to styled elements the sanitizer keeps", () => {
  expect(replyTagElements("<ok>a</ok> <badge ok>PASS</badge> <badge>x</badge>")).toMatchObject([
    { tagName: "span", properties: { dataReplyTag: "color", dataReplyColor: "ok" }, text: "a" },
    { tagName: "span", properties: { dataReplyTag: "badge", dataReplyColor: "ok" }, text: "PASS" },
    {
      tagName: "span",
      properties: { dataReplyTag: "badge", dataReplyColor: "accent" },
      text: "x",
    },
  ]);
  expect(replyTagElements('<t color="#f00" bold italic>x</t> <Text c2>y</Text>')).toMatchObject([
    { tagName: "span", properties: { dataReplyTag: "t", dataReplyStyles: "bold italic" } },
    { tagName: "span", properties: { dataReplyTag: "t", dataReplyColor: "c2" }, text: "y" },
  ]);
  expect(replyTagElements('<t color="#f00" bold>x</t>')[0]?.properties).not.toHaveProperty(
    "dataReplyColor",
  );
  expect(replyTagElements("<grad>Title</grad> <hl>key</hl>")).toMatchObject([
    { tagName: "span", properties: { dataReplyTag: "grad" }, text: "Title" },
    { tagName: "span", properties: { dataReplyTag: "hl" }, text: "key" },
  ]);
});

it("maps a panel around Markdown to a titled block", () => {
  const [panel] = replyTagElements('<panel title="Next" color="c3">\n\n**hi**\n\n</panel>');
  expect(panel).toMatchObject({
    tagName: "div",
    properties: { dataReplyTag: "panel", dataReplyColor: "c3", dataReplyTitle: "Next" },
    text: "hi",
  });
  expect(JSON.stringify(panel)).toContain('"tagName":"strong"');
});
