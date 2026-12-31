import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ServerConfig from "./config.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import * as PushLock from "./pushLock.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";

const ROUTE = "/api/push-lock";
const TOKEN_HEADER = "x-t3-push-lock";
export const PUSH_LOCK_URL_ENV = "T3CODE_PUSH_LOCK_URL";
export const PUSH_LOCK_TOKEN_ENV = "T3CODE_PUSH_LOCK_TOKEN";

// Git runs this beside the project's own hooks, because it comes from configuration and not from
// `core.hooksPath`. When T3 Code does not answer, only the usual shared branches stay shut.
const HOOK = `#!/bin/sh
# T3 Code writes this file at each start. Git runs it before an agent pushes, and it asks
# T3 Code whether the user ordered a push to dev or production.
refs=$(cat)
[ -n "$refs" ] || exit 0
reply=$(printf '${TOKEN_HEADER}: %s' "$${PUSH_LOCK_TOKEN_ENV}" | curl -sS --noproxy '*' --max-time 30 -H @- \\
  -w '%{http_code}' --data-urlencode "thread=$T3CODE_THREAD_ID" \\
  --data-urlencode "checkout=$(pwd)" --data-urlencode "refs=$refs" "$${PUSH_LOCK_URL_ENV}" 2>/dev/null)
text=\${reply%???}
case "\${reply#"$text"}" in
  200) exit 0 ;;
  403) printf '%s\\n' "$text" >&2; exit 1 ;;
esac
case "$refs " in
  *" refs/heads/dev "*|*" refs/heads/develop "*|*" refs/heads/main "*|*" refs/heads/master "*|*" refs/heads/production "*)
    echo "T3 Code does not answer, so this push to a shared branch stays locked. Do not go around the lock. Tell the user." >&2
    exit 1 ;;
esac
exit 0
`;

// Models that know the instruction still forget it after the work, so Git says it when it counts.
const REMINDER = [
  '[ -z "$(git remote)" ]',
  '[ -d "$(git rev-parse --git-path rebase-merge)" ]',
  "echo 'T3 Code: when this change is finished, call t3_change_report. It puts it on the list that the user pushes from.' >&2",
].join(" || ");

/** What the processes of an agent need so that their Git asks the push lock. */
export class PushLockHook extends Context.Service<
  PushLockHook,
  {
    readonly token: string;
    readonly environment: Readonly<Record<string, Redacted.Redacted<string>>>;
  }
>()("t3/pushLockHook") {}

export const layer = Layer.effect(
  PushLockHook,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const httpServer = yield* HttpServer.HttpServer;
    const token = yield* (yield* SecureRandom.SecureRandom).uuidV4();
    const filePath = path.join(stateDir, "push-lock.sh");
    yield* writeFileStringAtomically({ filePath, contents: HOOK });
    yield* fs.chmod(filePath, 0o700);
    const variables: NodeJS.ProcessEnv = {
      ...VcsProcess.gitConfigEntriesEnv(
        process.env,
        [
          ["hook.t3-push-lock.event", "pre-push"],
          ["hook.t3-push-lock.command", `sh '${filePath.replaceAll("'", `'\\''`)}'`],
          ["hook.t3-change-report.event", "post-commit"],
          ["hook.t3-change-report.command", REMINDER],
        ],
        yield* HostProcess.Platform,
      ),
      [PUSH_LOCK_URL_ENV]: `${McpSessionRegistry.localHttpOrigin(httpServer)}${ROUTE}`,
      [PUSH_LOCK_TOKEN_ENV]: token,
    };
    return PushLockHook.of({
      token,
      environment: Object.fromEntries(
        Object.entries(variables).map(([name, value]) => [
          name,
          Redacted.make(value ?? "", { label: "push-lock" }),
        ]),
      ),
    });
  }),
);

/** The question as the hook and `askPushLock` post it. `refs` are lines as Git gives them. */
export type PushLockForm = { readonly wants: "production" | "unseen" } | { readonly refs: string };

/** Asks from inside this process, for a tool call that Git's hook never sees. Null: allowed. */
export async function askPushLock(
  environment: Readonly<Record<string, string>>,
  question: PushLockForm & { readonly thread: string; readonly checkout: string },
): Promise<string | null> {
  try {
    // oxlint-disable-next-line effecttsgo/global-fetch -- Claude's tool hooks are plain promises.
    const response = await fetch(environment[PUSH_LOCK_URL_ENV] ?? "", {
      method: "POST",
      headers: { [TOKEN_HEADER]: environment[PUSH_LOCK_TOKEN_ENV] ?? "" },
      body: new URLSearchParams({ ...question }),
    });
    if (response.ok) return null;
    if (response.status === 403) return await response.text();
  } catch {
    // The same answer as for any other status: a lock that cannot be asked stays shut.
  }
  return "T3 Code does not answer, so this stays locked. Do not go around the lock. Tell the user.";
}

const WANTS = new Set(["production", "unseen"]);

function readWants(form: URLSearchParams): PushLock.PushQuestion["wants"] {
  const type = form.get("wants");
  if (type !== null && WANTS.has(type)) return { type: type as "production" | "unseen" };
  const refs = (form.get("refs") ?? "").split("\n").flatMap((line) => {
    const [, sha, remoteRef] = line.trim().split(" ");
    return sha === undefined || remoteRef === undefined ? [] : [{ sha, remoteRef }];
  });
  return { type: "refs", refs };
}

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { token } = yield* PushLockHook;
    const lock = yield* PushLock.PushLock;
    const answer = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.headers[TOKEN_HEADER] !== token) return HttpServerResponse.empty({ status: 404 });
      const form = new URLSearchParams(yield* request.text);
      const threadId = form.get("thread") ?? "";
      const reply = yield* lock.ask({
        threadId: threadId === "" ? null : ThreadId.make(threadId),
        checkout: form.get("checkout") ?? "",
        wants: readWants(form),
      });
      return reply.allowed
        ? HttpServerResponse.text("ok")
        : HttpServerResponse.text(reply.message, { status: 403 });
    }).pipe(Effect.withSpan("PushLock.route"));
    return HttpRouter.add("POST", ROUTE, answer);
  }),
);
