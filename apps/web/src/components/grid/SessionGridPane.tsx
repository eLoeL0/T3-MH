import { parseScopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useRef, type CSSProperties, type RefObject } from "react";

import { ComposerHandleContext, useComposerHandleContext } from "../../composerHandleContext";
import { removeGridSession } from "../../sessionGridActions";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { threadColorCss, useThreadColorStore } from "../../threadColorStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";

export function SessionGridPane({
  threadKey,
  focused,
  background,
  gridRow,
  gridColumn,
  controlsSlot,
  tabPressedRef,
}: {
  threadKey: string;
  focused: boolean;
  background: boolean;
  gridRow: string;
  gridColumn: string;
  controlsSlot: HTMLElement | null;
  tabPressedRef: RefObject<boolean>;
}) {
  const router = useRouter();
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
    borderColor: focused
      ? "var(--session-color, var(--ring))"
      : "color-mix(in oklab, var(--session-color, var(--border)) 55%, var(--border))",
    boxShadow: focused ? "0 0 16px var(--session-color, var(--ring))" : "0 0 0 transparent",
  } as CSSProperties;

  return (
    <section
      aria-label={shell?.title ?? "Session"}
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
      <header
        className="flex h-8 shrink-0 items-center gap-2 border-border border-b px-2"
        data-session-grid-pane-header
      >
        {project ? <ProjectFavicon project={project} className="size-3.5" /> : null}
        <span className="min-w-0 flex-1 truncate font-medium text-xs">{shell?.title}</span>
        <Button
          aria-label="Remove from grid"
          data-grid-pane-remove
          size="icon-xs"
          variant="ghost"
          onClick={() => removeGridSession(router, threadKey)}
        >
          <XIcon />
        </Button>
      </header>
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
