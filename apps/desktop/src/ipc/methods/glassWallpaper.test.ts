import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const { execFileMock } = vi.hoisted(() => ({ execFileMock: vi.fn() }));

vi.mock("node:child_process", () => ({ execFile: execFileMock }));
vi.mock("electron", () => ({}));

import { GlassWallpaperError, readWallpaperPath } from "./glassWallpaper.ts";

type LookupCallback = (error: Error | null, stdout: string) => void;

it.effect.each([
  {
    name: "a HEIC still",
    stdout: "/System/Library/Desktop Pictures/Sequoia.heic\n",
    path: "/System/Library/Desktop Pictures/Sequoia.heic",
  },
  {
    name: "an uppercase JPEG",
    stdout: "/Users/alice/Pictures/Beach.JPG\n",
    path: "/Users/alice/Pictures/Beach.JPG",
  },
  { name: "a video wallpaper", stdout: "/Users/alice/Movies/aerial.mov\n", path: null },
  {
    name: "a dynamic wallpaper",
    stdout: "/System/Library/Desktop Pictures/Sonoma.madesktop\n",
    path: null,
  },
  { name: "an extensionless path", stdout: "/Users/alice/wallpaper.d/still\n", path: null },
  { name: "empty output", stdout: "\n", path: null },
  { name: "a missing value", stdout: "missing value\n", path: null },
  { name: "a lookup error", error: new Error("Not authorized to send Apple events"), path: null },
])("resolves the wallpaper path from $name", ({ stdout, error, path }) =>
  Effect.gen(function* () {
    execFileMock.mockImplementation(
      (_file: string, _args: readonly string[], _options: unknown, callback: LookupCallback) =>
        callback(error ?? null, stdout ?? ""),
    );

    if (path === null) {
      assert.instanceOf(yield* Effect.flip(readWallpaperPath()), GlassWallpaperError);
    } else {
      assert.strictEqual(yield* readWallpaperPath(), path);
    }
    const [file, args] = execFileMock.mock.calls.at(-1)!;
    assert.strictEqual(file, "/usr/bin/osascript");
    assert.deepEqual(args, [
      "-e",
      'tell application "System Events" to get picture of current desktop',
    ]);
  }),
);
