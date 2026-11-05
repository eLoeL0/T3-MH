import { describe, expect, it } from "vite-plus/test";
import { dropPartialReplyTag, normalizeReplyTags, stripReplyTags } from "./replyTags.ts";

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
  ])("trims %j", (input, expected) => {
    expect(dropPartialReplyTag(input)).toBe(expected);
  });
});
