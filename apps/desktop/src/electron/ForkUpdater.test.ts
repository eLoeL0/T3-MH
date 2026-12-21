// oxlint-disable effecttsgo/node-builtin-import -- The swap fixture runs the real script and fakes its detached spawn.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as ElectronApp from "./ElectronApp.ts";
import * as ElectronUpdater from "./ElectronUpdater.ts";
import * as ForkUpdater from "./ForkUpdater.ts";

vi.mock("node:child_process", { spy: true });

const TOKEN = "gho_secret";
const ZIP_BYTES = new TextEncoder().encode("the zip archive");
const ZIP_SHA256 = NodeCrypto.createHash("sha256").update(ZIP_BYTES).digest("hex");

const MANIFEST = {
  version: "0.1.6-martin.42",
  zipUrl: "T3-Code.zip",
  sha256: ZIP_SHA256,
  dmgUrl: "T3-Code.dmg",
  releasedBy: "Martin",
  notes: "Fixes",
  publishedAt: "2026-11-01T08:00:00Z",
};

interface FixtureOptions {
  readonly manifest?: unknown;
  readonly appVersion?: string;
  readonly zipBytes?: Uint8Array<ArrayBuffer>;
  readonly releaseStatus?: number;
  readonly ghExitCode?: number;
  /** The bundle's folder under the temp root. */
  readonly bundleFolder?: string;
  readonly bundleParentMode?: number;
}

const encoder = new TextEncoder();

