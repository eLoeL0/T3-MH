import { describe, expect, it } from "vite-plus/test";

import { readCommand, strictOutcome, type StrictReading } from "./coordinatorStrict.ts";

const FOLDER = "/work/shop";

describe("readCommand", () => {
  it.each([
    ["rm /work/shop/tmp/a.png", { type: "delete", paths: ["/work/shop/tmp/a.png"] }],
    [
      "rm -rf /work/shop/dist /work/shop/coverage",
      { type: "delete", paths: ["/work/shop/dist", "/work/shop/coverage"] },
    ],
    ["  kill 48211  ", { type: "stop", pid: 48_211 }],
    ["kill -TERM 48211", { type: "stop", pid: 48_211 }],
  ])("reads all of %s", (command, expected) => {
    expect(readCommand(command, FOLDER)).toEqual(expected);
  });

  it.each([
    ["a second command", "rm -rf /work/shop/dist && rm -rf /work/shop/data"],
    ["a second line", "rm -rf /work/shop/dist\nrm -rf /work/shop/data"],
    ["a variable", "rm -rf /work/shop/$NAME"],
    ["a pattern", "rm -rf /work/shop/*"],
    ["a pattern of names", "rm -rf /work/shop/{dist,data}"],
    ["a command inside", "rm -rf /work/shop/`cat list`"],
    ["quotes", 'rm -rf "/work/shop/my files"'],
    ["a name that is not full", "rm -rf dist"],
    ["a home folder", "rm -rf ~/shop/dist"],
    ["a step out of the folder", "rm -rf /work/shop/../data"],
    ["another project", "rm -rf /work/other/dist"],
    ["a neighbour with the same start", "rm -rf /work/shop-data"],
    ["the project itself", "rm -rf /work/shop/"],
    ["the history of the project", "rm -rf /work/shop/.git"],
    ["the history of a part", "rm -rf /work/shop/lib/.git/objects"],
    ["one path outside among good ones", "rm -rf /work/shop/dist /etc/hosts"],
    ["an unknown switch", "rm --no-preserve-root /work/shop/dist"],
    ["nothing to delete", "rm -rf"],
    ["another command", "git push origin main"],
    ["a command that runs another", "sudo rm -rf /work/shop/dist"],
    ["every program", "kill -9 -1"],
    ["the first program", "kill 1"],
    ["a program by its name", "pkill node"],
    ["two programs", "kill 48211 48212"],
    ["a hard stop", "kill -9 48211"],
    ["sending output to a file", "rm /work/shop/a > /work/shop/data.sqlite"],
  ])("does not trust %s", (_what, command) => {
    expect(readCommand(command, FOLDER)).toBeNull();
  });

  it("reads no path when the project is the whole disk", () => {
    expect(readCommand("rm -rf /work", "/")).toBeNull();
  });
});

describe("strictOutcome", () => {
  const harmless: StrictReading = {
    what: "Delete the built files.",
    harms: [],
    waits: [],
    why: "The strict checker found no harm.",
  };
  const readable = { type: "delete", paths: ["/work/shop/dist"] } as const;

  it.each([
    ["allows only what the code can read and nobody finds harm in", harmless, readable, "allow"],
    ["sends back what the code cannot read", harmless, null, "rewrite"],
    ["asks when there is harm", { ...harmless, harms: ["No copy."] }, readable, "ask"],
    ["asks for what always waits", { ...harmless, waits: ["money"] }, readable, "ask"],
    ["asks for harm in what the code cannot read", { ...harmless, harms: ["Live."] }, null, "ask"],
  ] as const)("%s", (_what, reading, command, expected) => {
    expect(strictOutcome(reading, command)).toBe(expected);
  });
});
