import { describe, expect, it } from "vite-plus/test";

import {
  agentReportAsksUser,
  agentReportWaitsOnWork,
  compareInboxList,
  compareInboxQueue,
  INBOX_AGENT_BRIEF,
  inboxBriefMessage,
  inboxOptionReply,
  inboxScore,
  parseAgentReport,
  splitReportStatus,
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

describe("parseAgentReport", () => {
  it.each([
    ["**Decide: push it?**", "decide", "Push it?"],
    ["**FYI: nothing changed.**", "fyi", "Nothing changed."],
    ["**Done with the sidebar.**", null, "Done with the sidebar."],
    ["**Decided: x**", null, "Decided: x"],
  ])("reads the status of %j", (input, status, headline) => {
    const report = parseAgentReport(input);
    expect(report.status).toBe(status);
    expect(report.headline).toBe(headline);
  });

  it("reads fields, details and costs", () => {
    const report = parseAgentReport(
      "**Decide: go?**\n\nDid: merged.\nFound: a release.\nRisk: no undo.\n\n---\n\nMore here.\n\n## Options\n1. Push now — cannot undo (recommended)\n2. Keep it",
    );
    expect(report.fields.map((field) => field.label)).toEqual(["Did", "Found", "Risk"]);
    expect(report.details).toBe("More here.");
    expect(report.body).toBe("");
    expect(report.options[0]).toMatchObject({
      text: "Push now",
      cost: "cannot undo",
      recommended: true,
    });
    expect(report.options[1]).toMatchObject({ text: "Keep it", cost: null });
    expect(inboxOptionReply(report.options[0]!)).toBe("Option 1: Push now");
  });

  it("keeps an old report and a fenced rule intact", () => {
    const body = "Plain text.\n\n```\n---\n```\n\nTail.";
    const report = parseAgentReport(`**Tests pass.**\n\n${body}`);
    expect(report).toMatchObject({ status: null, fields: [], details: null, body });
  });

  it.each([
    [
      "the question that ends the words before the options",
      '<panel color="info">\n\nOne **website** is dead.\n\nIt <warn>turns red</warn> soon.\n\n**Email `them`?**\n\n1. Yes (recommended)\n2. No\n\n</panel>',
      {
        lines: ["One **website** is dead.", "It <warn>turns red</warn> soon."],
        question: "Email them?",
      },
    ],
    ["a question alone", "**Go on?**\n1. Yes", { lines: [], question: "Go on?" }],
    ["no question among the words", "Pick one.\n1. Yes", null],
    ["no words", "1. Yes\n\n**Really?**", null],
    ["no options", "**Go on?**", null],
  ])("reads %s", (_name, section, ask) => {
    const report = parseAgentReport(`**A > B**\n\n---\n\nBody.\n\n## Options\n${section}`);
    expect(report.ask).toEqual(ask);
    expect(report.body).toBe("---\n\nBody.");
  });

  it("reads only the labels that start the body", () => {
    const report = parseAgentReport("**Done: x**\n\nDid: a.\nPlain line.\nRisk: late.");
    expect(report.fields).toEqual([{ label: "Did", text: "a." }]);
    expect(report.body).toBe("Plain line.\nRisk: late.");
  });

  it("splits details at the first rule outside a fence", () => {
    const report = parseAgentReport("**Done: x**\n\n```\n---\n```\n\n---\n\nOne.\n\n---\n\nTwo.");
    expect(report.body).toBe("```\n---\n```");
    expect(report.details).toBe("One.\n\n---\n\nTwo.");
  });

  it("cuts the pill off line one, reads the decided list, and keeps text after it in the body", () => {
    const report = parseAgentReport(
      [
        "**Decide: add a 2-second wait to `retry`?** <sure proven>3 of 3 runs</sure>",
        "",
        "- **Cause:** retries are too fast",
        "",
        "## Decided myself",
        "- ~~new library~~ → existing helper",
        "",
        "Also, the cache is stale.",
        "",
        "## Options",
        "1. Add the wait everywhere (recommended): about 10 min",
        "2. Commit the README change and merge it into master in the main checkout (recommended), without a push",
        "3. Change the wording first: tell me what to edit",
        "4. Fix `a: b` now",
      ].join("\n"),
    );
    expect(report).toMatchObject({
      status: "decide",
      headline: "Add a 2-second wait to retry?",
      headlineReliability: "<sure proven>3 of 3 runs</sure>",
      decided: ["~~new library~~ → existing helper"],
      body: "- **Cause:** retries are too fast\n\n\nAlso, the cache is stale.",
    });
    expect(report.options).toEqual([
      { number: 1, text: "Add the wait everywhere", cost: "about 10 min", recommended: true },
      {
        number: 2,
        text: "Commit the README change and merge it into master in the main checkout, without a push",
        cost: null,
        recommended: true,
      },
      {
        number: 3,
        text: "Change the wording first",
        cost: "tell me what to edit",
        recommended: false,
      },
      { number: 4, text: "Fix `a: b` now", cost: null, recommended: false },
    ]);
  });

  it.each([
    ["**Done: tests pass.** <sure proven>vp test</sure>.", "<sure proven>vp test</sure>"],
    [
      "**Done: tests pass.** <sure proven>vp <ok>test</ok></sure>",
      "<sure proven>vp <ok>test</ok></sure>",
    ],
    ["**Done: tests pass.** <sure proven>p < 0.05</sure>", "<sure proven>p < 0.05</sure>"],
    ["**Done: tests pass. <sure proven>vp test</sure>**", "<sure proven>vp test</sure>"],
    ["**Done: tests pass. <sure proven>vp test</>**", "<sure proven>vp test</>"],
  ])("keeps the headline and status when line one is %j", (lineOne, pill) => {
    const markdown = `${lineOne}\n\nMore.`;
    expect(parseAgentReport(markdown)).toMatchObject({
      status: "done",
      headline: "Tests pass.",
      headlineReliability: pill,
    });
    expect(summarizeAgentReport(markdown).headline).toBe("Done: tests pass.");
  });

  it("reads the short view", () => {
    const report = parseAgentReport(
      [
        "**Done: the import works<more>, after 3 hours</more>.** <sure proven>vp test</sure>",
        "",
        "- <more>**Proof:** 12 files</more>",
        '- **Time:** <swap to="19 minutes, up from 15">15 to 19 minutes</swap>',
        "",
        "## Options",
        "1. Merge it<more> to main</more> (recommended)",
        "2. <more>Hidden</more>",
        "3. Wait",
      ].join("\n"),
    );
    expect(report).toMatchObject({
      headline: "The import works.",
      body: "- **Time:** 15 to 19 minutes",
    });
    expect(report.options.map((option) => option.text)).toEqual(["Merge it", "Wait"]);
  });

  it("gives a report without a status word today's result", () => {
    const body = "Did: a.\n\n---\n\nTail.";
    const report = parseAgentReport(
      `**Tests pass.**\n\n${body}\n\n## Options\n1. Fix it — then test`,
    );
    expect(report).toMatchObject({ status: null, fields: [], details: null, body });
    expect(report.options[0]).toMatchObject({ text: "Fix it — then test", cost: null });
  });
});

describe("splitReportStatus", () => {
  it.each([
    ["Decide: push it?", "decide", "Push it?"],
    ["Blocked: no key.", "blocked", "No key."],
    ["Done: `vp test` passes.", "done", "`vp test` passes."],
    ["FYI: Already capital.", "fyi", "Already capital."],
    ["Done: écrit.", "done", "Écrit."],
    ["done: lower case", null, "done: lower case"],
    ["Done", null, "Done"],
    ["Done:", null, "Done:"],
  ])("splits %j", (headline, status, text) => {
    expect(splitReportStatus(headline)).toEqual({ status, text });
  });
});

describe("summarizeAgentReport", () => {
  it("keeps the status word in the stored headline", () => {
    expect(summarizeAgentReport("**Decide: push it?**\n\nDid: merged.")).toEqual({
      headline: "Decide: push it?",
      line: "Decide: push it?",
    });
  });

  it("keeps the bold headline when a pill follows it", () => {
    expect(
      summarizeAgentReport("**Done: tests pass.** <sure proven>vp test</sure>\nMore.").headline,
    ).toBe("Done: tests pass.");
  });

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

  it("leaves hidden text out, also when the source is cut inside it", () => {
    expect(summarizeAgentReport("**Done: up<more>, x</more>.**").headline).toBe("Done: up.");
    expect(summarizeAgentReport("<more>\n\nBackground text").line).toBe("");
    expect(summarizeAgentReport("Up since 9 <more>after a long").line).toBe("Up since 9");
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

describe("agentReportAsksUser", () => {
  it.each([
    [
      "an options list",
      "**Decide: push now?**\n\nTests pass.\n\n## Options\n1. Push (recommended)\n2. Wait",
      true,
    ],
    ["a last line that asks", "I fixed the parser.\n\nShould I also update the docs?", true],
    ["a bold question in a list", "Two ways:\n\n- **Run the backfill tonight?**", true],
    ["a question in parentheses", "Ready to merge (want me to land it?)", true],
    ["a question before a pill", "Done.\n\nShall I ship it? <sure proven>tests pass</sure>", true],
    ["a question only inside a pill", "Fixed it. <sure proven>was it the cache?</sure>", false],
    ["a statement after a question", "Was it the cache? Yes, it was.\n\nFixed and tested.", false],
    ["a question inside a trailing code block", "Run this:\n\n```sh\necho 'ok?'\n```", false],
    ["a question above a trailing code block", "Run this one?\n\n```sh\npnpm test\n```", true],
    ["a trailing heading after the question", "Merge it?\n\n## Notes", true],
    ["a tail cut mid-sentence", "ate the rows.\n\nAll 200 rows match. Done.", false],
    ["a question above hidden text", "Ship it?\n\n<more>\n\nAll green.\n\n</more>", true],
    ["a tail cut inside hidden text", "was it the cache?\n\n</more>", false],
    ["a visible question after a cut hidden text", "the cache.</more>\n\nShip it?", true],
    ["an empty reply", "", false],
  ])("reads %s", (_name, markdown, expected) => {
    expect(agentReportAsksUser(markdown)).toBe(expected);
  });
});

describe("agentReportWaitsOnWork", () => {
  it.each([
    [
      "an agent wait line",
      "Started the build.\n\n⏳ **WAITING ON 1 OF 1 AGENTS** ⬜⬜ 0% · ⏳ build",
      true,
    ],
    [
      "a shell wait line",
      "⏳ **ALL 4 AGENTS BACK** 🟩 100%\n🐚 **1 SHELL RUNNING** ⬜ 0% · ⏳ check",
      true,
    ],
    ["a wait line above the end", "⏳ **WAITING ON 1 AGENT**\n\nDone, all merged.", false],
    ["an hourglass inside a line", "Built it ⏳ then merged.", false],
    ["an empty reply", "", false],
  ])("reads %s", (_name, markdown, expected) => {
    expect(agentReportWaitsOnWork(markdown)).toBe(expected);
  });
});

describe("inbox brief", () => {
  it("offers Merge it, never a push, and no Ship it", () => {
    expect(INBOX_AGENT_BRIEF).toContain("1. Merge it (recommended)");
    expect(INBOX_AGENT_BRIEF).toContain("never push");
    expect(INBOX_AGENT_BRIEF).not.toContain("Ship it");
  });

  it("asks less, drops the field labels, and its examples parse into a card", () => {
    expect(INBOX_AGENT_BRIEF).toContain("Ask less.");
    expect(INBOX_AGENT_BRIEF).not.toMatch(/"Did:" for|no bullets/i);

    const example = (from: string, to: string) => {
      const start = INBOX_AGENT_BRIEF.indexOf(from);
      return INBOX_AGENT_BRIEF.slice(start, INBOX_AGENT_BRIEF.indexOf(to, start)).trim();
    };
    const report = parseAgentReport(
      [
        example("**Decide: draft the plan for the API retry fix now?** <sure", '"'),
        "- **Cause:** the retry fires before the server is up.",
        example("## Decided myself", "\n\n- End"),
        example("## Options\n1. Add", "\n\nOffer"),
      ].join("\n\n"),
    );
    expect(report.status).toBe("decide");
    expect(report.headlineReliability).not.toBeNull();
    expect(report.decided).toHaveLength(1);
    expect(report.options).toHaveLength(2);
    expect(report.options.every((option) => option.cost !== null)).toBe(true);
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
