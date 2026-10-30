import { inboxTaskTitle, splitInboxTaskList } from "@t3tools/client-runtime/state/inbox";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  INBOX_TASK_MAX_CHARS,
  type EnvironmentId,
  type OrchestrationV2InboxPriority,
  type OrchestrationV2InboxWorkspace,
  type ProjectId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { INBOX_PRIORITIES, INBOX_PRIORITY_LABELS } from "@t3tools/shared/inbox";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useId, useState } from "react";

import { deriveEffectiveComposerModelState } from "../../composerDraftStore";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { vcsEnvironment } from "../../state/vcs";
import { DEFAULT_INTERACTION_MODE, type Project } from "../../types";
import {
  resolveComposerInteractionMode,
  resolveComposerProviderSelection,
} from "../ChatView.logic";
import { getComposerProviderState } from "../chat/composerProviderState";
import { resolveCompatibleRuntimeMode } from "../chat/runtimeModeConfig";
import { useEnvironmentLookups, useSortedProjectGroups } from "../CommandPaletteLookups";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

type FiledThread = { environmentId: EnvironmentId; threadId: ThreadId };

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function projectKey(project: { environmentId: EnvironmentId; id: ProjectId }) {
  return `${project.environmentId}:${project.id}`;
}

/** The model, runtime and interaction mode the composer gives a brand-new thread in this project. */
function resolveNewThreadDefaults(
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  project: Project,
) {
  const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
  const projectModelSelection = projectSettings.defaultModelSelection;
  const selection = resolveComposerProviderSelection({
    entries: providerInstanceEntriesFor(providers, settings, project.id),
    candidateInstanceIds: [projectModelSelection?.instanceId],
    lockedProvider: null,
    lockedInstanceId: undefined,
  });
  const entry = selection.selectedProviderEntry;
  if (entry === undefined) return null;
  const instanceId = entry.instanceId;
  const modelState = deriveEffectiveComposerModelState({
    draft: null,
    providers,
    selectedProvider: entry.driverKind,
    selectedInstanceId: instanceId,
    threadModelSelection: null,
    projectModelSelection,
    settings,
  });
  const providerState = getComposerProviderState({
    provider: entry.driverKind,
    model: modelState.selectedModel,
    models: entry.models,
    modelOptions: modelState.modelOptions?.[instanceId],
    planModeEnabled: settings.planModeEnabled,
  });
  return {
    modelSelection: createModelSelection(
      instanceId,
      modelState.selectedModel,
      providerState.modelOptionsForDispatch,
    ),
    runtimeMode: resolveCompatibleRuntimeMode(
      projectSettings.defaultRuntimeMode,
      entry.snapshot.supportedRuntimeModes,
    ).mode,
    interactionMode: resolveComposerInteractionMode({
      planModeEnabled: settings.planModeEnabled,
      provider: entry.snapshot,
      interactionMode: DEFAULT_INTERACTION_MODE,
    }).interactionMode,
  };
}

