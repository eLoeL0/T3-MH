import { describe, expect, it } from "vite-plus/test";

import {
  careOf,
  type CheckReading,
  faultsMessage,
  goOnMessage,
  isFinished,
  judgeCheck,
} from "./coordinatorCheck.ts";

const file = (path: string, lines = 40) => ({ path, additions: lines, deletions: 0 });

const reading = (part: Partial<CheckReading> = {}): CheckReading => ({
  verdict: "good",
  summary: "The menu works on a laptop and on a phone.",
  proof: ["Opened the menu on a phone and pressed every button."],
  faults: [],
  pictures: [],
  ...part,
});

const fault = { what: "The last button is outside the screen.", how: "Open the menu at 390 px." };

describe("isFinished", () => {
  it.each([
    ["**Done: the menu is faster.**", true],
    ["**FYI: the menu was fast already.**", true],
    ["The menu is faster now.\n\n🏁", true],
    ["The menu is faster now.\n\n<badge ok>🏁</badge>\n", true],
    ["**Decide: keep the old menu?**\n\n1. Yes\n2. No", false],
    ["**Blocked: the server is down.**", false],
    ["I still look for the reason. The flag 🏁 comes when it works.", false],
    ["", false],
  ])("%j is %s", (message, expected) => {
    expect(isFinished(message)).toBe(expected);
  });
});

describe("careOf", () => {
  it.each([
    ["one changed word", [file("src/menu.tsx", 1)], "quick"],
    ["many words in a text", [file("docs/guide.md", 300)], "quick"],
    ["new code", [file("src/menu.tsx"), file("src/menu.css")], "normal"],
    ["many small changes", ["a", "b", "c", "d"].map((name) => file(`src/${name}.ts`, 1)), "normal"],
    ["one line of the sign-in", [file("src/auth/login.ts", 1)], "strict"],
    ["one line of a payment", [file("app/checkout/total.ts", 1)], "strict"],
    ["a change of the data", [file("db/migrations/012_orders.sql", 1)], "strict"],
    ["a word that only holds one of these", [file("src/author.ts")], "normal"],
  ] as const)("checks %s as %s needs", (_what, files, expected) => {
    expect(careOf(files)).toBe(expected);
  });
});

describe("judgeCheck", () => {
  it("takes good work only with a proof", () => {
    expect(judgeCheck(reading()).state).toBe("good");
    expect(judgeCheck(reading({ proof: [" "] })).state).toBe("unsure");
  });

  it("believes the faults more than the verdict", () => {
    expect(judgeCheck(reading({ faults: [fault] }))).toMatchObject({
      state: "faults",
      faults: [fault],
    });
    expect(judgeCheck(reading({ verdict: "faults" })).state).toBe("unsure");
    expect(judgeCheck(reading({ verdict: "unsure", faults: [fault] })).state).toBe("faults");
  });
});

it("sends all faults as one task, with how to see each", () => {
  const text = faultsMessage([fault, { what: "The title is missing.", how: "Open the page." }]);
  expect(text).toContain("found 2 faults");
  expect(text).toContain(`1. ${fault.what}\n   How to see it: ${fault.how}`);
  expect(text).toContain("2. The title is missing.");
});

it("names what is left when a session stops in the middle", () => {
  expect(goOnMessage(["Test the phone", "Write the guide"])).toContain(
    "- Test the phone\n- Write the guide",
  );
});
