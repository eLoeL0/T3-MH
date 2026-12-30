import type { CoordinatorMap, CoordinatorMapChange } from "@t3tools/contracts/coordinatorMap";
import { describe, expect, it } from "vite-plus/test";

import { applyCoordinatorMapChange, emptyCoordinatorMap } from "./coordinatorMap.ts";

const EARLY = "2026-12-30T10:00:00.000Z";
const LATE = "2026-12-30T11:00:00.000Z";
const at = (x: number) => ({ x, y: 0 });

const start: CoordinatorMap = {
  revision: 4,
  members: [
    { key: "a", addedAt: EARLY },
    { key: "b", addedAt: EARLY },
  ],
  places: { a: at(1), "project:p": at(2), "@coord": at(3) },
};

describe("applyCoordinatorMapChange", () => {
  it.each<[string, CoordinatorMapChange, Partial<CoordinatorMap>]>([
    [
      "adds a session with its place",
      { type: "add", keys: ["c"], places: { c: { ...at(9), loose: true } } },
      {
        members: [...start.members, { key: "c", addedAt: LATE }],
        places: { ...start.places, c: { ...at(9), loose: true } },
      },
    ],
    [
      "keeps one row and the first date of a session that is added again",
      { type: "add", keys: ["a", "c", "c"] },
      { members: [...start.members, { key: "c", addedAt: LATE }] },
    ],
    [
      "removes a session with its place",
      { type: "remove", keys: ["a"] },
      { members: [start.members[1]!], places: { "project:p": at(2), "@coord": at(3) } },
    ],
    [
      "moves boxes, and forgets that one was loose",
      { type: "place", places: { a: at(5), "project:q": at(6) } },
      { places: { ...start.places, a: at(5), "project:q": at(6) } },
    ],
    ["tidies every place away", { type: "tidy" }, { places: {} }],
  ])("%s", (_name, change, expected) => {
    expect(applyCoordinatorMapChange(start, change, LATE)).toEqual({
      ...start,
      ...expected,
      revision: 5,
    });
  });

  it("lets the oldest sessions go when a new one finds the map full", () => {
    const keys = Array.from({ length: 500 }, (_, index) => `s${index}`);
    const full = {
      ...start,
      members: keys.map((key) => ({ key, addedAt: EARLY })),
      places: { s0: at(1), s2: at(2), "project:p": at(3) },
    };
    const next = applyCoordinatorMapChange(full, { type: "add", keys: ["x", "y"] }, LATE);
    expect(next.members.map((member) => member.key)).toEqual([...keys.slice(2), "x", "y"]);
    expect(next.places).toEqual({ s2: at(2), "project:p": at(3) });
  });

  it.each<[string, CoordinatorMap, CoordinatorMapChange]>([
    ["a session that is there", start, { type: "add", keys: ["a"] }],
    ["a session that is not there", start, { type: "remove", keys: ["x"] }],
    ["the place it has", start, { type: "place", places: { a: at(1) } }],
    ["a place for a session off the map", start, { type: "place", places: { x: at(1) } }],
    ["nothing to tidy", emptyCoordinatorMap, { type: "tidy" }],
  ])("gives back the same map for %s", (_name, map, change) => {
    expect(applyCoordinatorMapChange(map, change, LATE)).toBe(map);
  });

  it.each<[string, CoordinatorMapChange, CoordinatorMapChange]>([
    ["two adds", { type: "add", keys: ["c"] }, { type: "add", keys: ["d"] }],
    ["an add and a remove", { type: "add", keys: ["c"] }, { type: "remove", keys: ["a"] }],
    [
      "a remove and a move of the same session",
      { type: "remove", keys: ["a"] },
      { type: "place", places: { a: at(7) } },
    ],
  ])("ends with the same sessions and places for %s in both orders", (_name, one, two) => {
    const end = (changes: CoordinatorMapChange[]) => {
      const map = changes.reduce((map, next) => applyCoordinatorMapChange(map, next, LATE), start);
      return { members: map.members.map((member) => member.key).toSorted(), places: map.places };
    };
    expect(end([one, two])).toEqual(end([two, one]));
  });
});
