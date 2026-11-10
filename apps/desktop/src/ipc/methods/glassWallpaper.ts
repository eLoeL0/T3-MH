// @effect-diagnostics nodeBuiltinImport:off -- Asks System Events for the desktop picture and decodes it with short-lived osascripts.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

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
// A macOS light/dark wallpaper is one HEIC whose apple_desktop:apr plist maps l and d to image
// indexes. QuickLook only decodes the primary (light) image, so ImageIO picks the one the desktop
// shows. The JPEG keeps the Display P3 profile that the menu bar's wallpaper is drawn in.
const DECODE_SCRIPT = `
ObjC.import("ImageIO");
function run([path, out, maxSide]) {
  const source = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(path), null);
  if (!source) throw new Error("unreadable image");
  let index = $.CGImageSourceGetPrimaryImageIndex(source);
  const metadata = $.CGImageSourceCopyMetadataAtIndex(source, 0, null);
  const aprRef = metadata && $.CGImageMetadataCopyStringValueWithPath(metadata, null, $("apple_desktop:apr"));
  if (aprRef) {
    const data = $.NSData.alloc.initWithBase64EncodedStringOptions(ObjC.castRefToObject(aprRef), 0);
    const plist = $.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(data, 0, null, null);
    const dark = ObjC.unwrap($.NSUserDefaults.standardUserDefaults.stringForKey("AppleInterfaceStyle")) === "Dark";
    const variant = plist.isNil() ? null : plist.objectForKey(dark ? "d" : "l");
    if (variant && !variant.isNil()) index = variant.intValue;
  }
  const options = $.NSDictionary.dictionaryWithObjectsForKeys(
    $([true, Number(maxSide), true]),
    $(["kCGImageSourceCreateThumbnailFromImageAlways", "kCGImageSourceThumbnailMaxPixelSize", "kCGImageSourceCreateThumbnailWithTransform"]),
  );
  const image = $.CGImageSourceCreateThumbnailAtIndex(source, index, options);
  const destination = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(out), $("public.jpeg"), 1, null);
  if (!image || !destination) throw new Error("image decode failed");
  $.CGImageDestinationAddImage(destination, image, null);
  if (!$.CGImageDestinationFinalize(destination)) throw new Error("jpeg write failed");
}`;
const DECODE_TIMEOUT_MS = 15_000;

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

function runWallpaperDecode(path: string, out: string, maxSide: number): Promise<void> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", DECODE_SCRIPT, path, out, String(maxSide)],
      { timeout: DECODE_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error) => {
        if (error) reject(error);
        else resolve();
      },
    );
  });
}

const encodeWallpaper = Effect.fn("desktop.glassWallpaper.encode")(function* (
  fs: FileSystem.FileSystem,
  path: string,
  display: Electron.Display,
) {
  // The unblurred top edge meets the menu bar, so it decodes at the display's pixel size.
  const maxSide = Math.ceil(
    Math.min(
      MAX_WALLPAPER_SIDE,
      Math.max(display.size.width, display.size.height) * display.scaleFactor,
    ),
  );
  const out = NodePath.join(NodeOS.tmpdir(), `t3-glass-wallpaper-${NodeCrypto.randomUUID()}.jpg`);
  const decode = Effect.tryPromise({
    try: () => runWallpaperDecode(path, out, maxSide),
    catch: (cause) => new GlassWallpaperError({ reason: "wallpaper decode failed", cause }),
  });
  const read = fs
    .readFile(out)
    .pipe(
      Effect.mapError(
        (cause) => new GlassWallpaperError({ reason: "decoded wallpaper unreadable", cause }),
      ),
    );
  const bytes = yield* decode.pipe(
    Effect.andThen(read),
    Effect.ensuring(fs.remove(out, { force: true }).pipe(Effect.ignore)),
  );
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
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
      const underMenuBar = bounds.y <= display.workArea.y;
      if (underMenuBar === hasShadow) {
        hasShadow = !underMenuBar;
        window.setHasShadow(hasShadow);
      }
      send({ type: "geometry", display: display.bounds, window: bounds, underMenuBar });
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
      const dataUrl = yield* encodeWallpaper(fs, path, currentDisplay());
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

    // The desktop swaps a light/dark wallpaper's image on an appearance change; the file stays.
    const appearanceSubscription = Electron.systemPreferences.subscribeNotification(
      "AppleInterfaceThemeChangedNotification",
      () => {
        shown = null;
        queueRefresh();
      },
    );

    const detach = () => {
      detachByContentsId.delete(contents.id);
      Electron.systemPreferences.unsubscribeNotification(appearanceSubscription);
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
