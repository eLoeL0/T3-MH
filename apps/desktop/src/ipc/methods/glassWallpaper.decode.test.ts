// oxlint-disable effecttsgo/node-builtin-import -- Writes a real image file for the macOS decoder.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import { runWallpaperDecode } from "./glassWallpaper.ts";

// A 1x1 PNG without the apple_desktop metadata that macOS light/dark wallpapers carry.
const PLAIN_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);

it.live.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "decodes a still image that has no light/dark variants",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-glass-decode-"));
    const input = NodePath.join(dir, "plain.png");
    const output = NodePath.join(dir, "out.jpg");
    NodeFS.writeFileSync(input, PLAIN_PNG);

    return Effect.promise(() => runWallpaperDecode(input, output, 64)).pipe(
      Effect.andThen(Effect.sync(() => assert.isTrue(NodeFS.statSync(output).size > 0))),
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true }))),
    );
  },
);
