import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type {
  AgentChange,
  AgentChanges as AgentChangesData,
} from "@t3tools/contracts/agentChanges";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as AgentChanges from "./agentChanges.ts";
import * as ServerConfig from "./config.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Sqlite from "./persistence/Sqlite.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";

const APP = ProjectId.make("project-app");
const THREAD = ThreadId.make("thread-1");
const WORDS = {
  title: "The search finds names without accents",
  why: "People type names without accents and found nothing.",
  touches: ["Search"],
  tested: ["Searched for Novak and got Novák"],
  pictures: [],
  link: null,
};

const git = Effect.fn(function* (cwd: string, ...args: ReadonlyArray<string>) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const result = yield* runner.run({
    command: "git",
    args: ["-C", cwd, "-c", "user.name=Agent", "-c", "user.email=agent@example.com", ...args],
    env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  assert.strictEqual(result.code, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
});

const commit = Effect.fn(function* (cwd: string, file: string, text: string, subject: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(`${cwd}/${file}`, text);
  yield* git(cwd, "add", file);
  yield* git(cwd, "commit", "-m", subject);
  return yield* git(cwd, "rev-parse", "HEAD");
});

/** A bare remote with these branches, its clone in `app`, and a worktree on `feat/search`. */
const practice = Effect.fn(function* (branches: ReadonlyArray<string> = ["main", "dev"]) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "agent-changes-test-" }),
  );
  const [remote, app, worktree] = ["remote.git", "app", "worktree"].map((name) =>
    path.join(root, name),
  ) as [string, string, string];
  yield* git(root, "init", "--bare", "-b", branches[0] ?? "main", remote);
  yield* git(root, "init", "-b", "main", app);
  yield* commit(app, "README.md", "hello\n", "First");
  for (const branch of branches) {
    if (branch !== "main") yield* git(app, "branch", branch);
  }
  if (branches.length > 0) {
    yield* git(app, "remote", "add", "origin", remote);
    yield* git(app, "push", "origin", ...branches);
    yield* git(app, "remote", "set-head", "origin", "--auto");
  }
  yield* git(app, "worktree", "add", "-b", "feat/search", worktree);
  return { root, remote, app, worktree };
});

type World = Effect.Success<ReturnType<typeof practice>>;

/** Runs with a service that starts on this T3 home, as a server start does. */
const started = <A, E, R>(
  { root, app }: World,
  body: Effect.Effect<A, E, R>,
  projects: Readonly<Record<string, string>> = { [APP]: app },
) =>
  Effect.gen(function* () {
    const store = yield* ProjectStore.ProjectStoreV2;
    const at = "2026-12-31T00:00:00.000Z";
    for (const [sequence, [id, workspaceRoot]] of Object.entries(projects).entries()) {
      const projectId = ProjectId.make(id);
      yield* store.apply({
        sequence,
        eventId: EventId.make(`event-${sequence}`),
        aggregateKind: "project",
        aggregateId: projectId,
        type: "project.created",
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: id,
          workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
        },
      });
    }
    return yield* body;
  }).pipe(
    Effect.provide(
      AgentChanges.layer.pipe(
        Layer.provideMerge(ProjectStore.layer),
        Layer.provide(
          Layer.mergeAll(
            Sqlite.layerMemory,
            RepositoryIdentityResolver.layer,
            VcsProcess.layer,
            NodeCrypto.layerSecureRandom,
          ),
        ),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), `${root}/home`)),
      ),
    ),
  );

const report = (
  checkout: string,
  more: { readonly live?: boolean; readonly title?: string } = {},
) =>
  AgentChanges.AgentChangesService.pipe(
    Effect.flatMap((service) =>
      service.report({ ...WORDS, live: false, threadId: THREAD, checkout, ...more }),
    ),
    Effect.map(({ change }) => change),
  );

const listNow = AgentChanges.AgentChangesService.pipe(
  Effect.flatMap((service) => Stream.runHead(service.subscribe())),
  Effect.map(Option.getOrThrow),
);

/** Someone looks at the list. Each take waits for the next different list. */
const watch = Effect.gen(function* () {
  const service = yield* AgentChanges.AgentChangesService;
  const seen = yield* Queue.unbounded<AgentChangesData>();
  yield* service.subscribe().pipe(
    Stream.runForEach((list) => Queue.offer(seen, list)),
    Effect.forkScoped,
  );
  return seen;
});

const only = (list: AgentChangesData): AgentChange => {
  assert.lengthOf(list.changes, 1);
  return list.changes[0]!;
};

