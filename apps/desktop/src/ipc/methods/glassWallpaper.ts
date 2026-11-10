// @effect-diagnostics nodeBuiltinImport:off -- Asks System Events for the desktop picture with a short-lived osascript.
import * as NodeChildProcess from "node:child_process";

import type { DesktopGlassWallpaperEvent } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { makeComponentLogger } from "../../app/DesktopObservability.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { GLASS_WALLPAPER_EVENT_CHANNEL, WATCH_GLASS_WALLPAPER_CHANNEL } from "../channels.ts";

const STILL_IMAGE_EXTENSIONS = new Set(["heic", "heif", "jpg", "jpeg", "png", "tif", "tiff"]);
const LOOKUP_SCRIPT = 'tell application "System Events" to get picture of current desktop';
const LOOKUP_TIMEOUT_MS = 5_000;
const MAX_WALLPAPER_SIDE = 3_200;
const WALLPAPER_JPEG_QUALITY = 85;

const { logWarning } = makeComponentLogger("glass-wallpaper");

export class GlassWallpaperError extends Schema.TaggedError<GlassWallpaperError>()(
  "GlassWallpaperError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Glass wallpaper unavailable: ${this.reason}`;
  }
}

/** Video and dynamic (`.madesktop`) wallpapers have no single still to blur. */
function parseWallpaperPath(stdout: string): string | null {
  const path = stdout.trim();
  if (!path.startsWith("/") || path.includes("\n")) return null;
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return STILL_IMAGE_EXTENSIONS.has(extension) ? path : null;
}

function runWallpaperLookup(): Promise<string> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-e", LOOKUP_SCRIPT],
      { timeout: LOOKUP_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

export const readWallpaperPath = Effect.fn("desktop.glassWallpaper.readPath")(function* () {
  const stdout = yield* Effect.tryPromise({
    try: runWallpaperLookup,
    catch: (cause) => new GlassWallpaperError({ reason: "wallpaper lookup failed", cause }),
  });
  const path = parseWallpaperPath(stdout);
  if (path === null) {
    return yield* new GlassWallpaperError({
      reason: `not a still image: ${stdout.trim() || "(empty)"}`,
    });
  }
  return path;
});

const encodeWallpaper = Effect.fn("desktop.glassWallpaper.encode")(function* (
  path: string,
  display: Electron.Display,
) {
  // QuickLook decodes HEIC, which createFromPath cannot, and renders at the screen scale factor.
  const side = Math.ceil(
    Math.min(MAX_WALLPAPER_SIDE, Math.max(display.size.width, display.size.height)) / 2,
  );
  const image = yield* Effect.tryPromise({
    try: () => Electron.nativeImage.createThumbnailFromPath(path, { width: side, height: side }),
    catch: (cause) => new GlassWallpaperError({ reason: "wallpaper decode failed", cause }),
  });
  if (image.isEmpty()) {
    return yield* new GlassWallpaperError({ reason: "wallpaper decoded empty" });
  }
  return `data:image/jpeg;base64,${image.toJPEG(WALLPAPER_JPEG_QUALITY).toString("base64")}`;
});

export const installGlassWallpaper = Effect.fn("desktop.ipc.installGlassWallpaper")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const platform = yield* HostProcess.Platform;
  const fs = yield* FileSystem.FileSystem;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const detachByContentsId = new Map<number, () => void>();

  const watch = (contents: Electron.WebContents, window: Electron.BrowserWindow) => {
    detachByContentsId.get(contents.id)?.();
    let shown: { readonly path: string; readonly mtimeMs: number } | null = null;
    let lastFailure: string | null = null;
    let refreshing = false;
    let geometryQueued = false;

    const send = (event: DesktopGlassWallpaperEvent) => {
      if (!contents.isDestroyed()) contents.send(GLASS_WALLPAPER_EVENT_CHANNEL, event);
    };
    const currentDisplay = () => Electron.screen.getDisplayMatching(window.getBounds());
    let hasShadow = window.hasShadow();
    const sendGeometry = () => {
      geometryQueued = false;
      if (window.isDestroyed()) return;
      const display = currentDisplay();
      const bounds = window.getContentBounds();
      // A window under the menu bar drops its frame shadow and rim, so the top fade meets it.
      const shadow = bounds.y > display.workArea.y;
      if (shadow !== hasShadow) {
        hasShadow = shadow;
        window.setHasShadow(shadow);
      }
      send({ type: "geometry", display: display.bounds, window: bounds });
    };
    const queueGeometry = () => {
      if (geometryQueued) return;
      geometryQueued = true;
      setImmediate(sendGeometry);
    };

    const refresh = Effect.gen(function* () {
      const path = yield* readWallpaperPath();
      const info = yield* fs
        .stat(path)
        .pipe(
          Effect.mapError(
            (cause) => new GlassWallpaperError({ reason: "wallpaper file unreadable", cause }),
          ),
        );
      const mtimeMs = Option.match(info.mtime, {
        onNone: () => 0,
        onSome: (date) => date.getTime(),
      });
      if (window.isDestroyed() || (shown?.path === path && shown.mtimeMs === mtimeMs)) return;
      const dataUrl = yield* encodeWallpaper(path, currentDisplay());
      shown = { path, mtimeMs };
      lastFailure = null;
      send({ type: "wallpaper", dataUrl });
    }).pipe(
      Effect.catch((error) => {
        if (shown !== null) {
          shown = null;
          send({ type: "wallpaper", dataUrl: null });
        }
        if (lastFailure === error.reason) return Effect.void;
        lastFailure = error.reason;
        return logWarning("glass wallpaper unavailable; keeping native vibrancy", {
          reason: error.reason,
          cause: error.cause,
        });
      }),
      Effect.ensuring(
        Effect.sync(() => {
          refreshing = false;
        }),
      ),
    );
    const queueRefresh = () => {
      if (refreshing || window.isDestroyed()) return;
      refreshing = true;
      runFork(refresh);
    };
    const onDisplayChange = () => {
      queueGeometry();
      queueRefresh();
    };

    const detach = () => {
      detachByContentsId.delete(contents.id);
      window.removeListener("move", queueGeometry);
      window.removeListener("resize", queueGeometry);
      window.removeListener("focus", queueRefresh);
      window.removeListener("closed", detach);
      Electron.screen.removeListener("display-added", onDisplayChange);
      Electron.screen.removeListener("display-removed", onDisplayChange);
      Electron.screen.removeListener("display-metrics-changed", onDisplayChange);
    };
    detachByContentsId.set(contents.id, detach);
    window.on("move", queueGeometry);
    window.on("resize", queueGeometry);
    window.on("focus", queueRefresh);
    window.once("closed", detach);
    Electron.screen.on("display-added", onDisplayChange);
    Electron.screen.on("display-removed", onDisplayChange);
    Electron.screen.on("display-metrics-changed", onDisplayChange);
    sendGeometry();
    queueRefresh();
  };

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: WATCH_GLASS_WALLPAPER_CHANNEL,
      payload: Schema.Void,
      result: Schema.Void,
      handler: (_input, event) =>
        Effect.sync(() => {
          if (platform !== "darwin" || event === undefined) return;
          const contents = Electron.webContents.fromId(event.sender.id);
          const window = contents && Electron.BrowserWindow.fromWebContents(contents);
          if (contents && window && !window.isDestroyed()) watch(contents, window);
        }),
    }),
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const detach of detachByContentsId.values()) detach();
    }),
  );
});
