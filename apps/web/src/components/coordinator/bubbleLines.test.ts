import { describe, expect, it } from "vite-plus/test";

import { bubbleText, optionText } from "./bubbleLines";

describe("the lines of a question", () => {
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
    expect(bubbleText({ headline: "Rent it?", body, ask: null }).lines).toEqual(lines);
  });
});

describe("bubbleText", () => {
  const card = { headline: "Rent the server?", body: "One.\nTwo.", ask: null };

  it.each([
    ["shows the headline over the first lines", card, "Rent the server?", ["One.", "Two."]],
    [
      "shows the question that stands with the options",
      { ...card, ask: { lines: ["It is dead."], question: "Write them?" } },
      "Write them?",
      ["It is dead."],
    ],
    [
      "takes the answer in bold when line one only says where the work was",
      {
        ...card,
        headline: "SITE > OLD SHOP > DEAD",
        body: "---\n\n**The `shop` is <err>down</err>.** Since May.\n\n- Two.",
      },
      "The shop is down.",
      ["Since May.", "Two."],
    ],
    [
      "keeps such a line when nothing in bold follows",
      { ...card, headline: "SITE > DEAD", body: "---\n\nOne." },
      "SITE > DEAD",
      ["One."],
    ],
    [
      "does not take a comparison for such a line",
      { ...card, headline: "Is a > b?" },
      "Is a > b?",
      ["One.", "Two."],
    ],
    ["has no lines without a body", { ...card, body: null }, "Rent the server?", []],
  ])("%s", (_name, input, title, lines) => {
    expect(bubbleText(input)).toEqual({ title, lines });
  });
});

describe("optionText", () => {
  it.each([
    ["Rent it: It costs 40 € a month.", null, "Rent it", "It costs 40 € a month."],
    ["Yes — I write the email", null, "Yes", "I write the email"],
    ["Leave it out", null, "Leave it out", null],
    ["Yes: rent it", "40 € a month", "Yes: rent it", "40 € a month"],
    // Some agents fill the description with the same words.
    ["Six boxes", "Six boxes", "Six boxes", null],
    ["Open http://localhost:3000", null, "Open http://localhost:3000", null],
    ["Use `dev`: **Only** the new line goes in", null, "Use dev", "Only the new line goes in"],
  ])("%s", (label, description, name, line) => {
    expect(optionText({ label, description })).toEqual({ label: name, description: line });
  });
});
