import {
  CoordinatorMap,
  CoordinatorMapError,
  type CoordinatorMapChange,
} from "@t3tools/contracts/coordinatorMap";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { applyCoordinatorMapChange, emptyCoordinatorMap } from "@t3tools/shared/coordinatorMap";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";

const MAX_MEMBERS = 500;
const MAX_PLACES = 1_000;
const MAX_PLACES_PER_CHANGE = 200;

export class CoordinatorMapService extends Context.Service<
  CoordinatorMapService,
  {
    /** The current map, then the new one after each change. */
    readonly subscribe: () => Stream.Stream<CoordinatorMap>;
    readonly change: (
      change: CoordinatorMapChange,
    ) => Effect.Effect<CoordinatorMap, CoordinatorMapError>;
  }
>()("t3/coordinatorMap/CoordinatorMapService") {}

const StoredMap = Schema.fromJsonString(CoordinatorMap);
const decodeStoredMap = Schema.decodeUnknownEffect(StoredMap);
const encodeStoredMap = Schema.encodeEffect(StoredMap);

const overLimit = (
  before: CoordinatorMap,
  after: CoordinatorMap,
  change: CoordinatorMapChange,
): string | null => {
  if (
    (change.type === "add" || change.type === "place") &&
    Object.keys(change.places ?? {}).length > MAX_PLACES_PER_CHANGE
  ) {
    return `One change can move at most ${MAX_PLACES_PER_CHANGE} boxes.`;
  }
  // A map that is over a limit already can still shrink.
  if (after.members.length > Math.max(MAX_MEMBERS, before.members.length)) {
    return `The map holds at most ${MAX_MEMBERS} sessions. Take some off first.`;
  }
  const places = Object.keys(after.places).length;
  return places > Math.max(MAX_PLACES, Object.keys(before.places).length)
    ? `The map keeps at most ${MAX_PLACES} moved boxes. Tidy it up first.`
    : null;
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, "coordinator-map.json");

  let current = yield* fs.readFileString(filePath).pipe(
    Effect.flatMap(decodeStoredMap),
    Effect.catch((error) =>
      error._tag === "PlatformError" && error.reason._tag === "NotFound"
        ? Effect.succeed(emptyCoordinatorMap)
        : Effect.logWarning("The coordinator map is unreadable, so it starts empty.", error).pipe(
            Effect.andThen(fs.rename(filePath, path.join(stateDir, "coordinator-map.broken.json"))),
            Effect.ignore({ log: true }),
            Effect.as(emptyCoordinatorMap),
          ),
    ),
  );

  // Every change sends the whole map, so slow subscribers need only the newest signal.
  const changes = yield* PubSub.sliding<void>(1);
  const writer = yield* Semaphore.make(1);

  const subscribe: CoordinatorMapService["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.sync(() => current),
          Stream.fromSubscription(subscription).pipe(Stream.map(() => current)),
        );
      }),
    );

  const change: CoordinatorMapService["Service"]["change"] = Effect.fn(
    "CoordinatorMapService.change",
  )(function* (input) {
    const save = Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const next = applyCoordinatorMapChange(current, input, now);
      const problem = overLimit(current, next, input);
      if (problem !== null) return yield* new CoordinatorMapError({ message: problem });
      if (next === current) return current;
      yield* encodeStoredMap(next).pipe(
        Effect.flatMap((contents) => writeFileStringAtomically({ filePath, contents })),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) => new CoordinatorMapError({ message: "Could not save the map.", cause }),
        ),
      );
      current = next;
      yield* PubSub.publish(changes, undefined);
      return next;
    });
    // Uninterruptible so a cancelled request cannot save without telling subscribers.
    return yield* writer.withPermit(Effect.uninterruptible(save));
  });

  return CoordinatorMapService.of({ subscribe, change });
});

export const layer = Layer.effect(CoordinatorMapService, make);
