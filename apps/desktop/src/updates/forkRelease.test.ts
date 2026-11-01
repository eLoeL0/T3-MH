import { assert, describe, it } from "@effect/vitest";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  decideForkOffer,
  decodeForkReleaseManifest,
  type ForkReleaseManifest,
} from "./forkRelease.ts";

const manifest = (version: string): ForkReleaseManifest => ({
  version,
  zipUrl: "T3-Code.zip",
  sha256: "a".repeat(64),
  dmgUrl: "T3-Code.dmg",
  releasedBy: "Martin",
  notes: "Fixes",
  publishedAt: "2026-11-01T08:00:00Z",
});

describe("decideForkOffer", () => {
  it.each([
    ["0.1.6-martin.41", "0.1.6-martin.42", "offer"],
    ["0.1.6-martin.9", "0.1.6-martin.10", "offer"],
    ["0.1.6-martin.42", "0.1.6-martin.42", "none"],
    ["0.1.6-martin.42", "0.1.6-martin.41", "none"],
    ["0.1.6-martin.10", "0.1.6-martin.9", "none"],
    ["0.1.6-martin.42", "0.1.7-martin.43", "offer"],
    ["0.1.7-martin.1", "0.1.6-martin.99", "none"],
  ] as const)("%s to %s gives %s", (current, next, expected) => {
    assert.equal(decideForkOffer(current, manifest(next)), expected);
  });

  it("keeps fork versions on the stable track", () => {
    assert.equal(desktopUpdateChannelOf("0.1.6-martin.42"), "latest");
  });
});

describe("decodeForkReleaseManifest", () => {
  it.effect("accepts a release manifest", () =>
    Effect.gen(function* () {
      const decoded = yield* decodeForkReleaseManifest(manifest("0.1.6-martin.42"));
      assert.equal(decoded.version, "0.1.6-martin.42");
    }),
  );

  it.effect.each([
    ["a missing field", { version: "0.1.6-martin.42" }],
    ["a version in another format", manifest("0.1.6")],
    ["a short hash", { ...manifest("0.1.6-martin.42"), sha256: "abc" }],
  ])("refuses %s", ([, raw]) =>
    Effect.gen(function* () {
      const exit = yield* decodeForkReleaseManifest(raw).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
    }),
  );
});
