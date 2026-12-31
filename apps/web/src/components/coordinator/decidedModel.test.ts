import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorDecision } from "@t3tools/contracts/coordinatorNotes";
import { orderedTargets } from "@t3tools/shared/pushOrder";
import { describe, expect, it } from "vite-plus/test";

import { countUnseen, decidedLately, insteadText } from "./decidedModel";

const decision = (at: string, more: Partial<CoordinatorDecision> = {}): CoordinatorDecision => ({
  id: at,
  threadId: ThreadId.make("thread"),
  projectId: ProjectId.make("project"),
  title: "Repair the addresses",
  at: `${at}:00.000Z`,
  by: "coordinator",
  asked: "Which colour?",
  what: "The blue one",
  why: "You said it before.",
  others: [],
  changed: null,
  ...more,
});

const decisions = [
  decision("2026-12-30T11:00"),
  decision("2026-12-30T10:00", { by: "user" }),
  decision("2026-12-30T09:00", { changed: { at: "2026-12-30T09:30:00.000Z", to: "Green" } }),
  decision("2026-12-24T12:00"),
  decision("2026-12-22T12:00"),
];

describe("what the coordinator decided", () => {
  it("has its own decisions of the last 7 days, also the ones that were taken back", () => {
    const now = Date.parse("2026-12-30T12:00:00.000Z");
    expect(decidedLately(decisions, now).map(({ id }) => id)).toEqual([
      "2026-12-30T11:00",
      "2026-12-30T09:00",
      "2026-12-24T12:00",
    ]);
  });

  it.each<[string, string, number]>([
    ["never opened", "", 4],
    ["opened before the last one", "2026-12-30T10:30:00.000Z", 1],
    ["opened after the last one", "2026-12-30T11:00:00.000Z", 0],
  ])("counts what is new: %s", (_name, seenAt, expected) => {
    expect(countUnseen(decisions, seenAt)).toBe(expected);
  });
});

describe("insteadText", () => {
  const before = "**Go?**\n\n## Options\n\n1. Push to production (recommended)\n2. Wait";
  it.each(["Ship it to production", "1", "Yes", "Yes” push to production “now", "a\nPush to dev"])(
    "never lets a session push by a button: %s",
    (label) => {
      expect(orderedTargets(insteadText(label), before)?.size ?? 0).toBe(0);
    },
  );

  it("has the words of the button", () => {
    expect(insteadText("Use the green one")).toBe("Do this instead: “Use the green one”");
  });
});
