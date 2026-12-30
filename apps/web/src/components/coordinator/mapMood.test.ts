import type { InboxReason, InboxRow } from "@t3tools/client-runtime/state/inbox";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { isWaitingRow } from "./mapMood";

type Thread = InboxRow["thread"];

function row(reason: InboxReason | null, thread: Partial<Thread> = {}): InboxRow {
  return {
    key: "environment:thread",
    thread: makeThreadFixture(thread),
    tab: reason === null ? "in-progress" : "needs-you",
    reason,
    activity: reason === null ? "working" : null,
    urgent: false,
    score: 0,
    unread: false,
    filed: false,
    queuePosition: null,
    summary: "",
  };
}

const report = { headline: "Done", line: "Done", at: "2026-11-03T10:00:00.000Z" };
const asks = { latestReport: { ...report, asksUser: true as const } };

describe("isWaitingRow", () => {
  it.each<[string, InboxRow, boolean]>([
    ["a permission", row("approval"), true],
    ["a question", row("input"), true],
    ["a guest message", row("guest"), true],
    ["a plan", row("plan"), true],
    ["a report that asks", row("finished", asks), true],
    ["an unseen report that asks", row("completed", asks), true],
    ["a finished thread that awaits the user", row("completed", { awaitsUser: true }), true],
    ["a finished report", row("finished", { latestReport: report }), false],
    ["a failed run, even after a question", row("failed", asks), false],
    ["a usage limit", row("limited"), false],
    ["a thread at work after an old question", row(null, asks), false],
  ])("%s", (_name, input, expected) => {
    expect(isWaitingRow(input)).toBe(expected);
  });
});
