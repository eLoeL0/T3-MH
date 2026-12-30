import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { CoordinatorMap as CoordinatorMapData } from "@t3tools/contracts/coordinatorMap";
import { emptyCoordinatorMap } from "@t3tools/shared/coordinatorMap";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import * as CoordinatorMap from "./coordinatorMap.ts";

const keys = (map: CoordinatorMapData) => map.members.map((member) => member.key);

/** Runs with a service that starts on `baseDir`, as a server start does. */
const startedOn = <A, E>(
  baseDir: string,
  body: Effect.Effect<A, E, CoordinatorMap.CoordinatorMapService | ServerConfig.ServerConfig>,
) =>
  body.pipe(
    Effect.provide(
      CoordinatorMap.layer.pipe(Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir))),
    ),
  );

const currentMap = Effect.gen(function* () {
  const service = yield* CoordinatorMap.CoordinatorMapService;
  return Option.getOrThrow(yield* Stream.runHead(service.subscribe()));
});

it.layer(NodeServices.layer)("CoordinatorMapService", (it) => {
  const tempDir = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectoryScoped({ prefix: "coordinator-map-test-" });
  });

  it.effect("streams the current map and each change, and a new start reads the same map", () =>
    Effect.gen(function* () {
      const baseDir = yield* tempDir;
      const saved = yield* startedOn(
        baseDir,
        Effect.gen(function* () {
          const service = yield* CoordinatorMap.CoordinatorMapService;
          const seen = yield* Queue.unbounded<CoordinatorMapData>();
          yield* service.subscribe().pipe(
            Stream.runForEach((map) => Queue.offer(seen, map)),
            Effect.forkChild,
          );
          assert.deepStrictEqual(yield* Queue.take(seen), emptyCoordinatorMap);

          const added = yield* service.change({ type: "add", keys: ["a", "b"] });
          assert.deepStrictEqual(yield* Queue.take(seen), added);
          assert.deepStrictEqual(keys(added), ["a", "b"]);

          const placed = yield* service.change({ type: "place", places: { a: { x: 1, y: 2 } } });
          assert.deepStrictEqual(yield* Queue.take(seen), placed);
          return placed;
        }),
      );
      assert.deepStrictEqual(yield* startedOn(baseDir, currentMap), saved);
    }),
  );

  it.effect("starts empty on a broken file and keeps it beside the new one", () =>
    Effect.gen(function* () {
      const baseDir = yield* tempDir;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* startedOn(
        baseDir,
        Effect.map(ServerConfig.ServerConfig, (config) => config.stateDir),
      );
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(path.join(stateDir, "coordinator-map.json"), '{"members":[');

      const map = yield* startedOn(
        baseDir,
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* currentMap, emptyCoordinatorMap);
          const service = yield* CoordinatorMap.CoordinatorMapService;
          return yield* service.change({ type: "add", keys: ["a"] });
        }),
      );
      assert.deepStrictEqual(keys(map), ["a"]);
      assert.strictEqual(
        yield* fs.readFileString(path.join(stateDir, "coordinator-map.broken.json")),
        '{"members":[',
      );
    }),
  );

  it.effect("keeps both of two changes at the same time", () =>
    Effect.gen(function* () {
      const baseDir = yield* tempDir;
      yield* startedOn(
        baseDir,
        Effect.gen(function* () {
          const service = yield* CoordinatorMap.CoordinatorMapService;
          yield* Effect.all(
            [
              service.change({ type: "add", keys: ["a"] }),
              service.change({ type: "add", keys: ["b"] }),
            ],
            { concurrency: "unbounded" },
          );
        }),
      );
      assert.sameMembers(keys(yield* startedOn(baseDir, currentMap)), ["a", "b"]);
    }),
  );

  it.effect("refuses a change over a limit and keeps the map as it was", () =>
    Effect.gen(function* () {
      const baseDir = yield* tempDir;
      yield* startedOn(
        baseDir,
        Effect.gen(function* () {
          const service = yield* CoordinatorMap.CoordinatorMapService;
          const some = (from: number, count: number) =>
            Object.fromEntries(
              Array.from({ length: count }, (_, index) => [
                `project:${from + index}`,
                { x: 0, y: 0 },
              ]),
            );
          const tooMany = yield* Effect.flip(
            service.change({ type: "place", places: some(0, 201) }),
          );
          assert.include(tooMany.message, "200 boxes");
          yield* Effect.forEach([0, 200, 400, 600, 800], (from) =>
            service.change({ type: "place", places: some(from, 200) }),
          );
          const full = yield* currentMap;
          const oneMore = yield* Effect.flip(
            service.change({ type: "place", places: some(1_000, 1) }),
          );
          assert.include(oneMore.message, "1000 moved boxes");
          assert.deepStrictEqual(yield* currentMap, full);
        }),
      );
    }),
  );
});
