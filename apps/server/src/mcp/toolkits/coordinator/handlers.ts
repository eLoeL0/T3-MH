import { isCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import type { CoordinatorNotesChange } from "@t3tools/contracts/coordinatorNotes";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as CoordinatorNotes from "../../../coordinatorNotes.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CoordinatorToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const needed = <A>(value: A | undefined, message: string) =>
  value === undefined ? Effect.fail(invalid(message)) : Effect.succeed(value);

export const layer = McpToolAccess.toLayer(CoordinatorToolkit, {
  t3_coordinator_notes: McpToolAccess.writes(
    ({ action, ...input }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
        if (!isCoordinatorThreadId(thread.threadId)) {
          return yield* invalid("Only the coordinator writes in this notebook.");
        }
        const notebook = yield* CoordinatorNotes.CoordinatorNotesService;
        const change = (made: CoordinatorNotesChange) =>
          notebook.change(made).pipe(Effect.mapError(({ message }) => invalid(message)));
        switch (action) {
          case "add_rule":
          case "add_note": {
            const isRule = action === "add_rule";
            const text = yield* needed(
              input.text,
              `Send \`text\`: the ${isRule ? "rule" : "note"} in one sentence.`,
            );
            const saved = yield* change({ type: isRule ? "rule-add" : "note-add", text });
            // Words that were there already keep their old id.
            const id = (isRule ? saved.rules : saved.notes).find(
              (kept) => kept.text.toLowerCase() === text.toLowerCase(),
            )?.id;
            return {
              result: `${isRule ? "The rule counts from now on" : "I keep it in mind"}: id ${id}.`,
            };
          }
          case "forget_rule":
          case "remove_note": {
            const isRule = action === "forget_rule";
            const what = isRule ? "rule" : "note";
            const id = yield* needed(input.id, `Send \`id\`: the id of the ${what}.`);
            const kept = yield* notebook.get;
            if (!(isRule ? kept.rules : kept.notes).some((entry) => entry.id === id)) {
              return yield* invalid(`There is no ${what} with the id ${id}.`);
            }
            yield* change(
              isRule ? { type: "rule-off", id, off: true } : { type: "note-remove", id },
            );
            return { result: `The ${what} is ${isRule ? "off" : "gone"}.` };
          }
          case "set_purpose": {
            const { why, motto, doneWhen } = input;
            const missing =
              "Send `threadId` of the session, and at least one of `why`, `motto` and `doneWhen`.";
            const threadId = yield* needed(input.threadId, missing);
            yield* needed(why ?? motto ?? doneWhen, missing);
            const threads = yield* ThreadManagementService.ThreadManagementService;
            const shell = yield* threads
              .getThreadShell(threadId)
              .pipe(
                Effect.mapError(() => invalid("T3 Code could not read that session. Try again.")),
              );
            if (shell === null) {
              return yield* invalid(`There is no session with the id ${threadId}.`);
            }
            const before = (yield* notebook.get).purposes[threadId];
            yield* change({
              type: "purpose",
              threadId,
              purpose: {
                why: why ?? before?.why ?? "",
                motto: motto ?? before?.motto ?? "",
                doneWhen: doneWhen ?? before?.doneWhen ?? "",
              },
            });
            return { result: `The purpose of "${shell.title}" is saved.` };
          }
        }
      }),
    { linkedCallers: { refused: "write in this environment's notebook" } },
  ),
});
