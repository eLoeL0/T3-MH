import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import { claudePushGuard } from "./orchestration-v2/Adapters/claudePushGuard.ts";
import * as PushLock from "./pushLock.ts";
import * as PushLockHook from "./pushLockHook.ts";

/** A lock that opens for everything but `dev`, and remembers what it was asked. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "push lock's test-" });
  const questions: Array<PushLock.PushQuestion> = [];
  const lock = Layer.succeed(
    PushLock.PushLock,
    PushLock.PushLock.of({
      ask: (question) =>
        Effect.sync(() => {
          questions.push(question);
          return question.wants.type === "refs" &&
            question.wants.refs.some(({ remoteRef }) => remoteRef === "refs/heads/dev")
            ? { allowed: false, message: "The user did not order this.\nStop." }
            : { allowed: true };
        }),
    }),
  );
  const services = yield* Layer.build(
    HttpRouter.serve(PushLockHook.routeLayer, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provide(lock),
      Layer.provideMerge(PushLockHook.layer),
      Layer.provideMerge(Layer.merge(NodeHttpServer.layerTest, NodeCrypto.layerSecureRandom)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
    ),
  );
  const { environment } = yield* PushLockHook.PushLockHook.pipe(Effect.provide(services));
  const env = Object.fromEntries(
    Object.entries(environment).map(([name, value]) => [name, Redacted.value(value)]),
  );
  const repo = path.join(baseDir, "work tree");
  const git = Effect.fnUntraced(function* (
    args: ReadonlyArray<string>,
    extra: Record<string, string> = {},
  ) {
    const child = yield* spawner.spawn(
      ChildProcess.make("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
        cwd: (yield* fs.exists(repo)) ? repo : baseDir,
        env: { ...env, T3CODE_THREAD_ID: "thread:a", ...extra },
        extendEnv: true,
      }),
    );
    const [output, exitCode] = yield* Effect.all(
      [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
      { concurrency: 2 },
    );
    return { output, exitCode: Number(exitCode) };
  }, Effect.scoped);
  yield* git(["init", "--bare", "-b", "main", "remote.git"]);
  yield* git(["init", "-b", "feat/x", repo]);
  yield* git(["remote", "add", "origin", "../remote.git"]);
  yield* git(["commit", "--allow-empty", "-m", "One"]);
  // The project's own hook, which must go on working.
  const own = path.join(repo, ".git", "hooks", "pre-push");
  yield* fs.writeFileString(own, "#!/bin/sh\necho 'own hook ran' >&2\n");
  yield* fs.chmod(own, 0o755);
  const sha = (yield* git(["rev-parse", "HEAD"])).output.trim();
  return { env, git, questions, repo: yield* fs.realPath(repo), sha };
});

it.layer(NodeServices.layer)("PushLockHook", (it) => {
  it.effect("asks before each push, beside the project's own hook", () =>
    Effect.gen(function* () {
      const { git, questions, repo, sha } = yield* setup;

      const feature = yield* git(["push", "origin", "feat/x"]);
      assert.equal(feature.exitCode, 0, feature.output);
      assert.include(feature.output, "own hook ran");
      assert.deepEqual(questions, [
        {
          threadId: "thread:a" as never,
          checkout: repo,
          wants: { type: "refs", refs: [{ sha, remoteRef: "refs/heads/feat/x" }] },
        },
      ]);

      const dev = yield* git(["push", "origin", "HEAD:main", "HEAD:dev"]);
      assert.notEqual(dev.exitCode, 0);
      assert.include(dev.output, "The user did not order this.\nStop.");
      assert.deepEqual(
        questions[1]?.wants.type === "refs" &&
          questions[1].wants.refs.map(({ remoteRef }) => remoteRef).toSorted(),
        ["refs/heads/dev", "refs/heads/main"],
      );
      assert.notInclude((yield* git(["ls-remote", "origin"])).output, "refs/heads/dev");
    }).pipe(Effect.scoped),
  );

  it.effect("reminds the agent of the list after a commit, but not while a rebase runs", () =>
    Effect.gen(function* () {
      const { git, sha } = yield* setup;
      const empty = ["commit", "--allow-empty", "-m"];
      assert.include((yield* git([...empty, "Two"])).output, "t3_change_report");
      const rebase = yield* git(["rebase", "--no-ff", "--keep-empty", sha]);
      assert.equal(rebase.exitCode, 0, rebase.output);
      assert.notInclude(rebase.output, "t3_change_report");
      yield* git(["remote", "remove", "origin"]);
      assert.notInclude((yield* git([...empty, "Three"])).output, "t3_change_report");
    }).pipe(Effect.scoped),
  );

  it.effect("gives Claude the same answer for a tool that writes without Git", () =>
    Effect.gen(function* () {
      const { env, questions } = yield* setup;
      const guard = claudePushGuard(env, "thread:a")?.hooks[0];
      const use = (branch: string) =>
        Effect.promise(async () =>
          guard?.(
            {
              hook_event_name: "PreToolUse",
              tool_name: "mcp__github__push_files",
              tool_input: { branch },
              tool_use_id: "a",
              session_id: "a",
              transcript_path: "",
              cwd: "/work/shop",
            },
            "a",
            { signal: new AbortController().signal },
          ),
        );
      assert.deepEqual(yield* use("feat/x"), {});
      assert.deepEqual(yield* use("dev"), {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: "The user did not order this.\nStop.",
        },
      });
      assert.deepEqual(questions[1], {
        threadId: "thread:a" as never,
        checkout: "/work/shop",
        wants: { type: "refs", refs: [{ sha: "HEAD", remoteRef: "refs/heads/dev" }] },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps only the usual shared branches shut when T3 Code does not answer", () =>
    Effect.gen(function* () {
      const { git } = yield* setup;
      for (const gone of [
        { [PushLockHook.PUSH_LOCK_URL_ENV]: "http://127.0.0.1:1/api/push-lock" },
        { [PushLockHook.PUSH_LOCK_TOKEN_ENV]: "wrong" },
      ]) {
        const main = yield* git(["push", "origin", "HEAD:main"], gone);
        assert.notEqual(main.exitCode, 0);
        assert.include(main.output, "T3 Code does not answer");
        const feature = yield* git(["push", "origin", "HEAD:refs/heads/main-menu"], gone);
        assert.equal(feature.exitCode, 0, feature.output);
      }
    }).pipe(Effect.scoped),
  );
});
