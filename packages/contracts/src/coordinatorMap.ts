import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const THREAD_PREFIX = "coordinator-";

/** The coordinator is a normal thread. Its id marks it, so no list and no server needs a flag. */
export const makeCoordinatorThreadId = (unique: string): ThreadId =>
  ThreadId.make(`${THREAD_PREFIX}${unique}`);

export const isCoordinatorThreadId = (id: string): boolean => id.startsWith(THREAD_PREFIX);

/** The step of a checker's thread. It hides the thread from every list, as a workflow's step. */
export const CHECKER_WORKFLOW = "coordinator-check";

// Which sessions the user put on the Coordinator map, and where its boxes stand. A client draws
// the rest from thread summaries.

/** `${environmentId}:${threadId}`, `project:${projectKey}` or `@coord`. */
const CoordinatorMapKey = TrimmedNonEmptyString.check(Schema.isMaxLength(400));
const CoordinatorMapKeys = Schema.Array(CoordinatorMapKey).check(Schema.isMaxLength(200));

export const CoordinatorMapPlace = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  /** Dropped in from the list, so its column keeps no gap for it. */
  loose: Schema.optionalKey(Schema.Literal(true)),
});
export type CoordinatorMapPlace = typeof CoordinatorMapPlace.Type;

const CoordinatorMapPlaces = Schema.Record(CoordinatorMapKey, CoordinatorMapPlace);

export const CoordinatorMapMember = Schema.Struct({
  key: CoordinatorMapKey,
  addedAt: IsoDateTime,
});
export type CoordinatorMapMember = typeof CoordinatorMapMember.Type;

export const CoordinatorMap = Schema.Struct({
  /** Grows with every saved change, so a client knows when its own change has come back. */
  revision: NonNegativeInt,
  members: Schema.Array(CoordinatorMapMember),
  places: CoordinatorMapPlaces,
});
export type CoordinatorMap = typeof CoordinatorMap.Type;

export const CoordinatorMapChange = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("add"),
    keys: CoordinatorMapKeys,
    places: Schema.optionalKey(CoordinatorMapPlaces),
  }),
  Schema.Struct({ type: Schema.Literal("remove"), keys: CoordinatorMapKeys }),
  Schema.Struct({ type: Schema.Literal("place"), places: CoordinatorMapPlaces }),
  /** Forgets every place, so the map lays itself out again. */
  Schema.Struct({ type: Schema.Literal("tidy") }),
]);
export type CoordinatorMapChange = typeof CoordinatorMapChange.Type;

export class CoordinatorMapError extends Schema.TaggedError<CoordinatorMapError>()(
  "CoordinatorMapError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}
