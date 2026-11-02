import { describe, expect, it } from "vite-plus/test";

import {
  compareInboxList,
  compareInboxQueue,
  INBOX_AGENT_BRIEF,
  inboxBriefMessage,
  inboxScore,
  summarizeAgentReport,
} from "./inbox.ts";

describe("inboxScore", () => {
  it("lets one project step outweigh any priority and treats no priority as medium", () => {
    const order = ["top", "side"];
    expect(inboxScore({ projectId: "top", priority: "low" }, order)).toBe(202);
    expect(inboxScore({ projectId: "side", priority: "urgent" }, order)).toBe(109);
    expect(inboxScore({ projectId: "unranked", priority: null }, order)).toBe(5);
  });
});

describe("inbox comparators", () => {
  const item = (score: number, at: number, urgent = false) => ({ score, at, urgent });

  it("lifts urgent, then ranks by score, then newest first in the list", () => {
    const rows = [item(200, 1), item(9, 2, true), item(200, 3), item(5, 9)];
    expect([...rows].sort(compareInboxList)).toEqual([
      item(9, 2, true),
      item(200, 3),
      item(200, 1),
      item(5, 9),
    ]);
  });

  it("lifts urgent, then ranks by score, then oldest filed first in the queue", () => {
    const rows = [item(200, 3), item(9, 2, true), item(200, 1)];
    expect([...rows].sort(compareInboxQueue)).toEqual([
      item(9, 2, true),
      item(200, 1),
      item(200, 3),
    ]);
  });
});

describe("summarizeAgentReport", () => {
  it("drops reply tags from the headline", () => {
    expect(summarizeAgentReport("**<ok>Done</ok>: all green.**\n\nMore.").headline).toBe(
      "Done: all green.",
    );
  });

  it("uses the bold headline as the line", () => {
    expect(
      summarizeAgentReport("**Snooze survives a restart now**\n\nMoved snooze into the store."),
    ).toEqual({
      headline: "Snooze survives a restart now",
      line: "Snooze survives a restart now",
    });
  });

  it("report without bold headline", () => {
    expect(
      summarizeAgentReport(
        "I added `clamp` next to `sum`. The tests pass.\n\n## Options\n1. Merge it (recommended)",
      ),
    ).toEqual({ headline: null, line: "I added clamp next to sum." });
  });

  it("summaryLine strips markdown", () => {
    const { line } = summarizeAgentReport(
      [
        "```ts",
        "const total = sum(1, 2);",
        "```",
        "# Heading",
        "| a | b |",
        "|---|---|",
        "- The **parser** now reads `clamp` and _keeps_ [the docs](https://x.dev). More.",
      ].join("\n"),
    );
    expect(line).toBe("The parser now reads clamp and keeps the docs.");
    expect(line).not.toMatch(/[`#*]/);
  });

  it("cuts a long sentence at a word end with an ellipsis", () => {
    const { line } = summarizeAgentReport(`${"word ".repeat(60)}end.`);
    expect(line.length).toBeLessThanOrEqual(112);
    expect(line.endsWith("word…")).toBe(true);
  });

  it("cuts a long headline to 112 characters", () => {
    const { headline, line } = summarizeAgentReport(`**${"word ".repeat(40)}end**`);
    expect(headline!.length).toBeLessThanOrEqual(112);
    expect(headline!.endsWith("…")).toBe(true);
    expect(line).toBe(headline);
  });

  it("returns an empty line for an empty body", () => {
    expect(summarizeAgentReport("")).toEqual({ headline: null, line: "" });
  });
});

describe("inbox brief", () => {
  it("offers Merge it, never a push, and no Ship it", () => {
    expect(INBOX_AGENT_BRIEF).toContain("1. Merge it (recommended)");
    expect(INBOX_AGENT_BRIEF).toContain("never push");
    expect(INBOX_AGENT_BRIEF).not.toContain("Ship it");
  });

  it("names the base branch only when it is known", () => {
    const instructions = (message: ReturnType<typeof inboxBriefMessage>) =>
      JSON.stringify(message.context);
    expect(instructions(inboxBriefMessage("x", { baseBranch: "dev" }))).toContain(
      "Your worktree was made from `dev`.",
    );
    expect(instructions(inboxBriefMessage("x"))).not.toContain("Your worktree was made from");
    expect(inboxBriefMessage("x", { baseBranch: null })).toEqual(inboxBriefMessage("x"));
  });
});
