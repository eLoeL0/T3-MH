import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

// What the agents changed in each project, for the user to read and send on to dev or production.
// The words come from the agent. How far a change got comes from Git alone.

export const AgentChangeTarget = Schema.Literals(["dev", "production"]);
export type AgentChangeTarget = typeof AgentChangeTarget.Type;

/** `ready`: committed, and not pushed to dev or production yet. */
export const AgentChangeStage = Schema.Literals(["ready", "dev", "live"]);
export type AgentChangeStage = typeof AgentChangeStage.Type;

const Wish = Schema.Struct({ target: AgentChangeTarget, at: IsoDateTime });
const Lines = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(300))).check(
  Schema.isMaxLength(12),
);

export const AgentChangeText = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  why: TrimmedNonEmptyString.check(Schema.isMaxLength(600)),
  touches: Lines,
  tested: Lines,
  /** Absolute paths of picture files on the environment's machine. */
  pictures: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(6)),
  /** Where the user can click through it. */
  link: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(2_000))),
});
export type AgentChangeText = typeof AgentChangeText.Type;

export const AgentChange = Schema.Struct({
  ...AgentChangeText.fields,
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  projectId: ProjectId,
  /** Empty when only the lock saw it: the agent tried to push and never described it. */
  why: Schema.String,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  at: IsoDateTime,
  stage: AgentChangeStage,
  /** The agent says it is live, because this project goes live without a push. */
  saidLive: Schema.Boolean,
  /** The lock refused this push, and nobody has answered yet. */
  asked: Schema.NullOr(Wish),
  /** The user sent it on, and it has not arrived yet. */
  ordered: Schema.NullOr(Wish),
});
export type AgentChange = typeof AgentChange.Type;

export const AgentChangesProject = Schema.Struct({
  /** The branch names, or null when the project has none. */
  dev: Schema.NullOr(TrimmedNonEmptyString),
  production: Schema.NullOr(TrimmedNonEmptyString),
  /** Agents push to these branches only after the user's last message orders it. */
  locked: Schema.Boolean,
});
export type AgentChangesProject = typeof AgentChangesProject.Type;

export const AgentChanges = Schema.Struct({
  /** False when this machine's Git is too old to ask the lock before a push. */
  lockWorks: Schema.Boolean,
  /** Newest first. */
  changes: Schema.Array(AgentChange),
  /** Every project whose repository has a remote. */
  projects: Schema.Record(ProjectId, AgentChangesProject),
});
export type AgentChanges = typeof AgentChanges.Type;

export const AgentChangesEdit = Schema.Union([
  Schema.Struct({ type: Schema.Literal("remove"), id: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("lock"), projectId: ProjectId, locked: Schema.Boolean }),
  /** Null takes the order back. */
  Schema.Struct({
    type: Schema.Literal("order"),
    ids: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(100)),
    target: Schema.NullOr(AgentChangeTarget),
  }),
]);
export type AgentChangesEdit = typeof AgentChangesEdit.Type;

export class AgentChangesError extends Schema.TaggedError<AgentChangesError>()(
  "AgentChangesError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}
