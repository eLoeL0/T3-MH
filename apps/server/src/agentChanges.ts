import {
  AgentChange,
  type AgentChanges,
  type AgentChangesEdit,
  AgentChangesError,
  type AgentChangeStage,
  type AgentChangeTarget,
  type AgentChangeText,
} from "@t3tools/contracts/agentChanges";
import { IsoDateTime, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as RcRef from "effect/RcRef";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as AgentChangesGit from "./agentChangesGit.ts";
import * as ServerConfig from "./config.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import { isWithinRoot } from "./workspace/KnownWorkspaces.ts";

const MAX_CHANGES = 300;
const MAX_TITLE = 120;
const LIVE_STAYS_DAYS = 7;
const REFRESH_EVERY = "30 seconds";
/** The hook answers before the push runs, so its result shows a little later. */
const REFRESH_AFTER_PUSH = ["5 seconds", "15 seconds", "40 seconds"] as const;

export interface PushPlace {
  readonly projectId: ProjectId;
  readonly locked: boolean;
  /** Where the checkout stands. */
  readonly branch: string | null;
  readonly dev: string | null;
  readonly production: string | null;
}

export interface PushSeen {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  /** Any folder of the checkout that pushes. */
  readonly checkout: string;
  /** A commit, or a name such as `HEAD` that the checkout knows. */
  readonly sha: string;
  readonly target: AgentChangeTarget;
}

export class AgentChangesService extends Context.Service<
  AgentChangesService,
  {
    /** The list now, then the new one after each change. Stages are read from Git while someone looks. */
    readonly subscribe: () => Stream.Stream<AgentChanges>;
    readonly edit: (edit: AgentChangesEdit) => Effect.Effect<AgentChanges, AgentChangesError>;
    readonly report: (
      input: AgentChangeText & {
        readonly threadId: ThreadId;
        readonly checkout: string;
        readonly live: boolean;
      },
    ) => Effect.Effect<
      {
        readonly change: AgentChange;
        /** Tracked files in the checkout differ from the commit. They can be another agent's. */
        readonly uncommitted: boolean;
      },
      AgentChangesError
    >;
    /** The project whose repository this folder belongs to. Null: not a T3 project, or no remote. */
    readonly placeOf: (checkout: string) => Effect.Effect<PushPlace | null, AgentChangesError>;
    readonly pushRefused: (input: PushSeen) => Effect.Effect<void>;
    readonly pushAllowed: (input: PushSeen) => Effect.Effect<void>;
  }
>()("t3/agentChanges/AgentChangesService") {}

const StoredChange = Schema.Struct({
  ...AgentChange.fields,
  /** The Git folder that all worktrees share, so it outlives the one that made the change. */
  repository: Schema.String,
  head: Schema.String,
  /** What was pushed for it, when a rebase or a conflict gave it other commits. */
  landed: Schema.Struct({
    dev: Schema.optionalKey(Schema.String),
    production: Schema.optionalKey(Schema.String),
  }),
  liveAt: Schema.NullOr(IsoDateTime),
});
type StoredChange = typeof StoredChange.Type;

const Stored = Schema.Struct({
  changes: Schema.Array(StoredChange),
  unlocked: Schema.Array(ProjectId),
});
type Stored = typeof Stored.Type;

const StoredJson = Schema.fromJsonString(Stored);
const decodeStored = Schema.decodeUnknownEffect(StoredJson);
const encodeStored = Schema.encodeEffect(StoredJson);
const NOTHING: Stored = { changes: [], unlocked: [] };

const STAGES: ReadonlyArray<AgentChangeStage> = ["ready", "dev", "live"];
const further = (one: AgentChangeStage, other: AgentChangeStage) =>
  STAGES.indexOf(one) > STAGES.indexOf(other) ? one : other;
const hasArrived = (stage: AgentChangeStage, target: AgentChangeTarget) =>
  stage === "live" || stage === target;

/** What follows from the stage: a wish that came true ends, and an old live change leaves. */
const tidy = (stored: Stored, now: DateTime.Utc): Stored => {
  const oldest = DateTime.formatIso(DateTime.subtract(now, { days: LIVE_STAYS_DAYS }));
  const open = (stage: AgentChangeStage, wish: AgentChange["asked"]) =>
    wish !== null && hasArrived(stage, wish.target) ? null : wish;
  return {
    ...stored,
    changes: stored.changes
      .map((change) => ({
        ...change,
        asked: open(change.stage, change.asked),
        ordered: open(change.stage, change.ordered),
        liveAt: change.stage === "live" ? (change.liveAt ?? DateTime.formatIso(now)) : null,
      }))
      .filter(({ liveAt }) => liveAt === null || liveAt >= oldest)
      .slice(0, MAX_CHANGES),
  };
};

const forClients = ({
  repository: _repository,
  head: _head,
  landed: _landed,
  liveAt: _liveAt,
  ...change
}: StoredChange): AgentChange => change;

const refuse = (message: string) => Effect.fail(new AgentChangesError({ message }));

type Place = Pick<PushPlace, "dev" | "production">;
/** A stage that Git showed for the commit that a change had at that time. */
type StagesRead = ReadonlyMap<string, { readonly head: string; readonly stage: AgentChangeStage }>;

const isOf =
  ({ threadId, projectId }: Pick<PushSeen, "threadId" | "projectId">) =>
  (change: StoredChange) =>
    change.threadId === threadId && change.projectId === projectId;

const withStages = (changes: ReadonlyArray<StoredChange>, read: StagesRead) =>
  changes.map((change) => {
    const now = read.get(change.id);
    return now?.head === change.head
      ? { ...change, stage: further(change.stage, now.stage) }
      : change;
  });

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const git = yield* AgentChangesGit.make;
  const scope = yield* Effect.scope;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, "agent-changes.json");

  let stored = yield* fs.readFileString(filePath).pipe(
    Effect.flatMap(decodeStored),
    Effect.catch((error) =>
      error._tag === "PlatformError" && error.reason._tag === "NotFound"
        ? Effect.succeed(NOTHING)
        : Effect.logWarning(
            "The list of agent changes is unreadable, so it starts empty.",
            error,
          ).pipe(
            Effect.andThen(fs.rename(filePath, path.join(stateDir, "agent-changes.broken.json"))),
            Effect.ignore({ log: true }),
            Effect.as(NOTHING),
          ),
    ),
  );
  let places: ReadonlyMap<ProjectId, Place> = new Map();
  let lockWorks = false;

  const makeView = (): AgentChanges => ({
    lockWorks,
    changes: stored.changes.map(forClients),
    projects: Object.fromEntries(
      [...places].map(([id, place]) => [id, { ...place, locked: !stored.unlocked.includes(id) }]),
    ),
  });
  let view = makeView();

  // Every change sends the whole list, so slow subscribers need only the newest signal.
  const signals = yield* PubSub.sliding<void>(1);
  const publish = Effect.suspend(() => {
    const next = makeView();
    if (Equal.equals(next, view)) return Effect.void;
    view = next;
    return PubSub.publish(signals, undefined);
  });

  const writer = yield* Semaphore.make(1);
  const save = Effect.fn("AgentChangesService.save")(function* (
    change: (stored: Stored, now: string) => Stored,
  ) {
    const write = Effect.gen(function* () {
      const now = yield* DateTime.now;
      const next = tidy(change(stored, DateTime.formatIso(now)), now);
      if (Equal.equals(next, stored)) return stored;
      yield* encodeStored(next).pipe(
        Effect.flatMap((contents) => writeFileStringAtomically({ filePath, contents })),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new AgentChangesError({ message: "Could not save the list of changes.", cause }),
        ),
      );
      stored = next;
      yield* publish;
      return next;
    });
    // Uninterruptible so a cancelled request cannot save without telling subscribers.
    return yield* writer.withPermit(Effect.uninterruptible(write));
  });

  const couldNotRead = (what: string) =>
    Effect.mapError(
      (cause: unknown) => new AgentChangesError({ message: `Could not read ${what}.`, cause }),
    );
  const repositoryOf = (cwd: string) =>
    git.repositoryOf(cwd).pipe(Effect.orElseSucceed(() => null));

  const projectRepositories = new Map<string, string>();
  const projectsWithRepository = projectStore.list().pipe(
    couldNotRead("the projects"),
    Effect.flatMap((projects) =>
      Effect.forEach(
        projects,
        ({ projectId, workspaceRoot }) =>
          Effect.gen(function* () {
            const repository =
              projectRepositories.get(workspaceRoot) ?? (yield* repositoryOf(workspaceRoot));
            if (repository === null) return [];
            projectRepositories.set(workspaceRoot, repository);
            return [{ projectId, workspaceRoot, repository }];
          }),
        { concurrency: 4 },
      ),
    ),
    Effect.map((projects) => projects.flat()),
  );

  const identityOf = (cwd: string) =>
    identities.resolve(cwd).pipe(
      Effect.map((identity) => (identity === null ? null : repositoryGroupingKeyOf(identity))),
      Effect.orElseSucceed(() => null),
    );

  const projectOf = Effect.fn("AgentChangesService.projectOf")(function* (
    checkout: string,
    repository: string,
  ) {
    const projects = yield* projectsWithRepository;
    let same = projects.filter((project) => project.repository === repository);
    const identity = same.length === 0 ? yield* identityOf(checkout) : null;
    if (identity !== null) {
      same = yield* Effect.filter(projects, ({ workspaceRoot }) =>
        Effect.map(identityOf(workspaceRoot), (other) => other === identity),
      );
    }
    const real = (folder: string) => fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
    const folder = yield* real(checkout);
    const around = yield* Effect.filter(same, ({ workspaceRoot }) =>
      Effect.map(real(workspaceRoot), (root) => isWithinRoot(path, folder, root)),
    );
    const [closest] = around.toSorted(
      (one, other) => other.workspaceRoot.length - one.workspaceRoot.length,
    );
    return (closest ?? same[0])?.projectId ?? null;
  });

  const known = new Map<string, AgentChangesGit.Branches | null>();
  /** Null without a remote. */
  const readBranches = (repository: string) =>
    git
      .branchesOf(repository)
      .pipe(Effect.tap((branches) => Effect.sync(() => known.set(repository, branches))));
  /** A failing Git call gives the branches as they were. */
  const branchesOf = (repository: string) =>
    readBranches(repository).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the branches of a project.", cause).pipe(
          Effect.map(() => known.get(repository) ?? null),
        ),
      ),
    );

  const stageIn = Effect.fn("AgentChangesService.stageIn")(function* (
    change: Pick<StoredChange, "repository" | "head" | "landed" | "stage">,
    { dev, production }: AgentChangesGit.Branches,
  ) {
    const { repository, head, landed } = change;
    if (
      production !== null &&
      (yield* git.holds(repository, production.sha, head, [landed.production, landed.dev]))
    ) {
      return "live";
    }
    if (change.stage !== "ready" || dev === null) return change.stage;
    return (yield* git.holds(repository, dev.sha, head, [landed.dev])) ? "dev" : "ready";
  });

  const readStages = Effect.fn("AgentChangesService.readStages")(function* (
    changes: ReadonlyArray<StoredChange>,
    branchesOfChange: (change: StoredChange) => AgentChangesGit.Branches | null | undefined,
  ) {
    const read = new Map<string, { head: string; stage: AgentChangeStage }>();
    for (const change of changes) {
      const branches = branchesOfChange(change);
      if (change.stage === "live" || !branches) continue;
      yield* stageIn(change, branches).pipe(
        Effect.tap((stage) => Effect.sync(() => read.set(change.id, { head: change.head, stage }))),
        Effect.ignore({ log: true }),
      );
    }
    return read;
  });

  /** For each change, the refs that its stage was read from. */
  let readFrom: ReadonlyMap<string, string> = new Map();
  const refreshing = yield* Semaphore.make(1);
  const refresh = refreshing.withPermit(
    Effect.gen(function* () {
      if (!lockWorks) {
        lockWorks = yield* git.lockWorks(stateDir).pipe(Effect.orElseSucceed(() => false));
      }
      const projects = yield* projectsWithRepository;
      const waiting = stored.changes.filter(({ stage }) => stage !== "live");
      const branches = new Map(
        yield* Effect.forEach(
          new Set([...projects, ...waiting].map(({ repository }) => repository)),
          (repository) =>
            Effect.map(branchesOf(repository), (branches) => [repository, branches] as const),
          { concurrency: 4 },
        ),
      );
      places = new Map(
        projects.flatMap(({ projectId, repository }) => {
          const found = branches.get(repository);
          return found
            ? [
                [
                  projectId,
                  { dev: found.dev?.name ?? null, production: found.production?.name ?? null },
                ] as const,
              ]
            : [];
        }),
      );
      const refsOf = ({ repository, head, landed }: StoredChange) => {
        const found = branches.get(repository);
        return [
          found?.dev?.sha,
          found?.production?.sha,
          head,
          landed.dev,
          landed.production,
        ].join();
      };
      const from = new Map(waiting.map((change) => [change.id, refsOf(change)]));
      const read = yield* readStages(
        waiting.filter(({ id }) => readFrom.get(id) !== from.get(id)),
        ({ repository }) => branches.get(repository),
      );
      yield* save((current) => ({ ...current, changes: withStages(current.changes, read) }));
      readFrom = new Map(
        [...from].filter(([id, refs]) => read.has(id) || readFrom.get(id) === refs),
      );
      yield* publish;
    }).pipe(
      Effect.provideService(VcsProcess.BackgroundGitWork, true),
      Effect.ignore({ log: true }),
      Effect.withSpan("AgentChangesService.refresh"),
    ),
  );

  const firstRead = yield* Deferred.make<void>();
  const watching = yield* RcRef.make({
    acquire: refresh.pipe(
      Effect.andThen(Deferred.succeed(firstRead, undefined)),
      Effect.andThen(Effect.sleep(REFRESH_EVERY)),
      Effect.forever,
      Effect.forkScoped,
    ),
  });

  const subscribe: AgentChangesService["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(signals);
        yield* RcRef.get(watching);
        // Without it, the first list after a start would show no projects.
        yield* Deferred.await(firstRead);
        return Stream.concat(
          Stream.sync(() => view),
          Stream.fromSubscription(subscription).pipe(Stream.map(() => view)),
        ).pipe(Stream.changesWith((before, after) => before === after));
      }),
    );

  const edit: AgentChangesService["Service"]["edit"] = Effect.fn("AgentChangesService.edit")(
    function* (input) {
      yield* save((current, now) => {
        switch (input.type) {
          case "remove":
            return { ...current, changes: current.changes.filter(({ id }) => id !== input.id) };
          case "lock": {
            const others = current.unlocked.filter((id) => id !== input.projectId);
            return { ...current, unlocked: input.locked ? others : [...others, input.projectId] };
          }
          case "order": {
            const { ids, target } = input;
            return {
              ...current,
              changes: current.changes.map((change) => {
                if (!ids.includes(change.id)) return change;
                return target === null
                  ? { ...change, ordered: null }
                  : { ...change, ordered: { target, at: now }, asked: null };
              }),
            };
          }
        }
      });
      return view;
    },
  );

  const report: AgentChangesService["Service"]["report"] = Effect.fn("AgentChangesService.report")(
    function* ({ threadId, checkout, live, ...text }) {
      if (!path.isAbsolute(checkout)) return yield* refuse("checkout must be an absolute path.");
      const repository = yield* repositoryOf(checkout);
      const projectId = repository === null ? null : yield* projectOf(checkout, repository);
      if (repository === null || projectId === null) {
        return yield* refuse(`${checkout} is not in the Git repository of a T3 Code project.`);
      }
      const { head, branch, uncommitted } = yield* Effect.all({
        head: git.commitOf(checkout, "HEAD"),
        branch: git.branchOf(checkout),
        uncommitted: git.hasUncommitted(checkout),
      }).pipe(
        Effect.mapError(
          (cause) => new AgentChangesError({ message: `Git could not read ${checkout}.`, cause }),
        ),
      );
      if (head === null) {
        return yield* refuse(`${checkout} has no commit yet. Commit first, then report.`);
      }
      for (const picture of text.pictures) {
        const isFile =
          path.isAbsolute(picture) &&
          (yield* fs.stat(picture).pipe(
            Effect.map(({ type }) => type === "File"),
            Effect.orElseSucceed(() => false),
          ));
        if (!isFile) return yield* refuse(`There is no picture file at ${picture}.`);
      }
      const branches = yield* branchesOf(repository);
      const stage = live
        ? "live"
        : branches === null
          ? "ready"
          : yield* stageIn({ repository, head, landed: {}, stage: "ready" }, branches).pipe(
              Effect.orElseSucceed(() => "ready" as const),
            );
      const isOwnBranch =
        branch !== null && branch !== branches?.dev?.name && branch !== branches?.production?.name;
      const newId = yield* random.uuidV4();
      const isMine = isOf({ threadId, projectId });
      // Nobody may have looked since the last landing.
      const read = yield* readStages(stored.changes.filter(isMine), () => branches);
      const { changes } = yield* save((current, now) => {
        const known = withStages(current.changes, read);
        const mine = known.filter(isMine);
        const before =
          mine.find((change) => change.head === head) ??
          mine.find(
            (change) =>
              // What is further on its way stays, and the new commits get a line of their own.
              (change.stage === "ready" || (change.stage === "dev" && stage === "dev")) &&
              ((isOwnBranch && change.branch === branch) || change.why === ""),
          );
        const same = before?.head === head ? before : undefined;
        const change: StoredChange = {
          ...text,
          id: before?.id ?? newId,
          threadId,
          projectId,
          branch,
          at: now,
          stage: further(stage, same?.stage ?? "ready"),
          saidLive: live,
          asked: null,
          ordered: before?.ordered ?? null,
          repository,
          head,
          landed: same?.landed ?? {},
          liveAt: null,
        };
        return { ...current, changes: [change, ...known.filter((it) => it !== before)] };
      });
      return { change: forClients(changes[0]!), uncommitted };
    },
  );

  const placeOf: AgentChangesService["Service"]["placeOf"] = Effect.fn(
    "AgentChangesService.placeOf",
  )(function* (checkout) {
    const repository = yield* git.repositoryOf(checkout).pipe(couldNotRead(checkout));
    if (repository === null) return null;
    const branches = yield* readBranches(repository).pipe(couldNotRead("the branches"));
    if (branches === null) return null;
    const projectId = yield* projectOf(checkout, repository);
    if (projectId === null) return null;
    return {
      projectId,
      locked: !stored.unlocked.includes(projectId),
      branch: yield* git.branchOf(checkout).pipe(couldNotRead(checkout)),
      dev: branches.dev?.name ?? null,
      production: branches.production?.name ?? null,
    };
  });

  /** The commit that a push sends, and which of the session's changes are in it. */
  const readPush = Effect.fn("AgentChangesService.readPush")(function* (seen: PushSeen) {
    const repository = yield* git.repositoryOf(seen.checkout);
    const commit = repository === null ? null : yield* git.commitOf(seen.checkout, seen.sha);
    if (repository === null || commit === null) return null;
    const branches = yield* branchesOf(repository);
    const mine = stored.changes.filter(isOf(seen)).filter(({ stage }) => stage !== "live");
    // Nobody may have looked since the last landing.
    const read = yield* readStages(mine, () => branches);
    const inPush = new Set<string>();
    for (const { id, head } of mine) {
      if (yield* git.holds(repository, commit, head)) inPush.add(id);
    }
    let isNews = true;
    for (const branch of [branches?.dev, branches?.production]) {
      if (branch && (yield* git.holds(repository, branch.sha, commit))) isNews = false;
    }
    return { repository, commit, branches, read, inPush, isNews };
  });

  const pushRefused: AgentChangesService["Service"]["pushRefused"] = Effect.fn(
    "AgentChangesService.pushRefused",
  )(
    function* (seen) {
      const { threadId, projectId, checkout, target } = seen;
      const push = yield* readPush(seen);
      if (push === null) return;
      const { repository, commit, branches, read, inPush } = push;
      const described = yield* git.describePush(repository, branches?.[target]?.sha, commit);
      const stage =
        branches === null
          ? "ready"
          : yield* stageIn({ repository, head: commit, landed: {}, stage: "ready" }, branches);
      const branch = yield* git.branchOf(checkout);
      const newId = yield* random.uuidV4();
      yield* save((current, now) => {
        const changes = withStages(current.changes, read);
        const asked = { target, at: now };
        const waiting = changes.filter(
          (change) => isOf(seen)(change) && !hasArrived(change.stage, target),
        );
        const known = waiting.filter(({ why }) => why !== "");
        const sent = known.filter(({ id }) => inPush.has(id));
        const before = waiting.find(({ why }) => why === "");
        const again = known.filter((change) => change.asked?.target === target);
        const only = waiting.length === 1 ? waiting : [];
        const wanted =
          sent.length > 0 ? sent : described === null ? only : before === undefined ? again : [];
        if (wanted.length > 0 || described === null) {
          return {
            ...current,
            changes: changes.map((change) =>
              wanted.includes(change) ? { ...change, asked, ordered: null } : change,
            ),
          };
        }
        const change: StoredChange = {
          id: before?.id ?? newId,
          threadId,
          projectId,
          title:
            described.title.length > MAX_TITLE
              ? `${described.title.slice(0, MAX_TITLE - 1).trimEnd()}…`
              : described.title,
          why: "",
          touches: described.touches,
          tested: [],
          pictures: [],
          link: null,
          branch,
          at: now,
          stage,
          saidLive: false,
          asked,
          ordered: null,
          repository,
          head: commit,
          landed: {},
          liveAt: null,
        };
        return { ...current, changes: [change, ...changes.filter((it) => it !== before)] };
      });
    },
    Effect.ignore({ log: true }),
  );

  const pushAllowed: AgentChangesService["Service"]["pushAllowed"] = Effect.fn(
    "AgentChangesService.pushAllowed",
  )(
    function* (seen) {
      const { target } = seen;
      const push = yield* readPush(seen);
      yield* save((current) => {
        const changes = push === null ? current.changes : withStages(current.changes, push.read);
        // A conflict gives a change other commits. That this push carries it is sure only when the
        // user pressed the button for this one change, and the push brings something new.
        const ordered = changes.filter(
          (change) =>
            isOf(seen)(change) &&
            change.stage === "ready" &&
            (change.ordered?.target === target || change.ordered?.target === "production"),
        );
        const sent =
          push?.isNews && ordered.length === 1 && !push.inPush.has(ordered[0]!.id)
            ? ordered[0]!.id
            : null;
        return {
          ...current,
          changes: changes.map((change) => {
            if (!isOf(seen)(change)) return change;
            return {
              ...change,
              asked: change.asked?.target === target ? null : change.asked,
              landed:
                push !== null && change.id === sent
                  ? { ...change.landed, [target]: push.commit }
                  : change.landed,
            };
          }),
        };
      });
      yield* Effect.forEach(
        REFRESH_AFTER_PUSH,
        (wait) => Effect.sleep(wait).pipe(Effect.andThen(refresh)),
        { discard: true },
      ).pipe(Effect.forkIn(scope));
    },
    Effect.ignore({ log: true }),
  );

  return AgentChangesService.of({ subscribe, edit, report, placeOf, pushRefused, pushAllowed });
});

export const layer = Layer.effect(AgentChangesService, make);