export function FileTaskDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultProject?: { environmentId: EnvironmentId; projectId: ProjectId } | null;
  onFiled?: (threads: ReadonlyArray<FiledThread>) => void;
}) {
  const id = useId();
  const { environmentLabelById } = useEnvironmentLookups();
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const projects = projectGroups.flatMap((group) =>
    group.memberProjects.map((member) => ({
      project: member,
      label:
        group.memberProjects.length > 1 && member.environmentLabel
          ? `${group.displayName} · ${member.environmentLabel}`
          : group.displayName,
    })),
  );
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [priority, setPriority] = useState<OrchestrationV2InboxPriority | null>(null);
  const [pickedWorkspace, setPickedWorkspace] = useState<OrchestrationV2InboxWorkspace>("worktree");
  const [text, setText] = useState("");
  const [splitEnabled, setSplitEnabled] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInboxTask = useOrchestrationCommand(threadEnvironment.fileInboxTask, {
    reportFailure: false,
  });

  const defaultKey = props.defaultProject
    ? `${props.defaultProject.environmentId}:${props.defaultProject.projectId}`
    : null;
  const selected =
    projects.find((entry) => projectKey(entry.project) === pickedKey) ??
    projects.find((entry) => projectKey(entry.project) === defaultKey) ??
    projects[0] ??
    null;
  const project = selected?.project ?? null;
  const environmentId = project?.environmentId ?? ("" as EnvironmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_PROVIDERS;
  const vcsStatus = useEnvironmentQuery(
    project === null || !props.open
      ? null
      : vcsEnvironment.status({ environmentId, input: { cwd: project.workspaceRoot } }),
  );
  const isRepo = vcsStatus.data?.isRepo;
  const workspace: OrchestrationV2InboxWorkspace = isRepo === false ? "root" : pickedWorkspace;
  const tasks = splitInboxTaskList(text);
  const splitting = tasks !== null && splitEnabled;
  const trimmed = text.trim();
  const tooLong = (splitting ? tasks : [trimmed]).some(
    (task) => task.length > INBOX_TASK_MAX_CHARS,
  );
  const canSubmit = project !== null && trimmed.length > 0 && !tooLong && !sending;

  const reset = () => {
    setPickedKey(null);
    setPriority(null);
    setPickedWorkspace("worktree");
    setText("");
    setSplitEnabled(true);
    setError(null);
  };

  const close = () => {
    setPickedKey(null);
    props.onOpenChange(false);
  };

  const submit = async () => {
    if (!canSubmit || project === null) return;
    const defaults = resolveNewThreadDefaults(settings, providers, project);
    if (defaults === null) {
      setError("No provider is available in this project's environment.");
      return;
    }
    setSending(true);
    setError(null);
    const filed: FiledThread[] = [];
    const queue = splitting ? tasks : [trimmed];
    for (const taskText of queue) {
      const result = await fileInboxTask({
        environmentId: project.environmentId,
        input: {
          projectId: project.id,
          title: inboxTaskTitle(taskText),
          text: taskText,
          priority,
          workspace,
          ...defaults,
        },
      });
      if (result._tag === "Failure") {
        const cause = squashAtomCommandFailure(result);
        const message = cause instanceof Error ? cause.message : "Could not file the task.";
        if (filed.length > 0) {
          const remaining = queue.slice(filed.length);
          setText(
            remaining.length > 1 ? remaining.map((item) => `- ${item}`).join("\n") : remaining[0]!,
          );
          setError(`Filed ${filed.length}, then failed: ${message}`);
        } else {
          setError(message);
        }
        break;
      }
      filed.push({ environmentId: project.environmentId, threadId: result.value });
    }
    setSending(false);
    if (filed.length > 0) props.onFiled?.(filed);
    if (filed.length === queue.length) {
      reset();
      close();
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? props.onOpenChange(true) : close())}>
      <DialogPopup className="sm:max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>File a task</DialogTitle>
            <DialogDescription>
              The task waits in the Inbox and starts when a slot is free.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-project`}>Project</Label>
                <Select
                  value={selected ? projectKey(selected.project) : null}
                  items={Object.fromEntries(
                    projects.map((entry) => [projectKey(entry.project), entry.label]),
                  )}
                  onValueChange={(value) => {
                    if (typeof value === "string") setPickedKey(value);
                  }}
                  disabled={projects.length === 0}
                >
                  <SelectTrigger id={`${id}-project`}>
                    <SelectValue placeholder="No projects" />
                  </SelectTrigger>
                  <SelectPopup>
                    {projects.map((entry) => (
                      <SelectItem key={projectKey(entry.project)} value={projectKey(entry.project)}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label id={`${id}-priority`}>Priority</Label>
                  <ToggleGroup
                    aria-labelledby={`${id}-priority`}
                    className="w-full *:flex-1"
                    value={priority ? [priority] : []}
                    onValueChange={(next) => {
                      const value = next[0];
                      setPriority(
                        INBOX_PRIORITIES.find((candidate) => candidate === value) ?? null,
                      );
                    }}
                  >
                    {INBOX_PRIORITIES.map((value) => (
                      <Toggle key={value} value={value}>
                        {INBOX_PRIORITY_LABELS[value]}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label id={`${id}-workspace`}>Run in</Label>
                  <ToggleGroup
                    aria-labelledby={`${id}-workspace`}
                    className="w-full *:flex-1"
                    value={[workspace]}
                    onValueChange={(next) => {
                      const value = next[0];
                      if (value === "worktree" || value === "root") setPickedWorkspace(value);
                    }}
                  >
                    <Toggle value="worktree" disabled={isRepo === false}>
                      Worktree
                    </Toggle>
                    <Toggle value="root">Project folder</Toggle>
                  </ToggleGroup>
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-prompt`}>Task</Label>
                <Textarea
                  id={`${id}-prompt`}
                  autoFocus
                  rows={6}
                  value={text}
                  placeholder="Describe the task. A list becomes one task per item."
                  onChange={(event) => {
                    setText(event.currentTarget.value);
                    setError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }}
                />
              </div>
              {tasks !== null ? (
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={splitEnabled}
                    onCheckedChange={(checked) => setSplitEnabled(checked === true)}
                  />
                  File as {tasks.length} separate tasks
                </label>
              ) : null}
              {error || tooLong ? (
                <p role="alert" className="text-destructive-foreground text-sm">
                  {error ??
                    `A task can be at most ${INBOX_TASK_MAX_CHARS.toLocaleString()} characters.`}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {splitting ? `File ${tasks.length} tasks` : "File task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
