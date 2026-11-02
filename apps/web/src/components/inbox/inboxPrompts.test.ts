import { describe, expect, it } from "vite-plus/test";

import { pickInboxPrompts } from "./inboxPrompts";

const user = (n: number) => ({
  id: `m${n}`,
  role: "user",
  text: `prompt ${n}`,
  createdAt: `2026-11-02T10:0${n}:00.000Z`,
});

describe("pickInboxPrompts", () => {
  it("keeps the first prompt and the four most recent, oldest first", () => {
    const history = pickInboxPrompts([1, 2, 3, 4, 5, 6, 7].map(user));
    expect(history.prompts.map((prompt) => [prompt.id, prompt.label])).toEqual([
      ["m1", "First prompt"],
      ["m4", "3 prompts before"],
      ["m5", "2 prompts before"],
      ["m6", "1 prompt before"],
      ["m7", "Latest"],
    ]);
    expect(history.skipped).toBe(2);
  });

  it("skips agent messages, workflow scripts and blank prompts", () => {
    const history = pickInboxPrompts([
      user(1),
      { ...user(2), role: "assistant" },
      { ...user(3), workflowScript: true },
      { ...user(4), text: "  " },
      user(5),
    ]);
    expect(history.prompts.map((prompt) => [prompt.id, prompt.label])).toEqual([
      ["m1", "First prompt"],
      ["m5", "Latest"],
    ]);
    expect(history.skipped).toBe(0);
  });

  it("labels a single prompt as the latest", () => {
    expect(pickInboxPrompts([user(1)]).prompts.map((prompt) => prompt.label)).toEqual(["Latest"]);
  });
});
