// oxlint-disable effecttsgo/node-builtin-import -- The swap script must outlive this process, and the Effect spawner kills its children on exit. Hashing needs an incremental digest.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import {
  decideForkOffer,
  decodeForkReleaseManifest,
  FORK_UPDATE_CONFIG_FILE,
  type ForkReleaseManifest,
  type ForkUpdateConfig,
  readForkUpdateConfig,
} from "../updates/forkRelease.ts";
import * as ElectronApp from "./ElectronApp.ts";
import * as ElectronUpdater from "./ElectronUpdater.ts";

const FORK_AUTH_MESSAGE = "Run `gh auth login` with the account Martin invited";
const FORK_MOVE_TO_APPLICATIONS_MESSAGE = "Move T3 Code to Applications first";
const FORK_NOT_WRITABLE_MESSAGE = `${FORK_MOVE_TO_APPLICATIONS_MESSAGE}. T3 Code cannot write to the folder it runs from.`;
const FORK_VERIFICATION_MESSAGE =
  "The update failed verification, so T3 Code did not change. Try again.";
const FORK_INVALID_RELEASE_MESSAGE = "The latest release is not valid. Try again later.";
const FORK_NETWORK_MESSAGE = "Could not reach GitHub. Check your connection and try again.";
const FORK_DOWNLOAD_MESSAGE = "The update download failed, so T3 Code did not change. Try again.";

const MANIFEST_ASSET_NAME = "latest.json";
const STAGED_DIRECTORY_NAME = ".t3-fork-update";
const USER_AGENT = "t3-code-desktop";
const GH_TOKEN_TIMEOUT = Duration.seconds(10);

/** Arguments: pid staged target log. Waits for the app to exit, swaps, and relaunches. */
export const FORK_SWAP_SCRIPT = `
pid=$1
staged=$2
target=$3
log=$4
backup="$(dirname "$target")/.t3-fork-update-backup"
exec >>"$log" 2>&1
waited=0
while kill -0 "$pid" 2>/dev/null; do
  if [ "$waited" -ge 120 ]; then
    echo "The app did not quit in 60 seconds. The update did not apply."
    exit 1
  fi
  sleep 0.5
  waited=$((waited + 1))
done
rm -rf "$backup"
if ! mv "$target" "$backup"; then
  echo "Could not move the old app."
  open "$target"
  exit 1
fi
if ! mv "$staged" "$target"; then
  echo "Could not move the new app. Restoring the old app."
  rm -rf "$target"
  mv "$backup" "$target"
  open "$target"
  exit 1
fi
xattr -dr com.apple.quarantine "$target"
if ! open "$target"; then
  echo "Could not open the new app. Restoring the old app."
  rm -rf "$target"
  mv "$backup" "$target"
  open "$target"
  exit 1
fi
rm -rf "$backup" "$(dirname "$staged")"
`;

class ForkUpdaterAccessError extends Schema.TaggedError<ForkUpdaterAccessError>()(
  "ForkUpdaterAccessError",
  { stage: Schema.Literals(["token", "github"]), cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `The GitHub account has no access to the fork release (${this.stage}).`;
  }
}

class ForkUpdaterRequestError extends Schema.TaggedError<ForkUpdaterRequestError>()(
  "ForkUpdaterRequestError",
  { status: Schema.Number },
) {
  override get message(): string {
    return `GitHub answered with status ${this.status}.`;
  }
}

class ForkUpdaterInvalidReleaseError extends Schema.TaggedError<ForkUpdaterInvalidReleaseError>()(
  "ForkUpdaterInvalidReleaseError",
  { problem: Schema.Literals(["missing-asset", "bad-redirect", "archive-contents"]) },
) {
  override get message(): string {
    return `The fork release is not valid (${this.problem}).`;
  }
}

class ForkUpdaterVerificationError extends Schema.TaggedError<ForkUpdaterVerificationError>()(
  "ForkUpdaterVerificationError",
  { expectedBytes: Schema.Number, receivedBytes: Schema.Number },
) {
  override get message(): string {
    return `The downloaded update did not match its hash (${this.receivedBytes} of ${this.expectedBytes} bytes).`;
  }
}

class ForkUpdaterLocationError extends Schema.TaggedError<ForkUpdaterLocationError>()(
  "ForkUpdaterLocationError",
  { userMessage: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.userMessage;
  }
}

class ForkUpdaterCommandError extends Schema.TaggedError<ForkUpdaterCommandError>()(
  "ForkUpdaterCommandError",
  { command: Schema.String, exitCode: Schema.Number },
) {
  override get message(): string {
    return `${this.command} exited with code ${this.exitCode}.`;
  }
}

class ForkUpdaterNotStagedError extends Schema.TaggedError<ForkUpdaterNotStagedError>()(
  "ForkUpdaterNotStagedError",
  {},
) {
  override get message(): string {
    return "No downloaded update is ready to install.";
  }
}

