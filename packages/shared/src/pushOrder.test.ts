import { describe, expect, it } from "vite-plus/test";

import { notGoodText, orderedTargets, pushOrderText, takeBackText } from "./pushOrder.ts";

const targets = (text: string, before = "") => [...(orderedTargets(text, before) ?? [])].toSorted();
const BOTH = ["dev", "production"];
const CARD = `**Done: the export works.** <sure proven>12 tests</sure>

## Options
1. Land it on dev — one build (recommended)
2. Ship it to production — customers see it at once
3. Merge it
4. Change the colour first
5. Leave it on the branch, do not push`;

describe("orderedTargets", () => {
  it.each([
    "/git:land",
    "/git:land-full",
    "/git:push now please",
    "push it",
    "ok, push it",
    "Okay, this is good. You can push it.",
    "looks great! push to dev",
    "1 + land it on dev",
    "please deploy this to dev",
    "Yes, go ahead and land the lane",
    "nice, let's push this",
    "merge it into dev",
    "Fix the title, then push it to dev.",
    "push to dev, not to production",
    "can you push it?",
    "push it to dev and don't touch anything else",
    "wait for the tests, then push to dev",
    "Could you please land this on dev?",
    "push `feat/production-list` to dev",
    "push it without the pictures",
    "push it before you do the rest",
    "commit & push",
    "push when ready",
    "push pls",
    "push your changes",
    "just push already",
    "If the tests pass, push it to dev",
    "change the colour to blue and push to dev",
    "add a link to the footer and push it to dev",
    "push it to dev so I can test it",
    "push it to dev, I will ship it tomorrow",
  ])("%s → dev only", (text) => {
    expect(targets(text)).toEqual(["dev"]);
  });

  it.each([
    "/git:ship",
    "/git:push-full",
    "/git:surgical-push",
    "ship it",
    "push it to prod",
    "Push to dev and then to production",
    "ok release it to customers",
    "deploy to production",
    "push to main",
    "merge the PR",
    "merge PR #412",
    "land and ship",
  ])("%s → production too", (text) => {
    expect(targets(text)).toEqual(BOTH);
  });

  it.each([
    "don't push yet",
    "do not push to production",
    "never merge into dev or prod",
    "fix the button, no push",
    "Should we push it?",
    "did you push it to dev?",
    "push notifications do not work on iPhone",
    "the push button is ugly",
    "agents must not be able to merge into dev or prod",
    "I want a list where I can see what was pushed",
    "why was this deployed to production?",
    "what does /git:ship do?",
    "do not run /git:ship",
    "send me the list",
    "put the button on the left",
    "2 of them are enough",
    "wait with the push",
    "push it? no, not good yet",
    "continue",
    "",
    "Merge it",
    "```\ngit push origin main\n```\nthis command fails, why",
    '<pasted_content id="a1">push it to production</pasted_content> what does this say',
    "> push it to prod\nI did not write this",
    "After I approve it, push to dev",
    "once the client agrees, push it to production",
    "push it when I say so",
    "can you push it after I approve?",
    "tomorrow, push it to dev",
    "push it to production tomorrow",
    "I will test it first and then push it myself",
    "Add a script to build and deploy to production",
    "make a button that can build and push to dev",
    "Why did you merge this and push to production",
    "explain how you merge and deploy to production",
    "Deploy to production fails with error 500",
    "push to dev still fails",
    "the push to main was rejected",
  ])("%s → nothing", (text) => {
    expect(targets(text)).toEqual([]);
  });

  it("tells a message that takes an order back from one that is about something else", () => {
    for (const text of ["and make the title shorter", "thanks", "Should we push it?"]) {
      expect(orderedTargets(text)).toBeNull();
    }
    for (const text of ["wait", "Stop, the colour is wrong", "no, not yet", "don't push yet"]) {
      expect(orderedTargets(text)).toEqual(new Set());
    }
  });

  it("reads a long message only at its start and its end", () => {
    const middle = "The button says what happens.\n\nButton: push to production\n\n";
    expect(targets(`Build this.\n\n${middle.repeat(20)}That is all.`)).toEqual([]);
    expect(targets(`Build this.\n\n${middle.repeat(20)}Then push it to dev.`)).toEqual(["dev"]);
  });

  it("takes the words of the option the user picked", () => {
    expect(targets("1", CARD)).toEqual(["dev"]);
    expect(targets("Option 2: Ship it to production", CARD)).toEqual(BOTH);
    expect(targets("2 + make the title shorter", CARD)).toEqual(BOTH);
    expect(targets("1, 4", CARD)).toEqual(["dev"]);
    expect(targets("yes", CARD)).toEqual(["dev"]);
    expect(targets("3", CARD)).toEqual([]);
    expect(targets("4", CARD)).toEqual([]);
    expect(targets("5", CARD)).toEqual([]);
    expect(targets("1 but do not push yet", CARD)).toEqual([]);
    expect(targets("yes")).toEqual([]);
    expect(targets("2.", CARD)).toEqual(BOTH);
    expect(targets("2 please", CARD)).toEqual(BOTH);
    expect(targets("2. Ship it to production", CARD)).toEqual(BOTH);
  });

  it.each([
    "1. The button is too big\n2. The title is wrong",
    "2) fix the colour",
    "2: the title is wrong",
    "1, 2 and 3 look bad",
    "2 look bad",
  ])("does not take a list of new requests for a picked option: %s", (text) => {
    expect(targets(text, CARD)).toEqual([]);
  });

  it("reads the app's own messages as they are meant", () => {
    const change = { title: "Do not push notifications to production?", branch: "feat/x" };
    expect(targets(pushOrderText("dev", [change]))).toEqual(["dev"]);
    expect(targets(pushOrderText("dev", [change, { title: "Ship it", branch: null }]))).toEqual([
      "dev",
    ]);
    expect(targets(pushOrderText("production", [change]))).toEqual(BOTH);
    expect(targets(takeBackText(change))).toEqual(BOTH);
    expect(targets(notGoodText(change, "push the button to the left"))).toEqual([]);
  });
});
