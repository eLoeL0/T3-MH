import { describe, expect, it } from "vite-plus/test";

import type { MapSession } from "./mapModel";
import { shareSessions } from "./useMapSessions";

const session = (key: string, title = key, subs: ReadonlyArray<string> = []) =>
  ({
    key,
    title,
    ref: { environmentId: "env", threadId: key },
    row: { key, score: Math.random() },
    subs: subs.map((name) => ({ key: name, name })),
    sites: [],
  }) as unknown as MapSession;

describe("shareSessions", () => {
  it("keeps the list when only the Inbox rows were built again", () => {
    const before = [session("a", "a", ["helper"]), session("b")];
    expect(shareSessions(before, [session("a", "a", ["helper"]), session("b")])).toBe(before);
  });

  it("gives a new list with the same session for each one that did not change", () => {
    const before = [session("a"), session("b")];
    const after = shareSessions(before, [session("a", "New title"), session("b")]);
    expect(after).not.toBe(before);
    expect(after[0]!.title).toBe("New title");
    expect(after[1]).toBe(before[1]);
  });

  it("gives a new list when one session is gone", () => {
    const before = [session("a"), session("b")];
    expect(shareSessions(before, [session("a")])).toEqual([before[0]]);
  });
});