const GitHubRelease = Schema.Struct({
  assets: Schema.Array(
    Schema.Struct({ id: Schema.Number, name: Schema.String, size: Schema.Number }),
  ),
});
type GitHubAsset = (typeof GitHubRelease.Type)["assets"][number];

interface ForkOffer {
  readonly manifest: ForkReleaseManifest;
  readonly zipAsset: GitHubAsset;
}

const isAccessError = Schema.is(ForkUpdaterAccessError);
const isInvalidReleaseError = Schema.is(ForkUpdaterInvalidReleaseError);
const isVerificationError = Schema.is(ForkUpdaterVerificationError);
const isLocationError = Schema.is(ForkUpdaterLocationError);

function describeCheckFailure(cause: unknown): string {
  if (isAccessError(cause)) return FORK_AUTH_MESSAGE;
  if (isInvalidReleaseError(cause) || Schema.isSchemaError(cause)) {
    return FORK_INVALID_RELEASE_MESSAGE;
  }
  return FORK_NETWORK_MESSAGE;
}

function describeDownloadFailure(cause: unknown): string {
  if (isLocationError(cause)) return cause.userMessage;
  if (isAccessError(cause)) return FORK_AUTH_MESSAGE;
  if (isVerificationError(cause) || isInvalidReleaseError(cause)) {
    return FORK_VERIFICATION_MESSAGE;
  }
  return FORK_DOWNLOAD_MESSAGE;
}

export function isUnswappableBundlePath(bundlePath: string): boolean {
  return (
    !bundlePath.endsWith(".app") ||
    bundlePath.startsWith("/Volumes/") ||
    bundlePath.includes("/AppTranslocation/")
  );
}

function startDetachedSwap(args: {
  readonly pid: number;
  readonly staged: string;
  readonly target: string;
  readonly log: string;
}): Effect.Effect<void, Error> {
  return Effect.callback<void, Error>((resume) => {
    const child = NodeChildProcess.spawn(
      "/bin/sh",
      [
        "-c",
        FORK_SWAP_SCRIPT,
        "t3-fork-swap",
        String(args.pid),
        args.staged,
        args.target,
        args.log,
      ],
      { detached: true, stdio: "ignore", cwd: "/" },
    );
    child.once("error", (error) => resume(Effect.fail(error)));
    child.once("spawn", () => {
      child.unref();
      resume(Effect.void);
    });
  });
}

// The fork feed has one track and always downloads in full, so feed settings do not apply.
const ignoreSetting = Effect.fn("ForkUpdater.ignoreSetting")(function (_value: unknown) {
  return Effect.void;
});