it.layer(
  Layer.mergeAll(NodeServices.layer, ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer))),
)("AgentChangesService", (it) => {
  it.effect("follows a plain landing from ready to dev to live", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "search.ts", "accents\n", "Search without accents");
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          const reported = yield* report(world.worktree);
          assert.deepInclude(reported, { ...WORDS, stage: "ready", branch: "feat/search" });
          const seen = yield* watch;
          const first = yield* Queue.take(seen);
          assert.deepStrictEqual(only(first), reported);
          assert.deepStrictEqual(first.projects, {
            [APP]: { dev: "dev", production: "main", locked: true },
          });

          yield* service.edit({ type: "order", ids: [reported.id], target: "dev" });
          assert.strictEqual(only(yield* Queue.take(seen)).ordered?.target, "dev");
          yield* git(world.app, "push", "origin", "feat/search:dev");
          // The checkout is gone after a landing, so the stage cannot depend on it.
          yield* git(world.app, "worktree", "remove", world.worktree);
          yield* TestClock.adjust("30 seconds");
          assert.deepInclude(only(yield* Queue.take(seen)), { stage: "dev", ordered: null });

          yield* git(world.app, "push", "origin", "feat/search:main");
          yield* TestClock.adjust("30 seconds");
          assert.strictEqual(only(yield* Queue.take(seen)).stage, "live");
        }),
      );
      // A live change stays for a week. No one looks here, so no refresh runs 23 000 times.
      yield* TestClock.adjust("6 days");
      assert.strictEqual(only(yield* started(world, listNow)).stage, "live");
      yield* TestClock.adjust("2 days");
      assert.deepStrictEqual((yield* started(world, listNow)).changes, []);
    }),
  );

  it.effect("knows a rebased landing by its patch", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      const head = yield* commit(world.worktree, "search.ts", "accents\n", "Search");
      yield* git(world.app, "checkout", "dev");
      yield* commit(world.app, "other.ts", "other\n", "Other work");
      yield* git(world.app, "cherry-pick", head);
      yield* started(
        world,
        Effect.gen(function* () {
          assert.strictEqual((yield* report(world.worktree)).stage, "ready");
          yield* git(world.app, "push", "origin", "dev");
          assert.strictEqual(only(yield* listNow).stage, "dev");
        }),
      );
    }),
  );

  it.effect("knows a landing that squashed two commits into one", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "search.ts", "accents\n", "Search");
      yield* commit(world.worktree, "README.md", "hello search\n", "Words");
      yield* git(world.app, "checkout", "dev");
      yield* commit(world.app, "other.ts", "other\n", "Other work");
      yield* started(
        world,
        Effect.gen(function* () {
          assert.strictEqual((yield* report(world.worktree)).stage, "ready");
          yield* git(world.app, "merge", "--squash", "feat/search");
          yield* git(world.app, "commit", "-m", "Search (#1)");
          yield* git(world.app, "push", "origin", "dev");
          assert.strictEqual(only(yield* listNow).stage, "dev");
        }),
      );
    }),
  );

  it.effect("knows a landing that a conflict changed by the push that the lock let through", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "README.md", "hello search\n", "Search");
      yield* git(world.app, "checkout", "dev");
      const sha = yield* commit(world.app, "README.md", "hello dev and search\n", "Both");
      const push = {
        threadId: THREAD,
        projectId: APP,
        checkout: world.app,
        sha,
        target: "dev",
      } as const;
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          const reported = yield* report(world.worktree);
          yield* service.pushRefused(push);
          yield* service.edit({ type: "order", ids: [reported.id], target: "dev" });
          const seen = yield* watch;
          const stages = Effect.map(Queue.take(seen), ({ changes }) =>
            changes.map(({ title, stage, asked }) => [title, stage, asked?.target]),
          );
          assert.deepStrictEqual(yield* stages, [
            ["Both", "ready", "dev"],
            [WORDS.title, "ready", undefined],
          ]);
          yield* service.pushAllowed(push);
          assert.deepStrictEqual(yield* stages, [
            ["Both", "ready", undefined],
            [WORDS.title, "ready", undefined],
          ]);
          // The push itself still runs when the lock lets it through.
          yield* git(world.app, "push", "origin", "dev");
          yield* TestClock.adjust("5 seconds");
          assert.deepStrictEqual(yield* stages, [
            ["Both", "dev", undefined],
            [WORDS.title, "dev", undefined],
          ]);
        }),
      );
    }),
  );

  it.effect("does not call a change live when the user ships dev without it", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "search.ts", "accents\n", "Search");
      yield* git(world.app, "checkout", "dev");
      const sha = yield* commit(world.app, "other.ts", "other\n", "Other work");
      const push = { threadId: THREAD, projectId: APP, checkout: world.app, sha } as const;
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          const { id } = yield* report(world.worktree);
          const stage = Effect.map(listNow, (list) => only(list).stage);
          // Nobody ordered this change. The second push reads what the first one left.
          yield* service.pushAllowed({ ...push, target: "production" });
          yield* git(world.app, "push", "origin", "dev:main", "dev");
          yield* service.pushAllowed({ ...push, target: "dev" });
          assert.strictEqual(yield* stage, "ready");
          // It is ordered, but these pushes send only what is there already.
          yield* service.edit({ type: "order", ids: [id], target: "production" });
          yield* service.pushAllowed({ ...push, target: "dev" });
          yield* service.pushAllowed({ ...push, target: "production" });
          assert.strictEqual(yield* stage, "ready");
        }),
      );
    }),
  );

  it.effect("makes one entry from Git for refused pushes that nobody described", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "a.ts", "a\n", "Add a");
      yield* commit(world.worktree, "b.ts", "b\n", "Add b");
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          const refused = service.pushRefused({
            threadId: THREAD,
            projectId: APP,
            checkout: world.worktree,
            sha: "HEAD",
            target: "dev",
          });
          yield* refused;
          const made = only(yield* listNow);
          assert.deepInclude(made, {
            title: "Add b",
            why: "",
            touches: ["2 files"],
            branch: "feat/search",
            stage: "ready",
          });
          assert.strictEqual(made.asked?.target, "dev");

          // The agent rewrites the commit and tries again.
          yield* git(world.worktree, "commit", "--amend", "-m", "Add b again");
          yield* refused;
          assert.deepInclude(only(yield* listNow), { id: made.id, title: "Add b again" });

          const described = yield* report(world.worktree);
          assert.deepInclude(described, { ...WORDS, id: made.id, asked: null });
          yield* refused;
          const asked = only(yield* listNow);
          assert.deepInclude(asked, { ...WORDS, id: made.id });
          assert.strictEqual(asked.asked?.target, "dev");
        }),
      );
    }),
  );

  it.effect("asks for the new work, not for what is on dev already", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "a.ts", "a\n", "Add a");
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          yield* report(world.worktree);
          yield* git(world.app, "push", "origin", "feat/search:dev");
          yield* commit(world.worktree, "b.ts", "b\n", "Add b");
          yield* service.pushRefused({
            threadId: THREAD,
            projectId: APP,
            checkout: world.worktree,
            sha: "HEAD",
            target: "dev",
          });
          assert.deepStrictEqual(
            (yield* listNow).changes.map(({ title, stage, asked }) => [
              title,
              stage,
              asked?.target,
            ]),
            [
              ["Add b", "ready", "dev"],
              [WORDS.title, "dev", undefined],
            ],
          );
        }),
      );
    }),
  );

  it.effect("keeps what is on dev when the same branch brings the next change", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "a.ts", "a\n", "Add a");
      yield* started(
        world,
        Effect.gen(function* () {
          const rows = Effect.map(listNow, ({ changes }) =>
            changes.map(({ title, stage }) => [title, stage]),
          );
          yield* report(world.worktree, { title: "Menu" });
          yield* commit(world.worktree, "a.ts", "a and b\n", "Fix a");
          yield* report(world.worktree, { title: "Better menu" });
          assert.deepStrictEqual(yield* rows, [["Better menu", "ready"]]);

          yield* git(world.app, "push", "origin", "feat/search:dev");
          yield* commit(world.worktree, "b.ts", "b\n", "Add b");
          yield* report(world.worktree, { title: "Prices" });
          assert.deepStrictEqual(yield* rows, [
            ["Prices", "ready"],
            ["Better menu", "dev"],
          ]);
        }),
      );
    }),
  );

  it.effect("leaves a change on dev when it asks for production next", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "a.ts", "a\n", "feat(shop): add opening hours");
      yield* git(world.app, "push", "origin", "feat/search:dev");
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          yield* service.pushRefused({
            threadId: THREAD,
            projectId: APP,
            checkout: world.worktree,
            sha: "HEAD",
            target: "production",
          });
          const { title, stage, asked } = only(yield* listNow);
          assert.deepStrictEqual(
            [title, stage, asked?.target],
            ["Add opening hours", "dev", "production"],
          );
        }),
      );
    }),
  );

  it.effect.each([
    { name: "the remote starts on dev", branches: ["dev", "main"], dev: "dev", production: "main" },
    { name: "develop", branches: ["main", "develop"], dev: "develop", production: "main" },
    { name: "no dev branch", branches: ["master"], dev: null, production: "master" },
    { name: "only dev", branches: ["dev"], dev: "dev", production: null },
    { name: "another name", branches: ["trunk", "main"], dev: null, production: "trunk" },
  ])("finds the branches: $name", ({ branches, dev, production }) =>
    Effect.gen(function* () {
      const world = yield* practice(branches);
      const place = yield* started(
        world,
        Effect.flatMap(AgentChanges.AgentChangesService, (service) =>
          service.placeOf(world.worktree),
        ),
      );
      assert.deepStrictEqual(place, {
        projectId: APP,
        locked: true,
        branch: "feat/search",
        dev,
        production,
      });
    }),
  );

  it.effect("keeps a project without a remote out of the lock, and still lists its changes", () =>
    Effect.gen(function* () {
      const world = yield* practice([]);
      yield* commit(world.worktree, "a.ts", "a\n", "Add a");
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          assert.isNull(yield* service.placeOf(world.worktree));
          assert.isNull(yield* service.placeOf(world.root));
          assert.strictEqual((yield* report(world.worktree)).stage, "ready");
          assert.strictEqual((yield* report(world.worktree, { live: true })).stage, "live");
          const list = yield* listNow;
          assert.strictEqual(only(list).saidLive, true);
          assert.deepStrictEqual(list.projects, {});
        }),
      );
    }),
  );

  it.effect("picks one project when two share a repository, also from another clone", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      const fs = yield* FileSystem.FileSystem;
      const inner = `${world.app}/packages/inner`;
      const clone = `${world.root}/clone`;
      yield* fs.makeDirectory(inner, { recursive: true });
      yield* git(world.root, "clone", world.remote, clone);
      for (const repository of [world.app, clone]) {
        yield* git(repository, "remote", "set-url", "origin", "https://github.com/acme/app.git");
      }
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          const projectOf = (folder: string) =>
            Effect.map(service.placeOf(folder), (place) => place?.projectId);
          assert.strictEqual(yield* projectOf(world.app), APP);
          assert.strictEqual(yield* projectOf(inner), "project-inner");
          assert.strictEqual(yield* projectOf(world.worktree), APP);
          assert.strictEqual(yield* projectOf(clone), APP);
        }),
        { [APP]: world.app, "project-inner": inner },
      );
    }),
  );

  it.effect("refuses a report that the user could not follow", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      const fs = yield* FileSystem.FileSystem;
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          const refusal = (more: { checkout?: string; pictures?: ReadonlyArray<string> }) =>
            service
              .report({
                ...WORDS,
                threadId: THREAD,
                checkout: world.worktree,
                live: false,
                ...more,
              })
              .pipe(
                Effect.flip,
                Effect.map(({ message }) => message),
              );
          assert.include(yield* refusal({ checkout: world.root }), "T3 Code project");
          assert.include(yield* refusal({ checkout: "worktree" }), "absolute");
          assert.include(yield* refusal({ pictures: [`${world.root}/none.png`] }), "none.png");
          const hasUncommitted = service
            .report({ ...WORDS, threadId: THREAD, checkout: world.worktree, live: false })
            .pipe(Effect.map(({ uncommitted }) => uncommitted));
          yield* fs.writeFileString(`${world.worktree}/new.ts`, "untracked files are fine\n");
          assert.isFalse(yield* hasUncommitted);
          // Another agent may work in the same checkout, so its edits must not block the report.
          yield* fs.writeFileString(`${world.worktree}/README.md`, "changed\n");
          assert.isTrue(yield* hasUncommitted);
        }),
      );
    }),
  );

  it.effect("keeps the user's edits over a restart", () =>
    Effect.gen(function* () {
      const world = yield* practice();
      yield* commit(world.worktree, "a.ts", "a\n", "Add a");
      const saved = yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          const { id } = yield* report(world.worktree);
          yield* service.edit({ type: "lock", projectId: APP, locked: false });
          yield* service.edit({ type: "order", ids: [id], target: "production" });
          assert.strictEqual((yield* service.placeOf(world.app))?.locked, false);
          return yield* listNow;
        }),
      );
      assert.strictEqual(only(saved).ordered?.target, "production");
      assert.strictEqual(saved.projects[APP]?.locked, false);
      yield* started(
        world,
        Effect.gen(function* () {
          const service = yield* AgentChanges.AgentChangesService;
          assert.deepStrictEqual(yield* listNow, saved);
          const { id } = only(saved);
          yield* service.edit({ type: "order", ids: [id], target: null });
          assert.isNull(only(yield* listNow).ordered);
          yield* service.edit({ type: "remove", id });
          yield* service.edit({ type: "lock", projectId: APP, locked: true });
          const list = yield* listNow;
          assert.deepStrictEqual(list.changes, []);
          assert.strictEqual(list.projects[APP]?.locked, true);
        }),
      );
    }),
  );
});
