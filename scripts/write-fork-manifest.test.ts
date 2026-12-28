// oxlint-disable effecttsgo/node-builtin-import -- Tests compute the expected SHA-256 independently.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { writeForkManifest } from "./write-fork-manifest.ts";

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

const manifestInput = (dir: string, path: Path.Path) => ({
  appVersion: "0.1.5-martin.42",
  zipPath: path.join(dir, "T3-Code-0.1.5-martin.42-arm64.zip"),
  dmgPath: path.join(dir, "T3-Code-0.1.5-martin.42-arm64.dmg"),
  releasedBy: "Martin",
  notes: 'fix: keep "quotes" in notes',
  outputPath: path.join(dir, "latest.json"),
});

it.layer(NodeServices.layer)("write-fork-manifest", (it) => {
  it.effect("records the real SHA-256 of the zip and asset file names", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-manifest-" });
      const input = manifestInput(dir, path);
      yield* fs.writeFileString(input.zipPath, "zip bytes");
      yield* fs.writeFileString(input.dmgPath, "different dmg bytes");

      yield* writeForkManifest(input);

      assert.deepStrictEqual(yield* decodeManifest(yield* fs.readFileString(input.outputPath)), {
        version: "0.1.5-martin.42",
        zipUrl: "T3-Code-0.1.5-martin.42-arm64.zip",
        sha256: NodeCrypto.createHash("sha256").update("zip bytes").digest("hex"),
        dmgUrl: "T3-Code-0.1.5-martin.42-arm64.dmg",
        releasedBy: "Martin",
        notes: 'fix: keep "quotes" in notes',
        publishedAt: "1970-01-01T00:00:00.000Z",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("fails and writes nothing when an asset is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-manifest-" });
      const input = manifestInput(dir, path);
      yield* fs.writeFileString(input.zipPath, "zip bytes");

      const exit = yield* writeForkManifest(input).pipe(Effect.exit);

      assert.isTrue(Exit.isFailure(exit));
      assert.isFalse(yield* fs.exists(input.outputPath));
    }).pipe(Effect.scoped),
  );
});
