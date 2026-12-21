import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { getMessages, msg } from "gt-react";
import { flushSync } from "react-dom";

import { isMobileViewport } from "./components/ui/sidebar";
import { toastManager } from "./components/ui/toast";
import { useComposerDraftStore } from "./composerDraftStore";
import {
  gridTogglePreset,
  isGridActive,
  resolveGridRemoval,
  resolveGridToggle,
} from "./sessionGrid.logic";
import { useSessionGridStore } from "./sessionGridStore";
import { readShownGridKeys, useSidebarOrderStore } from "./sidebarOrderStore";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "./threadRoutes";

export function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

async function showEmptyGridHint(): Promise<void> {
  const m = await getMessages();
  toastManager.add({
    type: "info",
    title: m(msg("No sessions in the grid")),
    description: m(msg('Hover a session in the sidebar and choose "Add to grid".')),
  });
}

function navigateToGridPane(router: AnyRouter, threadKey: string | null): void {
  const ref = threadKey === null ? null : parseScopedThreadKey(threadKey);
  if (ref !== null) {
    void router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  }
}

/** Opening freezes the sidebar, and only the frozen order says which sessions are shown. */
function openActiveGridPreset(router: AnyRouter, routeKey: string | null): void {
  const grid = useSessionGridStore.getState();
  flushSync(() => grid.setOpen(true));
  const { navigateTo } = resolveGridToggle({ open: false, shown: readShownGridKeys(), routeKey });
  navigateToGridPane(router, navigateTo);
}

export function toggleSessionGrid(router: AnyRouter): void {
  if (isMobileViewport() || !useSidebarOrderStore.getState().published) return;
  const grid = useSessionGridStore.getState();
  const preset = gridTogglePreset(grid);
  if (preset !== null && preset.id !== grid.activePresetId) grid.setActivePreset(preset.id);
  const routeKey = readRouteThreadKey(router);
  const toggle = resolveGridToggle({ open: grid.open, shown: readShownGridKeys(), routeKey });
  if (toggle.hint) {
    grid.setOpen(false);
    void showEmptyGridHint();
    return;
  }
  if (!toggle.open) {
    grid.setOpen(false);
    return;
  }
  openActiveGridPreset(router, routeKey);
}

export function activatePreset(router: AnyRouter, id: string): void {
  const grid = useSessionGridStore.getState();
  grid.setActivePreset(id);
  if (isMobileViewport() || !useSidebarOrderStore.getState().published) return;
  if (readShownGridKeys().length === 0) {
    grid.setOpen(false);
    void showEmptyGridHint();
    return;
  }
  openActiveGridPreset(router, readRouteThreadKey(router));
}

export function toggleProjectPreset(router: AnyRouter, projectKey: string): void {
  const grid = useSessionGridStore.getState();
  const existing = grid.presets.find(
    (preset) => preset.source.kind === "project" && preset.source.projectKey === projectKey,
  );
  if (existing === undefined) activatePreset(router, grid.addProjectPreset(projectKey));
  else grid.deletePreset(existing.id);
}

export function removeGridSession(router: AnyRouter, threadKey: string, presetId: string): void {
  const grid = useSessionGridStore.getState();
  const shown = readShownGridKeys();
  const routeKey = readRouteThreadKey(router);
  const { navigateTo, close } = resolveGridRemoval({
    threadKey,
    active:
      presetId === grid.activePresetId &&
      isGridActive({ open: grid.open, shownKeys: shown, routeKey }),
    shown,
    routeKey,
  });
  if (close) grid.setOpen(false);
  const ref = navigateTo === null ? null : parseScopedThreadKey(navigateTo);
  if (ref === null) {
    grid.removeMember(presetId, threadKey);
    return;
  }
  void router
    .navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(ref),
      replace: true,
    })
    .then(() => useSessionGridStore.getState().removeMember(presetId, threadKey));
}

/** Opens the grid if the new size leaves the route without a pane. */
export function pickGridSize(router: AnyRouter, rows: number, cols: number): void {
  const grid = useSessionGridStore.getState();
  const preset = gridTogglePreset(grid);
  if (preset !== null) grid.setPresetSize(preset.id, rows, cols);
  const active = isGridActive({
    open: grid.open,
    shownKeys: readShownGridKeys(),
    routeKey: readRouteThreadKey(router),
  });
  if (!active) toggleSessionGrid(router);
}
