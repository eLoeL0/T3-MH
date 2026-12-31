import {
  CoordinatorNotes,
  CoordinatorNotesError,
  type CoordinatorNotesChange,
} from "@t3tools/contracts/coordinatorNotes";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  answeredByCoordinator,
  applyCoordinatorNotesChange,
  emptyCoordinatorNotes,
} from "@t3tools/shared/coordinatorNotes";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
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

/** Every rule goes with every question, so the list needs an end. A forgotten rule counts too. */
const MOST_RULES = 60;
const MOST_NOTES = 60;

export class CoordinatorNotesService extends Context.Service<
  CoordinatorNotesService,
  {
    readonly get: Effect.Effect<CoordinatorNotes>;
    /** The current notebook, then the new one after each change. */
    readonly subscribe: () => Stream.Stream<CoordinatorNotes>;
    /** What the user or their coordinator wrote. */
    readonly change: (
      change: CoordinatorNotesChange,
    ) => Effect.Effect<CoordinatorNotes, CoordinatorNotesError>;
    /** Reads and writes in one step. The same notebook back means that nothing is saved. */
    readonly modify: <A>(
      update: (notes: CoordinatorNotes) => readonly [A, CoordinatorNotes],
    ) => Effect.Effect<A, CoordinatorNotesError>;
  }
>()("t3/coordinatorNotes/CoordinatorNotesService") {}

const StoredNotes = Schema.fromJsonString(CoordinatorNotes);
const decodeStoredNotes = Schema.decodeUnknownEffect(StoredNotes);
const encodeStoredNotes = Schema.encodeEffect(StoredNotes);

const overLimit = (before: CoordinatorNotes, after: CoordinatorNotes): string | null => {
  if (after.rules.length > Math.max(MOST_RULES, before.rules.length)) {
    return `The coordinator keeps at most ${MOST_RULES} rules. Use an old one again, or say it in one of them.`;
  }
  return after.notes.length > Math.max(MOST_NOTES, before.notes.length)
    ? `The coordinator keeps at most ${MOST_NOTES} notes. Remove a finished one first.`
    : null;
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, "coordinator-notes.json");

  let current = yield* fs.readFileString(filePath).pipe(
    Effect.flatMap(decodeStoredNotes),
    Effect.catch((error) =>
      error._tag === "PlatformError" && error.reason._tag === "NotFound"
        ? Effect.succeed(emptyCoordinatorNotes)
        : Effect.logWarning(
            "The coordinator's notebook is unreadable, so it starts empty.",
            error,
          ).pipe(
            Effect.andThen(
              fs.rename(filePath, path.join(stateDir, "coordinator-notes.broken.json")),
            ),
            Effect.ignore({ log: true }),
            // The user may have turned these off, so only they turn them on again.
            Effect.as({
              ...emptyCoordinatorNotes,
              answers: false,
              checking: { ...emptyCoordinatorNotes.checking, on: false },
            }),
          ),
    ),
  );

  // Every change sends the whole notebook, so slow subscribers need only the newest signal.
  const changes = yield* PubSub.sliding<void>(1);
  const writer = yield* Semaphore.make(1);
  const get = Effect.sync(() => current);

  const subscribe: CoordinatorNotesService["Service"]["subscribe"] = () =>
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

  const modify = Effect.fn("CoordinatorNotesService.modify")(function* <A>(
    update: (notes: CoordinatorNotes) => readonly [A, CoordinatorNotes],
  ) {
    const save = Effect.gen(function* () {
      const [result, updated] = update(current);
      if (updated === current) return result;
      const next = { ...updated, revision: current.revision + 1 };
      yield* encodeStoredNotes(next).pipe(
        Effect.flatMap((contents) => writeFileStringAtomically({ filePath, contents })),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) => new CoordinatorNotesError({ message: "Could not save the notebook.", cause }),
        ),
      );
      current = next;
      yield* PubSub.publish(changes, undefined);
      return result;
    });
    // Uninterruptible so a cancelled request cannot save without telling subscribers.
    return yield* writer.withPermit(Effect.uninterruptible(save));
  });

  const change: CoordinatorNotesService["Service"]["change"] = Effect.fn(
    "CoordinatorNotesService.change",
  )(function* (input) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = yield* random.uuidV4();
    const problem = yield* modify((notes) => {
      if (input.type === "mine" && answeredByCoordinator(notes, input) !== undefined) {
        const message = "The coordinator answered this a moment ago. You find it under Decided.";
        return [{ message, isAnswered: true }, notes];
      }
      const next = applyCoordinatorNotesChange(notes, input, { now, id });
      const tooMuch = overLimit(notes, next);
      return tooMuch === null ? [null, next] : [{ message: tooMuch }, notes];
    });
    if (problem !== null) return yield* new CoordinatorNotesError(problem);
    return current;
  });

  return CoordinatorNotesService.of({ get, subscribe, change, modify });
});

export const layer = Layer.effect(CoordinatorNotesService, make);
