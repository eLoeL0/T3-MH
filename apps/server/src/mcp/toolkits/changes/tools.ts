import { AgentChange, AgentChangeText } from "@t3tools/contracts/agentChanges";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AgentChanges from "../../../agentChanges.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const { title, why, touches, tested, pictures } = AgentChangeText.fields;

const ChangeReportTool = Tool.make("t3_change_report", {
  description:
    "Put a finished, committed change on the user's Changes list, where they read it and push it. They never saw this chat, so write for them: plain words, what they or their customers notice, no file, function or branch names. One call per change. A later call for the same commit or feature branch replaces the text. How far it got (ready, dev, live) comes from Git.",
  parameters: Schema.Struct({
    title: title.annotate({
      description:
        "What is different now, in one short sentence: `The search finds names without accents`.",
    }),
    why: why.annotate({ description: "What was wrong or missing before, and for whom." }),
    touches: touches.annotate({
      description: "The pages or features it changes, as the user calls them.",
    }),
    tested: tested.annotate({
      description: "What you checked and what you saw. Only checks that you ran. Empty if none.",
    }),
    pictures: Schema.optionalKey(
      pictures.annotate({ description: "Absolute paths of screenshots, best first." }),
    ),
    link: Schema.optionalKey(
      TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)).annotate({
        description: "URL where the user can try it.",
      }),
    ),
    checkout: Schema.optionalKey(
      TrimmedNonEmptyString.annotate({
        description:
          "Absolute path of the checkout with the commit. Default: this thread's folder.",
      }),
    ),
    live: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "True only if it is live already and this project goes live without a push.",
      }),
    ),
  }),
  success: Schema.Struct({
    id: AgentChange.fields.id,
    stage: AgentChange.fields.stage,
    next: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    AgentChanges.AgentChangesService,
  ],
})
  .annotate(Tool.Title, "Report a finished change")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ChangesToolkit = Toolkit.make(ChangeReportTool);
