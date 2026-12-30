import { describe, expect, it } from "vite-plus/test";

import { bubbleLines } from "./bubbleLines";

describe("bubbleLines", () => {
  it.each([
    [
      "leaves out the marks of a list and everything that is no sentence",
      '---\n\n## Found\n- **Old:** 21 sites.\n> Four block us.\n\n| a | b |\n|---|---|\n![shot](a.png)\n<panel title="x">\n```\ncode\n```\n1. Last one.',
      ["**Old:** 21 sites.", "Four block us.", "Last one."],
    ],
    ["keeps the first three", "One.\nTwo.\nThree.\nFour.", ["One.", "Two.", "Three."]],
    [
      "never cuts the question that ends the message",
      "One.\nTwo.\nThree.\n**Rent the server?**",
      ["One.", "Two.", "**Rent the server?**"],
    ],
    ["has nothing to show without words", "---\n\n```\ncode\n```", []],
  ])("%s", (_name, body, lines) => {
    expect(bubbleLines(body)).toEqual(lines);
  });
});
