import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as AgentChanges from "../../../agentChanges.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ChangesToolkit } from "./tools.ts";

const NEXT =
  "It is in the user's Changes view. Do not push it until they press Push there or tell you. If your answer ends with options, make the push one of them: their pick is the order.";

const UNCOMMITTED =
  "The checkout also has uncommitted edits. If they are yours, commit them and report again. Leave another agent's edits alone. ";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const layer = McpToolAccess.toLayer(ChangesToolkit, {
  t3_change_report: McpToolAccess.writes(
    ({ pictures = [], link = null, live = false, ...input }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const shell = yield* threads
          .getThreadShell(thread.threadId)
          .pipe(Effect.mapError(() => invalid("T3 Code could not read this thread. Try again.")));
        if (shell?.lineage.relationshipToParent === "subagent") {
          return yield* invalid(
            "Only the session that the user talks to reports. Name your commit in your answer, so the thread that started you can do it.",
          );
        }
        const checkout = input.checkout ?? (yield* threadWorkspaceRoot(thread.threadId));
        if (checkout === undefined) {
          return yield* invalid("This thread has no folder. Pass `checkout`.");
        }
        const changes = yield* AgentChanges.AgentChangesService;
        const { change, uncommitted } = yield* changes
          .report({ ...input, pictures, link, live, checkout, threadId: thread.threadId })
          .pipe(Effect.mapError(({ message }) => invalid(message)));
        return {
          id: change.id,
          stage: change.stage,
          next: uncommitted ? `${UNCOMMITTED}${NEXT}` : NEXT,
        };
      }),
    { linkedCallers: { refused: "report a change on this environment's list" } },
  ),
});
