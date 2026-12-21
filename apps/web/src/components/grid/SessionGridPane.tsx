import { useDraggable, useDroppable } from "@dnd-kit/core";
import { parseScopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useRef, type CSSProperties, type ReactNode, type RefObject } from "react";

import { ComposerHandleContext, useComposerHandleContext } from "../../composerHandleContext";
import { removeGridSession } from "../../sessionGridActions";
import { cn } from "../../lib/utils";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { threadColorCss, useThreadColorStore } from "../../threadColorStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";

// These two own the dnd-kit subscriptions, so a drag never re-renders the pane's ChatView.
function PaneHeader({
  threadKey,
  canDrag,
  children,
}: {
  threadKey: string;
  canDrag: boolean;
  children: ReactNode;
}) {
  const { listeners, setNodeRef } = useDraggable({ id: threadKey, disabled: !canDrag });
  return (
    <header
      ref={setNodeRef}
      className={cn(
        "flex h-8 shrink-0 items-center gap-2 border-border border-b px-2",
        canDrag && "cursor-grab active:cursor-grabbing",
      )}
      data-session-grid-pane-header
      data-session-grid-pane-handle={canDrag ? "" : undefined}
      {...listeners}
    >
      {children}
    </header>
  );
}

function PaneDropZone({ threadKey }: { threadKey: string }) {
  const { active, isOver, setNodeRef } = useDroppable({ id: threadKey });
  // Catching the pointer while a drag runs keeps embedded iframes from swallowing its moves.
  return (
    <div
      ref={setNodeRef}
      aria-hidden
      className={cn(
        "absolute inset-0 z-20 rounded-lg",
        active === null && "pointer-events-none",
        isOver && "ring-2 ring-ring ring-inset",
      )}
      data-session-grid-drop-over={isOver ? "" : undefined}
    />
  );
}

export function SessionGridPane({
  threadKey,
  focused,
  background,
  canDrag,
  removablePresetId,
  gridRow,
  gridColumn,
  controlsSlot,
  tabPressedRef,
}: {
  threadKey: string;
  focused: boolean;
  background: boolean;
  canDrag: boolean;
  /** Project presets derive their panes, so only a custom preset offers Remove. */
  removablePresetId: string | null;
  gridRow: string;
  gridColumn: string;
  controlsSlot: HTMLElement | null;
  tabPressedRef: RefObject<boolean>;
}) {
  const router = useRouter();
  const gt = useGT();
  const threadRef = parseScopedThreadKey(threadKey);
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(
    threadRef && shell ? scopeProjectRef(threadRef.environmentId, shell.projectId) : null,
  );
  const color = useThreadColorStore((store) => store.colors[threadKey]);
  // The app-wide composer handle follows focus, so the palette and panels reach this pane.
  const sharedComposerRef = useComposerHandleContext();
  const paneComposerRef = useRef<ChatComposerHandle | null>(null);

  if (threadRef === null) return null;

  const focusPane = () => {
    if (focused || background) return;
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      replace: true,
    });
  };
  const style = {
    gridRow,
    gridColumn,
    ...(color ? { "--session-color": threadColorCss(color) } : {}),
    borderWidth: "0.5px",
    borderColor: focused
      ? "color-mix(in oklab, var(--session-color, var(--ring)) 70%, var(--border))"
      : "color-mix(in oklab, var(--session-color, var(--border)) 55%, var(--border))",
    boxShadow: focused
      ? "0 0 12px color-mix(in oklab, var(--session-color, var(--ring)) 40%, transparent)"
      : "0 0 0 transparent",
  } as CSSProperties;

  return (
    <section
      aria-label={shell?.title ?? gt`Session`}
      className="relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-background transition-[border-color,box-shadow] duration-150 ease-out data-focused:z-10 motion-reduce:transition-none"
      data-session-grid-pane={threadKey}
      data-focused={focused ? "" : undefined}
      data-workspace-unavailable={focused ? undefined : "true"}
      style={style}
      onPointerDownCapture={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-grid-pane-remove]")) {
          return;
        }
        focusPane();
      }}
      onFocusCapture={() => {
        if (tabPressedRef.current) focusPane();
      }}
    >
      <PaneDropZone threadKey={threadKey} />
      <PaneHeader threadKey={threadKey} canDrag={canDrag}>
        {project ? <ProjectFavicon project={project} className="size-3.5" /> : null}
        <span className="min-w-0 flex-1 truncate font-medium text-xs">{shell?.title}</span>
        {removablePresetId === null ? null : (
          <Button
            aria-label={gt`Remove from grid`}
            data-grid-pane-remove
            size="icon-xs"
            variant="ghost"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => removeGridSession(router, threadKey, removablePresetId)}
          >
            <XIcon />
          </Button>
        )}
      </PaneHeader>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ComposerHandleContext value={focused ? sharedComposerRef : paneComposerRef}>
          <BackgroundThreadContext value={background || !focused}>
            <ChatView
              environmentId={threadRef.environmentId}
              threadId={threadRef.threadId}
              routeKind="server"
              gridPane={{ controlsSlot }}
            />
          </BackgroundThreadContext>
        </ComposerHandleContext>
      </div>
    </section>
  );
}
