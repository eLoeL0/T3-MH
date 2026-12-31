import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorMap, CoordinatorMapChange } from "@t3tools/contracts/coordinatorMap";
import { applyCoordinatorMapChange, emptyCoordinatorMap } from "@t3tools/shared/coordinatorMap";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { createCoordinatorOverlay, type LiveValue } from "./coordinatorOverlay";

type LiveCoordinatorMap = LiveValue<CoordinatorMap>;

const environmentId = EnvironmentId.make("environment-a");
const NOW = "2026-12-30T10:00:00.000Z";
const place = (x: number): CoordinatorMapChange => ({ type: "place", places: { a: { x, y: 0 } } });
const withA = applyCoordinatorMapChange(emptyCoordinatorMap, { type: "add", keys: ["a"] }, NOW);

function setup(start: LiveCoordinatorMap | null = { environmentId, value: withA }) {
  const registry = AtomRegistry.make();
  const liveAtom = Atom.make<LiveCoordinatorMap | null>(start).pipe(Atom.keepAlive);
  const replies: Array<(result: AtomCommandResult<CoordinatorMap, Error>) => void> = [];
  const failures: unknown[] = [];
  const { valueAtom: mapAtom, change } = createCoordinatorOverlay<
    CoordinatorMap,
    CoordinatorMapChange,
    Error
  >({
    registry,
    liveAtom,
    apply: (map, next, { now }) => applyCoordinatorMapChange(map, next, now),
    send: () => {
      const { promise, resolve } =
        Promise.withResolvers<AtomCommandResult<CoordinatorMap, Error>>();
      replies.push(resolve);
      return promise;
    },
    onFailure: (result) => failures.push(result),
  });
  return {
    change,
    failures,
    x: () => registry.get(mapAtom)?.places.a?.x,
    members: () => registry.get(mapAtom)?.members.map((member) => member.key),
    live: (map: CoordinatorMap) => registry.set(liveAtom, { environmentId, value: map }),
    answer: async (result: AtomCommandResult<CoordinatorMap, Error>) => {
      replies.shift()!(result);
      await Promise.resolve();
    },
  };
}

describe("coordinator overlay", () => {
  it("shows a change at once and keeps it until the live map has its revision", async () => {
    const map = setup();
    const saved = applyCoordinatorMapChange(withA, place(10), NOW);
    map.change(place(10));
    expect(map.x()).toBe(10);
    await map.answer(AsyncResult.success(saved));
    expect(map.x()).toBe(10);

    map.live(saved);
    expect(map.x()).toBe(10);
    // Another window moves it on, and nothing of the own change comes back over that.
    map.live(applyCoordinatorMapChange(saved, place(20), NOW));
    expect(map.x()).toBe(20);
    // A server that lost its file starts again from an empty map.
    map.live(emptyCoordinatorMap);
    expect(map.members()).toEqual([]);
  });

  it("lets go of a change whose map came before its answer", async () => {
    const map = setup();
    const saved = applyCoordinatorMapChange(withA, place(10), NOW);
    map.change(place(10));
    map.live(applyCoordinatorMapChange(saved, place(20), NOW));
    await map.answer(AsyncResult.success(saved));
    expect(map.x()).toBe(20);
  });

  it("puts a failed change back with a message and keeps the next one", async () => {
    const map = setup();
    const first = map.change(place(10));
    const second = map.change({ type: "add", keys: ["b"] });
    await map.answer(AsyncResult.failure(Cause.fail(new Error("offline"))));
    expect(await first).toBe(false);
    expect(map.x()).toBeUndefined();
    expect(map.members()).toEqual(["a", "b"]);
    expect(map.failures).toHaveLength(1);
    await map.answer(AsyncResult.success(withA));
    expect(await second).toBe(true);
  });

  it("says so when no server can take the change", async () => {
    const map = setup(null);
    expect(await map.change(place(10))).toBe(false);
    expect(map.failures).toEqual([null]);
  });
});
