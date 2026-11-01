import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { flushSync } from "react-dom";

import { isMobileViewport } from "./components/ui/sidebar";
import { toastManager } from "./components/ui/toast";
import { useComposerDraftStore } from "./composerDraftStore";
import { isGridActive, resolveGridRemoval, resolveGridToggle } from "./sessionGrid.logic";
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

export function toggleSessionGrid(router: AnyRouter): void {
  if (isMobileViewport() || !useSidebarOrderStore.getState().published) return;
  const grid = useSessionGridStore.getState();
  const routeKey = readRouteThreadKey(router);
  const toggle = resolveGridToggle({ open: grid.open, shown: readShownGridKeys(), routeKey });
  if (toggle.hint) {
    grid.setOpen(false);
    toastManager.add({
      type: "info",
      title: "No sessions in the grid",
      description: 'Hover a session in the sidebar and choose "Add to grid".',
    });
    return;
  }
  if (!toggle.open) {
    grid.setOpen(false);
    return;
  }
  // Opening freezes the sidebar, and only the frozen order says which sessions are shown.
  flushSync(() => grid.setOpen(true));
  const { navigateTo } = resolveGridToggle({
    open: false,
    shown: readShownGridKeys(),
    routeKey,
  });
  const ref = navigateTo === null ? null : parseScopedThreadKey(navigateTo);
  if (ref !== null) {
    void router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  }
}

export function removeGridSession(router: AnyRouter, threadKey: string): void {
  const grid = useSessionGridStore.getState();
  const shown = readShownGridKeys();
  const routeKey = readRouteThreadKey(router);
  const { navigateTo, close } = resolveGridRemoval({
    threadKey,
    active: isGridActive({ open: grid.open, shownKeys: shown, routeKey }),
    shown,
    routeKey,
  });
  if (close) grid.setOpen(false);
  const ref = navigateTo === null ? null : parseScopedThreadKey(navigateTo);
  if (ref === null) {
    grid.toggleMember(threadKey);
    return;
  }
  void router
    .navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(ref),
      replace: true,
    })
    .then(() => {
      const current = useSessionGridStore.getState();
      if (current.members.includes(threadKey)) current.toggleMember(threadKey);
    });
}

/** Opens the grid if the new size leaves the route without a pane. */
export function pickGridSize(router: AnyRouter, rows: number, cols: number): void {
  const grid = useSessionGridStore.getState();
  grid.setSize(rows, cols);
  const active = isGridActive({
    open: grid.open,
    shownKeys: readShownGridKeys(),
    routeKey: readRouteThreadKey(router),
  });
  if (!active) toggleSessionGrid(router);
}
