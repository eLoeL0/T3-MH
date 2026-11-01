import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const FORK_UPDATE_CONFIG_FILE = "fork-update.json";

const ForkUpdateConfig = Schema.Struct({
  repository: Schema.String.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/)),
  releasedBy: Schema.String,
});
export type ForkUpdateConfig = typeof ForkUpdateConfig.Type;

const ForkReleaseManifest = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+-martin\.\d+$/)),
  zipUrl: Schema.String,
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  dmgUrl: Schema.String,
  releasedBy: Schema.String,
  notes: Schema.String,
  publishedAt: Schema.String,
});
export type ForkReleaseManifest = typeof ForkReleaseManifest.Type;

export const decodeForkReleaseManifest = Schema.decodeUnknownEffect(ForkReleaseManifest);
const decodeForkUpdateConfig = Schema.decodeEffect(Schema.fromJsonString(ForkUpdateConfig));

export function decideForkOffer(current: string, manifest: ForkReleaseManifest): "offer" | "none" {
  return compareSemverVersions(manifest.version, current) > 0 ? "offer" : "none";
}

/** A missing or invalid file means this build follows the upstream update feed. */
export const readForkUpdateConfig = Effect.fn("forkRelease.readForkUpdateConfig")(function* (
  fileSystem: FileSystem.FileSystem,
  configPath: string,
) {
  return yield* fileSystem.readFileString(configPath).pipe(
    Effect.flatMap(decodeForkUpdateConfig),
    Effect.asSome,
    Effect.orElseSucceed(() => Option.none<ForkUpdateConfig>()),
  );
});
