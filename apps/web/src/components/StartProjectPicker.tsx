import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { useGT, useMessages } from "gt-react";
import { type KeyboardEvent, useState } from "react";

import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { resolveShortcutCommand, threadJumpIndexFromCommand } from "../keybindings";
import { buildSidebarProjectPickerEntries } from "../sidebarProjectGrouping";
import { primaryServerKeybindingsAtom } from "../state/server";
import {
  type CommandPaletteActionItem,
  enumerateCommandPaletteItems,
  filterCommandPaletteGroups,
} from "./CommandPalette.logic";
import { useEnvironmentLookups, useSortedProjectGroups } from "./CommandPaletteLookups";
import {
  buildNewThreadInProjectItems,
  NEW_THREAD_NO_PROJECT_VALUE,
} from "./CommandPaletteProjectItems";
import { CommandPaletteResults } from "./CommandPaletteResults";
import { Command, CommandInput, CommandPanel } from "./ui/command";
import { DIALOG_SURFACE_CLASS } from "./ui/dialog-styles";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

/** The command palette's "New thread in" list, shown in the page instead of a dialog. */
export function StartProjectPicker() {
  const gt = useGT();
  const messages = useMessages();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { handleNewThread } = useHandleNewThread();
  const { scratchEnvironmentId, scratchWorkspaceRootFor, startScratchThread } = useScratchProject();
  const { environmentLabelById, projectEnvironmentLocationById } = useEnvironmentLookups();
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const [query, setQuery] = useState("");
  const [highlightedItemValue, setHighlightedItemValue] = useState<string | null>(null);

  const entries = buildSidebarProjectPickerEntries({
    groups: pickableProjectGroups(projectGroups),
    preferredProjectRef: null,
  });
  const scratchTargetEnvironmentId = scratchEnvironmentId(null);
  const pickerItems = buildNewThreadInProjectItems({
    entries,
    searchScope: "group",
    isScratch: (project) =>
      isScratchProject(project, scratchWorkspaceRootFor(project.environmentId)),
    currentProjectKey: null,
    projectGroupByTargetKey: new Map(
      entries.map(({ group, targetProject }) => [
        `${targetProject.environmentId}:${targetProject.id}`,
        group,
      ]),
    ),
    locationByEnvironmentId: projectEnvironmentLocationById,
    runProject: async (project) => {
      await handleNewThread(scopeProjectRef(project.environmentId, project.id));
    },
    noProject:
      scratchTargetEnvironmentId === null
        ? null
        : {
            title: gt`No project`,
            shortcutCommand: "chat.newWithoutProject",
            run: () => startScratchThread(scratchTargetEnvironmentId),
          },
  });

  // Only projects take a jump number; "No project" keeps its own shortcut.
  const numberedItems = enumerateCommandPaletteItems(
    pickerItems.filter((item) => item.value !== NEW_THREAD_NO_PROJECT_VALUE),
  );
  const numberedByValue = new Map(numberedItems.map((item) => [item.value, item]));
  const items = pickerItems.map((item) => numberedByValue.get(item.value) ?? item);

  const groups = filterCommandPaletteGroups(
    {
      activeGroups: items.length > 0 ? [{ value: "projects", label: gt`Projects`, items }] : [],
      query,
      isInSubmenu: true,
      projectSearchItems: [],
      threadSearchItems: [],
    },
    messages,
  );
  const shownItems = groups.flatMap((group) => group.items);
  // Kept rows never re-trigger the primitive's auto-highlight event, so default to the first row.
  const activeItemValue = shownItems.some((item) => item.value === highlightedItemValue)
    ? highlightedItemValue
    : (shownItems[0]?.value ?? null);

  const run = (item: CommandPaletteActionItem) => {
    void item.run().catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Unable to start thread`,
          description: thrownErrorMessage(error, messages) ?? gt`An unexpected error occurred.`,
        }),
      );
    });
  };

  // The sidebar's thread jumps would take these keys; here they pick the numbered project.
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: { modelPickerOpen: false, editableFocus: true },
    });
    if (command === null || threadJumpIndexFromCommand(command) === null) return;
    const item = shownItems.find((candidate) => candidate.shortcutCommand === command);
    event.preventDefault();
    event.stopPropagation();
    if (item?.kind === "action") run(item);
  };

  return (
    <div className={`${DIALOG_SURFACE_CLASS} w-full max-w-xl overflow-hidden text-start`}>
      <Command
        aria-label={gt`New thread in`}
        mode="none"
        items={shownItems.map((item) => item.value)}
        onItemHighlighted={(value) => {
          setHighlightedItemValue(typeof value === "string" ? value : null);
        }}
        onValueChange={(value) => {
          setHighlightedItemValue(null);
          setQuery(value);
        }}
        value={query}
      >
        <CommandInput placeholder={gt`Search projects…`} onKeyDown={handleKeyDown} />
        <CommandPanel className="flex max-h-[min(28rem,60vh)] min-h-0 flex-col">
          <CommandPaletteResults
            groups={groups}
            highlightedItemValue={activeItemValue}
            isActionsOnly={false}
            keybindings={keybindings}
            onExecuteItem={(item) => {
              if (item.kind === "action") run(item);
            }}
            emptyStateMessage={gt`No matching projects.`}
          />
        </CommandPanel>
      </Command>
    </div>
  );
}
