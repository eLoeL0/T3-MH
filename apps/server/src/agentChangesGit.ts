import type { VcsError } from "@t3tools/contracts/vcs";
import * as Effect from "effect/Effect";

import { gitVersionAtLeast } from "./vcs/GitVcsDriverCore.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";

interface Branch {
  readonly name: string;
  readonly sha: string;
}

export interface Branches {
  readonly dev: Branch | null;
  readonly production: Branch | null;
}

const DEV = ["dev", "develop"];
const PRODUCTION = ["main", "master", "production", "prod"];
/** Hooks that come from the configuration, which is how the lock sees a push. */
const LOCK_NEEDS_GIT_MINOR = 54;

const COMMIT_KIND = /^[a-z]+(?:\([^)]*\))?!?:\s+(.)/i;

const lines = (text: string) => text.split("\n").filter((line) => line !== "");

export const make = Effect.gen(function* () {
  const vcs = yield* VcsProcess.VcsProcess;

  const run = (cwd: string, args: ReadonlyArray<string>, allowNonZeroExit = true) =>
    vcs.run({
      operation: "AgentChanges.git",
      command: "git",
      // The agent works in the same checkout, so these reads must not take its locks.
      args: ["--no-optional-locks", ...VcsProcess.WORKSPACE_GIT_HARDENED_CONFIG_ARGS, ...args],
      cwd,
      allowNonZeroExit,
    });

  /** What Git prints, or null when it says no. */
  const ask = (cwd: string, ...args: ReadonlyArray<string>) =>
    run(cwd, args).pipe(
      Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() : null)),
    );

  const inRepository = (repository: string, ...args: ReadonlyArray<string>) =>
    ask(repository, `--git-dir=${repository}`, ...args);

  /** The Git folder that all worktrees of a repository share. Null outside a repository. */
  const repositoryOf = (cwd: string) =>
    ask(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");

  const commitOf = (cwd: string, revision: string) =>
    ask(cwd, "rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`);

  const branchOf = (cwd: string) => ask(cwd, "symbolic-ref", "--quiet", "--short", "HEAD");

  const hasUncommitted = (cwd: string) =>
    run(cwd, ["status", "--porcelain", "--untracked-files=no"], false).pipe(
      Effect.map(({ stdout }) => stdout !== ""),
    );

  /** Dev and production as this machine last saw them. Null when there is no remote. */
  const branchesOf = Effect.fn("AgentChangesGit.branchesOf")(function* (
    repository: string,
  ): Effect.fn.Return<Branches | null, VcsError> {
    const gitDir = `--git-dir=${repository}`;
    const remotes = lines((yield* run(repository, [gitDir, "remote"], false)).stdout);
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    if (remote === undefined) return null;
    const prefix = `refs/remotes/${remote}/`;
    const refs = yield* run(
      repository,
      [
        gitDir,
        "for-each-ref",
        "--format=%(refname) %(objectname) %(symref)",
        ...["HEAD", ...DEV, ...PRODUCTION].map((name) => `${prefix}${name}`),
      ],
      false,
    );
    const found = new Map<string, Branch>();
    for (const line of lines(refs.stdout)) {
      const [ref = "", sha = "", symref = ""] = line.split(" ");
      const name = ref.slice(prefix.length);
      found.set(name, { name: symref === "" ? name : symref.slice(prefix.length), sha });
    }
    const first = (names: ReadonlyArray<string>) =>
      names.flatMap((name) => found.get(name) ?? [])[0] ?? null;
    const dev = first(DEV);
    const head = found.get("HEAD");
    const production = head !== undefined && head.name !== dev?.name ? head : first(PRODUCTION);
    return { dev, production };
  });

  /** Whether `ref` has one of these commits, or all that `head` brings after a rebase or a squash. */
  const holds = Effect.fn("AgentChangesGit.holds")(function* (
    repository: string,
    ref: string,
    head: string,
    landed: ReadonlyArray<string | undefined> = [],
  ) {
    for (const sha of [head, ...landed]) {
      if (sha === undefined) continue;
      const answer = yield* inRepository(repository, "merge-base", "--is-ancestor", sha, ref);
      if (answer !== null) return true;
    }
    const patches = lines((yield* inRepository(repository, "cherry", ref, head)) ?? "");
    if (patches.length === 0) return false;
    if (patches.every((line) => line.startsWith("-"))) return true;
    // A squash has the patch of no single commit, but merging `head` into it changes nothing.
    const merged = yield* inRepository(repository, "merge-tree", "--write-tree", ref, head);
    return (
      merged !== null &&
      merged === (yield* inRepository(repository, "rev-parse", "--verify", `${ref}^{tree}`))
    );
  });

  /** The newest commit of a push, in words. Null when the push brings nothing new. */
  const describePush = Effect.fn("AgentChangesGit.describePush")(function* (
    repository: string,
    base: string | undefined,
    sha: string,
  ) {
    const title = yield* inRepository(
      repository,
      "log",
      "-1",
      "--no-merges",
      "--format=%s",
      base === undefined ? sha : `${base}..${sha}`,
    );
    if (title === null || title === "") return null;
    const stat =
      base === undefined
        ? null
        : yield* inRepository(repository, "diff", "--shortstat", `${base}...${sha}`);
    const files = /^\d+/.exec(stat ?? "")?.[0];
    return {
      title: title.replace(COMMIT_KIND, (_kind, first: string) => first.toUpperCase()),
      touches: files === undefined ? [] : [files === "1" ? "1 file" : `${files} files`],
    };
  });

  const lockWorks = (cwd: string) =>
    ask(cwd, "version").pipe(
      Effect.map((version) => gitVersionAtLeast(version ?? "", LOCK_NEEDS_GIT_MINOR)),
    );

  return {
    repositoryOf,
    commitOf,
    branchOf,
    hasUncommitted,
    branchesOf,
    holds,
    describePush,
    lockWorks,
  };
});