const makeForkUpdater = Effect.fn("ForkUpdater.make")(function* (config: ForkUpdateConfig) {
  const electronApp = yield* ElectronApp.ElectronApp;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const httpClient = yield* HttpClient.HttpClient;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = environment.path;

  const bundlePath = path.dirname(path.dirname(environment.resourcesPath));
  const bundleParent = path.dirname(bundlePath);
  const stagedDirectory = path.join(bundleParent, STAGED_DIRECTORY_NAME);
  const downloadDirectory = path.join(environment.stateDir, "fork-update");
  const swapLogPath = path.join(environment.logDir, "fork-update-swap.log");

  const offerRef = yield* Ref.make(Option.none<ForkOffer>());
  const stagedAppRef = yield* Ref.make(Option.none<string>());
  const listeners = new Map<string, Set<(...args: Array<unknown>) => void>>();

  const emit = (eventName: string, payload?: unknown) => {
    for (const listener of listeners.get(eventName) ?? []) listener(payload);
  };

  const removeStaged = fileSystem
    .remove(stagedDirectory, { recursive: true, force: true })
    .pipe(Effect.ignore);

  const runTool = Effect.fn("ForkUpdater.runTool")(function* (
    command: string,
    args: ReadonlyArray<string>,
  ) {
    const exitCode = yield* Effect.scoped(
      spawner
        .spawn(
          ChildProcess.make(command, args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }),
        )
        .pipe(Effect.flatMap((child) => child.exitCode)),
    );
    if (exitCode !== 0) {
      return yield* new ForkUpdaterCommandError({ command, exitCode });
    }
  });

  // The app holds no token: `gh` hands one out for each request, and only this scope sees it.
  const readToken = Effect.gen(function* () {
    yield* shellEnvironment.installIntoProcess;
    const output = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make("gh", ["auth", "token", "--hostname", "github.com"], {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "ignore",
          }),
        );
        return yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
          { concurrency: 2 },
        );
      }),
    ).pipe(
      Effect.timeoutOption(GH_TOKEN_TIMEOUT),
      Effect.mapError((cause) => new ForkUpdaterAccessError({ stage: "token", cause })),
    );
    if (Option.isNone(output)) return yield* new ForkUpdaterAccessError({ stage: "token" });
    const [stdout, exitCode] = output.value;
    const token = stdout.trim();
    if (exitCode !== 0 || token.length === 0) {
      return yield* new ForkUpdaterAccessError({ stage: "token" });
    }
    return Redacted.make(token);
  });

  const authenticatedGet = Effect.fn("ForkUpdater.authenticatedGet")(function* (
    url: string,
    accept: string,
  ) {
    const token = yield* readToken;
    return yield* httpClient.execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeaders({ accept, "user-agent": USER_AGENT }),
        HttpClientRequest.bearerToken(token),
      ),
    );
  });

  const requireOk = Effect.fn("ForkUpdater.requireOk")(function* (
    response: HttpClientResponse.HttpClientResponse,
  ) {
    if (response.status === 200) return response;
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      return yield* new ForkUpdaterAccessError({ stage: "github" });
    }
    return yield* new ForkUpdaterRequestError({ status: response.status });
  });

  // GitHub redirects asset downloads to a storage host, so the redirect is followed by hand and
  // the Authorization header stays behind.
  const fetchAsset = Effect.fn("ForkUpdater.fetchAsset")(function* (assetId: number) {
    const response = yield* authenticatedGet(
      `https://api.github.com/repos/${config.repository}/releases/assets/${assetId}`,
      "application/octet-stream",
    );
    if (response.status < 300 || response.status >= 400) return yield* requireOk(response);

    const location = response.headers["location"];
    if (location === undefined || !location.startsWith("https://")) {
      return yield* new ForkUpdaterInvalidReleaseError({ problem: "bad-redirect" });
    }
    const redirected = yield* httpClient.execute(
      HttpClientRequest.get(location).pipe(HttpClientRequest.setHeader("user-agent", USER_AGENT)),
    );
    return yield* requireOk(redirected);
  });

  const fetchOffer = Effect.gen(function* () {
    const releaseResponse = yield* authenticatedGet(
      `https://api.github.com/repos/${config.repository}/releases/latest`,
      "application/vnd.github+json",
    ).pipe(Effect.flatMap(requireOk));
    const { assets } = yield* HttpClientResponse.schemaBodyJson(GitHubRelease)(releaseResponse);

    const manifestAsset = assets.find((asset) => asset.name === MANIFEST_ASSET_NAME);
    if (manifestAsset === undefined) {
      return yield* new ForkUpdaterInvalidReleaseError({ problem: "missing-asset" });
    }
    const manifestResponse = yield* fetchAsset(manifestAsset.id);
    const manifest = yield* manifestResponse.json.pipe(Effect.flatMap(decodeForkReleaseManifest));

    const zipAsset = assets.find((asset) => asset.name === manifest.zipUrl);
    if (zipAsset === undefined) {
      return yield* new ForkUpdaterInvalidReleaseError({ problem: "missing-asset" });
    }
    return { manifest, zipAsset };
  });

  const assertSwappableLocation = Effect.gen(function* () {
    if (isUnswappableBundlePath(bundlePath)) {
      return yield* new ForkUpdaterLocationError({
        userMessage: FORK_MOVE_TO_APPLICATIONS_MESSAGE,
      });
    }
    yield* fileSystem
      .access(bundleParent, { writable: true })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ForkUpdaterLocationError({ userMessage: FORK_NOT_WRITABLE_MESSAGE, cause }),
        ),
      );
  });

  const downloadZip = Effect.fn("ForkUpdater.downloadZip")(function* (
    offer: ForkOffer,
    zipPath: string,
  ) {
    yield* fileSystem.makeDirectory(downloadDirectory, { recursive: true });
    const response = yield* fetchAsset(offer.zipAsset.id);
    const hash = NodeCrypto.createHash("sha256");
    let receivedBytes = 0;
    let lastPercent = -1;
    yield* response.stream.pipe(
      Stream.tap((chunk) =>
        Effect.sync(() => {
          hash.update(chunk);
          receivedBytes += chunk.byteLength;
          const percent = Math.min(100, Math.floor((receivedBytes * 100) / offer.zipAsset.size));
          if (percent !== lastPercent) {
            lastPercent = percent;
            emit("download-progress", { percent });
          }
        }),
      ),
      Stream.run(fileSystem.sink(zipPath)),
    );
    if (hash.digest("hex") !== offer.manifest.sha256) {
      return yield* new ForkUpdaterVerificationError({
        expectedBytes: offer.zipAsset.size,
        receivedBytes,
      });
    }
  });

  // Extracts beside the bundle, so the swap is a rename on one volume.
  const extractZip = Effect.fn("ForkUpdater.extractZip")(function* (zipPath: string) {
    yield* fileSystem.makeDirectory(stagedDirectory, { recursive: true });
    yield* runTool("/usr/bin/ditto", ["-x", "-k", zipPath, stagedDirectory]);
    const apps = (yield* fileSystem.readDirectory(stagedDirectory)).filter((entry) =>
      entry.endsWith(".app"),
    );
    const [app] = apps;
    if (app === undefined || apps.length !== 1) {
      return yield* new ForkUpdaterInvalidReleaseError({ problem: "archive-contents" });
    }
    return path.join(stagedDirectory, app);
  });

  return ElectronUpdater.ElectronUpdater.of({
    setFeedURL: ignoreSetting,
    setAutoDownload: ignoreSetting,
    setAutoInstallOnAppQuit: ignoreSetting,
    setChannel: ignoreSetting,
    setAllowPrerelease: ignoreSetting,
    allowDowngrade: Effect.succeed(false),
    setAllowDowngrade: ignoreSetting,
    setFullChangelog: ignoreSetting,
    setDisableDifferentialDownload: ignoreSetting,
    checkForUpdates: Effect.fn("ForkUpdater.checkForUpdates")(
      function* () {
        emit("checking-for-update");
        // A staged app that lost its session, such as after a quit without install, is stale.
        if (Option.isNone(yield* Ref.get(stagedAppRef))) yield* removeStaged;
        const offer = yield* fetchOffer;
        if (decideForkOffer(environment.appVersion, offer.manifest) === "none") {
          yield* Ref.set(offerRef, Option.none());
          emit("update-not-available");
          return;
        }
        yield* Ref.set(offerRef, Option.some(offer));
        emit("update-available", {
          version: offer.manifest.version,
          releaseNotes: offer.manifest.notes,
          releaseDate: offer.manifest.publishedAt,
        });
      },
      Effect.mapError(
        (cause) =>
          new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
            channel: null,
            cause,
            userMessage: describeCheckFailure(cause),
          }),
      ),
    ),
    downloadUpdate: Effect.gen(function* () {
      yield* assertSwappableLocation;
      const offer = yield* Ref.get(offerRef);
      if (Option.isNone(offer)) {
        return yield* new ForkUpdaterInvalidReleaseError({ problem: "missing-asset" });
      }
      yield* Ref.set(stagedAppRef, Option.none());
      yield* removeStaged;

      const { version } = offer.value.manifest;
      const zipPath = path.join(downloadDirectory, `${version}.zip`);
      const stagedApp = yield* downloadZip(offer.value, zipPath).pipe(
        Effect.andThen(extractZip(zipPath)),
        Effect.ensuring(fileSystem.remove(zipPath, { force: true }).pipe(Effect.ignore)),
        Effect.onError(() => removeStaged),
      );
      yield* Ref.set(stagedAppRef, Option.some(stagedApp));
      emit("update-downloaded", { version });
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
            channel: null,
            cause,
            userMessage: describeDownloadFailure(cause),
          }),
      ),
      Effect.withSpan("ForkUpdater.downloadUpdate"),
    ),
    // downloadUpdate already extracted the app, so the swap needs no native staging.
    prepareInstall: Effect.void,
    quitAndInstall: Effect.fn("ForkUpdater.quitAndInstall")(function* ({
      isSilent,
      isForceRunAfter,
    }) {
      yield* Effect.gen(function* () {
        const staged = yield* Ref.get(stagedAppRef);
        if (Option.isNone(staged)) return yield* new ForkUpdaterNotStagedError();
        yield* fileSystem.makeDirectory(environment.logDir, { recursive: true });
        yield* startDetachedSwap({
          pid: process.pid,
          staged: staged.value,
          target: bundlePath,
          log: swapLogPath,
        });
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
              channel: null,
              isSilent,
              isForceRunAfter,
              cause,
            }),
        ),
      );
      yield* electronApp.quit;
    }),
    on: Effect.fn("ForkUpdater.on")(function (eventName, listener) {
      const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
      return Effect.acquireRelease(
        Effect.sync(() => {
          const eventListeners = listeners.get(eventName) ?? new Set();
          eventListeners.add(untypedListener);
          listeners.set(eventName, eventListeners);
        }),
        () =>
          Effect.sync(() => {
            listeners.get(eventName)?.delete(untypedListener);
          }),
      ).pipe(Effect.asVoid);
    }),
  });
});

/** Uses the fork feed when the build ships `fork-update.json`, else the upstream updater. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const config = yield* readForkUpdateConfig(
      fileSystem,
      environment.path.join(environment.resourcesPath, FORK_UPDATE_CONFIG_FILE),
    );
    return Option.isNone(config)
      ? ElectronUpdater.layer
      : Layer.effect(ElectronUpdater.ElectronUpdater, makeForkUpdater(config.value));
  }),
);
