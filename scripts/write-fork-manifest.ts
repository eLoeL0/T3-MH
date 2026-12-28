#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Hashes the zip with Node's streaming SHA-256.
import * as NodeCrypto from "node:crypto";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";

const encodeManifest = Schema.encodeEffect(
  fromJsonStringPretty(
    Schema.Struct({
      version: Schema.String,
      zipUrl: Schema.String,
      sha256: Schema.String,
      dmgUrl: Schema.String,
      releasedBy: Schema.String,
      notes: Schema.String,
      publishedAt: Schema.String,
    }),
  ),
);

export const writeForkManifest = Effect.fn("writeForkManifest")(function* (input: {
  readonly appVersion: string;
  readonly zipPath: string;
  readonly dmgPath: string;
  readonly releasedBy: string;
  readonly notes: string;
  readonly outputPath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.stat(input.dmgPath);

  const hash = NodeCrypto.createHash("sha256");
  yield* fs
    .stream(input.zipPath)
    .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))));

  const manifest = yield* encodeManifest({
    version: input.appVersion,
    zipUrl: path.basename(input.zipPath),
    sha256: hash.digest("hex"),
    dmgUrl: path.basename(input.dmgPath),
    releasedBy: input.releasedBy,
    notes: input.notes,
    publishedAt: DateTime.formatIso(yield* DateTime.now),
  });
  yield* fs.writeFileString(input.outputPath, `${manifest}\n`);
});

const writeForkManifestCommand = Command.make(
  "write-fork-manifest",
  {
    appVersion: Flag.String("app-version").pipe(Flag.withDescription("Released app version.")),
    zipPath: Flag.String("zip").pipe(Flag.withDescription("Path to the update zip.")),
    dmgPath: Flag.String("dmg").pipe(Flag.withDescription("Path to the installer dmg.")),
    releasedBy: Flag.String("released-by").pipe(
      Flag.withDescription("Name shown in the update message."),
    ),
    notes: Flag.String("notes").pipe(Flag.withDescription("Release notes.")),
    outputPath: Flag.String("output").pipe(Flag.withDescription("Manifest output path.")),
  },
  writeForkManifest,
).pipe(Command.withDescription("Write the latest.json manifest for a fork release."));

if (import.meta.main) {
  Command.run(writeForkManifestCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
