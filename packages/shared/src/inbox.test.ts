import { describe, expect, it } from "vite-plus/test";

import { compareInboxList, compareInboxQueue, inboxScore } from "./inbox.ts";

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
