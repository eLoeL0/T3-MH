import type { HookCallback, HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";

import { askPushLock, type PushLockForm, PUSH_LOCK_URL_ENV } from "../../pushLockHook.ts";

const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
const GIT_PUSH = /\bgit\b(?:\s+-{1,2}\S+(?:\s+[^\s-]\S*)?)*\s+push\b/;
const GIT_PUSH_UNSEEN = /\s--no-verify\b|\bGIT_CONFIG|t3-push-lock/;
const GH_MERGE = /\bgh\s+pr\s+merge\b(?!.*\s--help\b)/;
const GH_API_MERGE = /\/pulls\/\d+\/merge\b|\/merges\b|\bmergePullRequest\b/;
const VERCEL_PRODUCTION =
  /\bvercel(?:@\S+)?(?:\s+deploy)?(?:\s+-\S+(?:\s+[^\s-]\S*)?)*\s+--prod(?:uction)?\b|\bvercel(?:@\S+)?\s+(?:promote|rollback)\b/;

const WRITES_TO_BRANCH = /__(?:push_files|create_or_update_file|delete_file)$/;
const GOES_LIVE = /__(?:merge_pull_request|request_promote|request_rollback)$/;

/** What a tool call must ask the lock, because Git's `pre-push` does not see it. Null: nothing. */
export function pushAroundTheLock(toolName: string, toolInput: unknown): PushLockForm | null {
  const input = (toolInput ?? {}) as Record<string, unknown>;
  if (toolName === "Bash") {
    const command = typeof input.command === "string" ? input.command : "";
    // What stands in quotes is mostly a commit message.
    const steps = command.replace(QUOTED, "_").split(/&&|\|\||[;|\n]/);
    if (steps.some((step) => GIT_PUSH.test(step) && GIT_PUSH_UNSEEN.test(step))) {
      return { wants: "unseen" };
    }
    const live = steps.some(
      (step) =>
        GH_MERGE.test(step) ||
        VERCEL_PRODUCTION.test(step) ||
        (/\bgh\s+api\b/.test(step) && GH_API_MERGE.test(command)),
    );
    return live ? { wants: "production" } : null;
  }
  if (GOES_LIVE.test(toolName)) return { wants: "production" };
  if (toolName.endsWith("__create_deployment") && input.target === "production") {
    return { wants: "production" };
  }
  if (WRITES_TO_BRANCH.test(toolName) && typeof input.branch === "string") {
    return { refs: `HEAD HEAD refs/heads/${input.branch} HEAD` };
  }
  return null;
}

/** Denies these calls in every permission mode until the user orders them. */
export function claudePushGuard(
  environment: Readonly<Record<string, string>>,
  threadId: string,
): HookCallbackMatcher | undefined {
  if (environment[PUSH_LOCK_URL_ENV] === undefined) return undefined;
  const guard: HookCallback = async (hook) => {
    if (hook.hook_event_name !== "PreToolUse") return {};
    const form = pushAroundTheLock(hook.tool_name, hook.tool_input);
    if (form === null) return {};
    const refused = await askPushLock(environment, {
      ...form,
      thread: threadId,
      checkout: hook.cwd,
    });
    return refused === null
      ? {}
      : {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: refused,
          },
        };
  };
  return {
    matcher:
      "Bash|mcp__.*__(?:merge_pull_request|push_files|create_or_update_file|delete_file|create_deployment|request_promote|request_rollback)",
    hooks: [guard],
  };
}
