import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";

import { render } from "../../../test/render";
import { useSessionGridStore } from "../../sessionGridStore";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { clearSidebarOrder, publishSidebarOrder } from "../../sidebarOrderStore";
import { SidebarProjectFolderHeader } from "./SidebarProjectFolderHeader";

const environmentId = EnvironmentId.make("env");
const [group] = buildSidebarProjectSnapshots({
  projects: [
    {
      id: ProjectId.make("project"),
      environmentId,
      title: "Repo",
      workspaceRoot: "/work/repo",
      defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      scripts: [],
    },
  ],
  settings: DEFAULT_CLIENT_SETTINGS,
  primaryEnvironmentId: environmentId,
  resolveEnvironmentLabel: (id) => id,
});
const folder = group!;
const threadKey = scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make("thread")));

async function setup(input: { gridOn: boolean }) {
  await page.viewport(1400, 900);
  useSessionGridStore.setState({
    presets: input.gridOn
      ? [
          {
            id: "project-grid",
            name: null,
            rows: 2,
            cols: 2,
            source: { kind: "project", projectKey: folder.projectKey },
          },
        ]
      : [],
    activePresetId: null,
    lastCustomPresetId: null,
    open: false,
  });
  clearSidebarOrder();
  publishSidebarOrder({
    orderKeys: [threadKey],
    existingKeys: new Set([threadKey]),
    locations: new Map([[threadKey, { section: "active", folderKey: folder.projectKey }]]),
    projectKeys: new Map([[threadKey, folder.projectKey]]),
    projectNames: new Map([[folder.projectKey, folder.displayName]]),
    canDrag: new Set(),
    movePane: null,
  });
  const onToggle = vi.fn();
  const element = (
    <ul>
      <SidebarProjectFolderHeader
        group={folder}
        collapsed={false}
        gridAvailable
        hiddenThreads={[]}
        hiddenWorkingCount={null}
        onDragProject={undefined}
        draggedProject={undefined}
        onDropProject={() => {}}
        onToggle={onToggle}
        onNewThread={() => {}}
        onContextMenu={() => {}}
      />
    </ul>
  );
  return { element, onToggle };
}

const headerRow = () => document.querySelector<HTMLElement>("[data-project-folder]")!;

describe("SidebarProjectFolderHeader grid", () => {
  it("folds the project on a header click while the project is not a grid", async () => {
    const { element, onToggle } = await setup({ gridOn: false });
    await using _screen = await render(element);
    await userEvent.click(headerRow());
    expect(onToggle).toHaveBeenCalledExactlyOnceWith(folder);
    expect(useSessionGridStore.getState().open).toBe(false);
  });

  it("opens the project grid on a header click, and only the chevron folds it", async () => {
    const { element, onToggle } = await setup({ gridOn: true });
    await using _screen = await render(element);
    await userEvent.click(headerRow());
    expect(onToggle).not.toHaveBeenCalled();
    expect(useSessionGridStore.getState()).toMatchObject({
      activePresetId: "project-grid",
      open: true,
    });

    await userEvent.click(page.getByRole("button", { name: "Collapse Repo" }));
    expect(onToggle).toHaveBeenCalledExactlyOnceWith(folder);
  });
});