function processHandle(output: string, exitCode: number) {
  const stdout = output.length === 0 ? Stream.empty : Stream.make(encoder.encode(output));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    stdout,
    stderr: Stream.empty,
    all: stdout,
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
    exitStatus: Effect.succeed({
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(exitCode),
    }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
}

const layerElectronApp = (onQuit: () => void) =>
  Layer.succeed(ElectronApp.ElectronApp, {
    metadata: Effect.die("unexpected metadata read"),
    name: Effect.succeed("T3 Code"),
    systemLocale: Effect.succeed("en-US"),
    preferredSystemLanguages: Effect.succeed(["en-US"]),
    whenReady: Effect.void,
    requestSingleInstanceLock: () => Effect.succeed(true),
    quit: Effect.sync(onQuit),
    exit: () => Effect.void,
    relaunch: () => Effect.void,
    setPath: () => Effect.void,
    setName: () => Effect.void,
    setAboutPanelOptions: () => Effect.void,
    setAppUserModelId: () => Effect.void,
    getAppMetrics: Effect.succeed([]),
    setAsDefaultProtocolClient: () => Effect.succeed(true),
    setDesktopName: () => Effect.void,
    setDockIcon: () => Effect.void,
    appendCommandLineSwitch: () => Effect.void,
    onBeforeQuitForUpdate: () => Effect.void,
    removeCommandLineSwitch: () => Effect.void,
    on: () => Effect.void,
  } satisfies ElectronApp.ElectronApp["Service"]);

const withFixture = <A, E>(
  options: FixtureOptions,
  run: (fixture: {
    readonly updater: ElectronUpdater.ElectronUpdater["Service"];
    readonly bundlePath: string;
    readonly stagedDirectory: string;
    readonly stateDir: string;
    readonly events: Array<readonly [string, unknown]>;
    readonly requests: Array<HttpClientRequest.HttpClientRequest>;
    readonly quits: () => number;
    readonly shellEnvironmentInstalls: () => number;
  }) => Effect.Effect<A, E, Scope.Scope | FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fork-updater-" });
    const bundleParent = path.join(root, options.bundleFolder ?? "Applications");
    const bundlePath = path.join(bundleParent, "T3 Code (Open Source).app");
    const resourcesPath = path.join(bundlePath, "Contents", "Resources");
    yield* fileSystem.makeDirectory(resourcesPath, { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(resourcesPath, "fork-update.json"),
      JSON.stringify({ repository: "owner/repo", releasedBy: "Martin" }),
    );
    if (options.bundleParentMode !== undefined) {
      yield* fileSystem.chmod(bundleParent, options.bundleParentMode);
      yield* Effect.addFinalizer(() => fileSystem.chmod(bundleParent, 0o755).pipe(Effect.ignore));
    }

    const requests: Array<HttpClientRequest.HttpClientRequest> = [];
    const manifestBody = JSON.stringify(options.manifest ?? MANIFEST);
    const zipBytes = options.zipBytes ?? ZIP_BYTES;
    const layerHttpClient = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          requests.push(request);
          const respond = (response: Response) => HttpClientResponse.fromWeb(request, response);
          switch (request.url) {
            case "https://api.github.com/repos/owner/repo/releases/latest":
              return respond(
                Response.json(
                  {
                    assets: [
                      { id: 1, name: "latest.json", size: manifestBody.length },
                      { id: 2, name: "T3-Code.zip", size: ZIP_BYTES.byteLength },
                    ],
                  },
                  { status: options.releaseStatus ?? 200 },
                ),
              );
            case "https://api.github.com/repos/owner/repo/releases/assets/1":
              return respond(
                new Response(null, {
                  status: 302,
                  headers: { location: "https://storage.example/manifest" },
                }),
              );
            case "https://api.github.com/repos/owner/repo/releases/assets/2":
              return respond(
                new Response(null, {
                  status: 302,
                  headers: { location: "https://storage.example/zip" },
                }),
              );
            case "https://storage.example/manifest":
              return respond(new Response(manifestBody));
            case "https://storage.example/zip":
              return respond(new Response(zipBytes));
            default:
              return respond(new Response(null, { status: 500 }));
          }
        }),
      ),
    );

    // `ditto` is faked by writing the app the archive would hold.
    const layerSpawner = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        const standard = command as ChildProcess.StandardCommand;
        if (standard.command === "gh") {
          return Effect.succeed(processHandle(`${TOKEN}\n`, options.ghExitCode ?? 0));
        }
        const lastArg = standard.args.at(-1) ?? "";
        const destination = typeof lastArg === "string" ? lastArg : Redacted.value(lastArg);
        return fileSystem
          .makeDirectory(path.join(destination, "T3 Code (Open Source).app"), { recursive: true })
          .pipe(Effect.as(processHandle("", 0)), Effect.orDie);
      }),
    );

    let quits = 0;
    let shellEnvironmentInstalls = 0;
    const stateDirRoot = path.join(root, "t3-home");
    const layerEnvironment = DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: root,
      platform: "darwin",
      processArch: "arm64",
      appVersion: options.appVersion ?? "0.1.6-martin.41",
      appPath: path.join(resourcesPath, "app.asar"),
      isPackaged: true,
      resourcesPath,
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: stateDirRoot })),
      ),
    );

    const environment = yield* DesktopEnvironment.DesktopEnvironment.pipe(
      Effect.provide(layerEnvironment),
    );
    const events: Array<readonly [string, unknown]> = [];
    const updater = yield* ElectronUpdater.ElectronUpdater.pipe(
      Effect.provide(
        ForkUpdater.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              layerElectronApp(() => {
                quits += 1;
              }),
              layerEnvironment,
              layerHttpClient,
              layerSpawner,
              Layer.succeed(DesktopShellEnvironment.DesktopShellEnvironment, {
                installIntoProcess: Effect.sync(() => {
                  shellEnvironmentInstalls += 1;
                  return true;
                }),
                awaitDiscovery: Effect.succeed(true),
                awaitUserShellDiscovery: Effect.succeed(true),
                discoveryFinished: Effect.succeed(true),
                updates: Stream.empty,
              }),
            ),
          ),
        ),
      ),
    );
    for (const name of [
      "update-available",
      "update-not-available",
      "download-progress",
      "update-downloaded",
    ]) {
      yield* updater.on(name, (payload: unknown) => {
        events.push([name, payload]);
      });
    }

    return yield* run({
      updater,
      bundlePath,
      stagedDirectory: path.join(bundleParent, ".t3-fork-update"),
      stateDir: environment.stateDir,
      events,
      requests,
      quits: () => quits,
      shellEnvironmentInstalls: () => shellEnvironmentInstalls,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const eventNames = (events: ReadonlyArray<readonly [string, unknown]>) =>
  events.map(([name]) => name);

describe("isUnswappableBundlePath", () => {
  it.each([
    ["/Applications/T3 Code.app", false],
    ["/Users/friend/Applications/T3 Code (Open Source).app", false],
    ["/Volumes/T3 Code/T3 Code.app", true],
    ["/private/var/folders/x/AppTranslocation/ABC/d/T3 Code.app", true],
    ["/opt/electron", true],
  ] as const)("%s gives %s", (bundlePath, expected) => {
    assert.equal(ForkUpdater.isUnswappableBundlePath(bundlePath), expected);
  });
});

describe("ForkUpdater", () => {
  describe("checkForUpdates", () => {
    it.effect("offers a newer release with its notes", () =>
      withFixture({}, ({ updater, events }) =>
        Effect.gen(function* () {
          yield* updater.checkForUpdates(false);
          assert.deepEqual(events, [
            [
              "update-available",
              {
                version: "0.1.6-martin.42",
                releaseNotes: "Fixes",
                releaseDate: "2026-11-01T08:00:00Z",
              },
            ],
          ]);
        }),
      ),
    );

    it.effect("reports no update for an equal version", () =>
      withFixture({ appVersion: "0.1.6-martin.42" }, ({ updater, events }) =>
        Effect.gen(function* () {
          yield* updater.checkForUpdates(false);
          assert.deepEqual(eventNames(events), ["update-not-available"]);
        }),
      ),
    );

    it.effect("sends the token to GitHub and never to the storage host", () =>
      withFixture({}, ({ updater, requests, shellEnvironmentInstalls }) =>
        Effect.gen(function* () {
          yield* updater.checkForUpdates(false);
          // A GUI app's PATH lacks Homebrew, so `gh` needs the login shell's PATH first.
          assert.isAbove(shellEnvironmentInstalls(), 0);
          for (const request of requests) {
            const authorization = request.headers["authorization"];
            if (request.url.startsWith("https://api.github.com/")) {
              assert.equal(authorization, `Bearer ${TOKEN}`);
              assert.equal(request.headers["user-agent"], "t3-code-desktop");
            } else {
              assert.isUndefined(authorization);
            }
          }
          assert.isTrue(requests.some((request) => request.url.includes("storage.example")));
        }),
      ),
    );

    it.effect.each([
      ["gh is not signed in", { ghExitCode: 1 }],
      ["the account has no repo access", { releaseStatus: 404 }],
    ] satisfies ReadonlyArray<readonly [string, FixtureOptions]>)(
      "tells the user to sign in when %s",
      ([, options]) =>
        withFixture(options, ({ updater }) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(updater.checkForUpdates(false));
            assert.equal(error.message, "Run `gh auth login` with the account Martin invited");
            assert.notInclude(String(error.message), TOKEN);
          }),
        ),
    );

    it.effect("fails on a malformed manifest without an offer", () =>
      withFixture({ manifest: { version: "nonsense" } }, ({ updater, events }) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(updater.checkForUpdates(false));
          assert.equal(error.message, "The latest release is not valid. Try again later.");
          assert.deepEqual(events, []);
        }),
      ),
    );
  });

  describe("downloadUpdate", () => {
    it.effect("verifies, stages the app, and reports progress", () =>
      withFixture({}, ({ updater, events, stagedDirectory, stateDir, requests }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          yield* updater.checkForUpdates(false);
          yield* updater.downloadUpdate;

          const names = eventNames(events);
          assert.include(names, "download-progress");
          assert.equal(names.at(-1), "update-downloaded");
          assert.deepEqual(events.at(-1), ["update-downloaded", { version: "0.1.6-martin.42" }]);
          assert.deepEqual(yield* fileSystem.readDirectory(stagedDirectory), [
            "T3 Code (Open Source).app",
          ]);
          assert.deepEqual(yield* fileSystem.readDirectory(`${stateDir}/fork-update`), []);
          const zipRequest = requests.find((request) => request.url.endsWith("/zip"));
          assert.isUndefined(zipRequest?.headers["authorization"]);
        }),
      ),
    );

    it.effect("deletes the file and keeps the bundle on a hash mismatch", () =>
      withFixture(
        { zipBytes: encoder.encode("truncated") },
        ({ updater, events, bundlePath, stagedDirectory, stateDir }) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            yield* updater.checkForUpdates(false);
            const error = yield* Effect.flip(updater.downloadUpdate);

            assert.instanceOf(error, ElectronUpdater.ElectronUpdaterDownloadUpdateError);
            assert.include(error.message, "failed verification");
            assert.notInclude(eventNames(events), "update-downloaded");
            assert.deepEqual(yield* fileSystem.readDirectory(`${stateDir}/fork-update`), []);
            assert.isFalse(yield* fileSystem.exists(stagedDirectory));
            assert.isTrue(yield* fileSystem.exists(`${bundlePath}/Contents/Resources`));
          }),
      ),
    );

    it.effect("refuses a translocated app before any download", () =>
      withFixture({ bundleFolder: "AppTranslocation/ABC/d" }, ({ updater, requests }) =>
        Effect.gen(function* () {
          yield* updater.checkForUpdates(false);
          const before = requests.length;
          const error = yield* Effect.flip(updater.downloadUpdate);
          assert.equal(error.message, "Move T3 Code to Applications first");
          assert.equal(requests.length, before);
        }),
      ),
    );

    it.effect("refuses a folder it cannot write to before any download", () =>
      withFixture({ bundleParentMode: 0o555 }, ({ updater, requests }) =>
        Effect.gen(function* () {
          yield* updater.checkForUpdates(false);
          const before = requests.length;
          const error = yield* Effect.flip(updater.downloadUpdate);
          assert.include(error.message, "Move T3 Code to Applications first");
          assert.include(error.message, "cannot write");
          assert.equal(requests.length, before);
        }),
      ),
    );
  });

  describe("quitAndInstall", () => {
    it.effect("fails when nothing is staged and does not quit", () =>
      withFixture({}, ({ updater, quits }) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(
            updater.quitAndInstall({ isSilent: true, isForceRunAfter: true }),
          );
          assert.instanceOf(error, ElectronUpdater.ElectronUpdaterQuitAndInstallError);
          assert.equal(quits(), 0);
        }),
      ),
    );

    it.effect("starts a detached script that outlives the app, then quits", () =>
      withFixture({}, ({ updater, bundlePath, stagedDirectory, quits }) =>
        Effect.gen(function* () {
          yield* updater.checkForUpdates(false);
          yield* updater.downloadUpdate;

          const child = Object.assign(new NodeEvents.EventEmitter(), { unref: vi.fn() });
          const spawn = vi.mocked(NodeChildProcess.spawn).mockImplementationOnce((() => {
            queueMicrotask(() => child.emit("spawn"));
            return child;
          }) as unknown as typeof NodeChildProcess.spawn);
          yield* updater.quitAndInstall({ isSilent: true, isForceRunAfter: true });

          const [command, args, options] = spawn.mock.lastCall as unknown as [
            string,
            ReadonlyArray<string>,
            NodeChildProcess.SpawnOptions,
          ];
          assert.equal(command, "/bin/sh");
          assert.deepEqual(args.slice(3, 6), [
            String(process.pid),
            `${stagedDirectory}/T3 Code (Open Source).app`,
            bundlePath,
          ]);
          assert.isTrue(options.detached);
          assert.equal(options.stdio, "ignore");
          assert.equal(child.unref.mock.calls.length, 1);
          assert.equal(quits(), 1);
        }),
      ),
    );
  });

  describe("swap script", () => {
    const runSwap = (input: { readonly stagedExists: boolean }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3 fork swap " });
        const target = path.join(root, "T3 Code (Open Source).app");
        const stagedDirectory = path.join(root, ".t3-fork-update");
        const staged = path.join(stagedDirectory, "T3 Code (Open Source).app");
        const log = path.join(root, "swap.log");
        const bin = path.join(root, "bin");
        const opened = path.join(root, "opened");

        yield* fileSystem.makeDirectory(target);
        yield* fileSystem.writeFileString(path.join(target, "version"), "old");
        yield* fileSystem.makeDirectory(stagedDirectory);
        if (input.stagedExists) {
          yield* fileSystem.makeDirectory(staged);
          yield* fileSystem.writeFileString(path.join(staged, "version"), "new");
        }
        yield* fileSystem.makeDirectory(bin);
        const fakeOpen = path.join(bin, "open");
        yield* fileSystem.writeFileString(fakeOpen, `#!/bin/sh\nprintf '%s' "$1" >> "${opened}"\n`);
        yield* fileSystem.chmod(fakeOpen, 0o755);
        const fakeXattr = path.join(bin, "xattr");
        yield* fileSystem.writeFileString(fakeXattr, "#!/bin/sh\nexit 0\n");
        yield* fileSystem.chmod(fakeXattr, 0o755);

        // A pid that already exited, so the script skips its wait.
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const deadPid = yield* Effect.scoped(
          spawner
            .spawn(ChildProcess.make("/usr/bin/true", []))
            .pipe(
              Effect.flatMap((child) =>
                child.exitCode.pipe(Effect.as(child.pid as unknown as number)),
              ),
            ),
        );

        const exitCode = yield* Effect.scoped(
          spawner
            .spawn(
              ChildProcess.make(
                "/bin/sh",
                [
                  "-c",
                  ForkUpdater.FORK_SWAP_SCRIPT,
                  "t3-fork-swap",
                  String(deadPid),
                  staged,
                  target,
                  log,
                ],
                {
                  env: { PATH: `${bin}:/usr/bin:/bin` },
                  stdin: "ignore",
                  stdout: "ignore",
                  stderr: "ignore",
                },
              ),
            )
            .pipe(Effect.flatMap((child) => child.exitCode)),
        );

        return {
          exitCode,
          target,
          version: yield* fileSystem.readFileString(path.join(target, "version")),
          opened: yield* fileSystem.readFileString(opened),
          rootEntries: yield* fileSystem.readDirectory(root),
        };
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

    it.live("replaces the target at a path with spaces and relaunches it", () =>
      Effect.gen(function* () {
        const result = yield* runSwap({ stagedExists: true });
        assert.equal(result.exitCode, 0);
        assert.equal(result.version, "new");
        assert.equal(result.opened, result.target);
        assert.notInclude(result.rootEntries, ".t3-fork-update-backup");
        assert.notInclude(result.rootEntries, ".t3-fork-update");
      }),
    );

    it.live("restores and relaunches the old bundle when the move fails", () =>
      Effect.gen(function* () {
        const result = yield* runSwap({ stagedExists: false });
        assert.equal(result.exitCode, 1);
        assert.equal(result.version, "old");
        assert.equal(result.opened, result.target);
        assert.notInclude(result.rootEntries, ".t3-fork-update-backup");
      }),
    );
  });
});
