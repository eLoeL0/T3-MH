import { describe, expect, it } from "vite-plus/test";

import { pushAroundTheLock } from "./claudePushGuard.ts";

const bash = (command: string) => pushAroundTheLock("Bash", { command });
const github = (tool: string, input: object = {}) =>
  pushAroundTheLock(`mcp__plugin_github_github__${tool}`, input);

describe("pushAroundTheLock", () => {
  it.each([
    "git push --no-verify origin dev",
    "git -C /work/shop push origin HEAD:main --no-verify",
    "git add -A && git commit -m 'x' && git push --no-verify",
    "GIT_CONFIG_COUNT=0 git push origin dev",
    "git -c hook.t3-push-lock.event= push origin dev",
  ])("%s hides where it pushes", (command) => {
    expect(bash(command)).toEqual({ wants: "unseen" });
  });

  it.each([
    "gh pr merge 12 --squash",
    "cd /work/shop && gh pr merge --auto",
    "gh api -X PUT repos/acme/shop/pulls/12/merge",
    "gh api 'repos/acme/shop/merges' -f base=main -f head=dev",
    "vercel --prod",
    "npx vercel deploy --prebuilt --prod --yes",
    "vercel promote shop-abc.vercel.app",
    "vercel rollback",
  ])("%s goes to production", (command) => {
    expect(bash(command)).toEqual({ wants: "production" });
  });

  it.each([
    "git push origin feat/x",
    "git commit --no-verify -m 'wip'",
    "git commit --no-verify -m 'wip' && git push origin feat/x",
    'git commit -m "never git push --no-verify, never gh pr merge"',
    "gh pr view 12",
    "gh pr merge --help",
    "gh api repos/acme/shop/pulls/12",
    "vercel env ls production",
    "vercel logs --prod",
    "vercel ls",
    "echo done",
  ])("%s needs no question", (command) => {
    expect(bash(command)).toBeNull();
  });

  it("knows the tools that write to a branch or merge without Git on this machine", () => {
    expect(github("merge_pull_request", { pullNumber: 1 })).toEqual({ wants: "production" });
    expect(github("push_files", { branch: "main" })).toEqual({
      refs: "HEAD HEAD refs/heads/main HEAD",
    });
    expect(github("create_or_update_file", { branch: "feat/x" })).toEqual({
      refs: "HEAD HEAD refs/heads/feat/x HEAD",
    });
    expect(github("list_commits")).toBeNull();
    expect(pushAroundTheLock("mcp__vercel__create_deployment", { target: "production" })).toEqual({
      wants: "production",
    });
    expect(pushAroundTheLock("mcp__vercel__create_deployment", {})).toBeNull();
    expect(pushAroundTheLock("mcp__vercel__request_promote", {})).toEqual({ wants: "production" });
    expect(pushAroundTheLock("Read", { file_path: "/a" })).toBeNull();
  });
});
