import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { type M, getMessages, msg, T, Var } from "gt-react";
import { ArrowRightIcon } from "lucide-react";

import {
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateReleaseUrl,
  getForkUpdateTitle,
} from "./desktopUpdate.logic";
import { toastManager } from "./ui/toast";

type DesktopUpdateShell = Pick<DesktopBridge, "openExternal">;

export async function openDesktopUpdateReleaseNotes(
  shell: DesktopUpdateShell | undefined,
  releaseUrl: string,
): Promise<void> {
  try {
    if (shell && (await shell.openExternal(releaseUrl))) return;
  } catch {}
  toastManager.add({
    type: "error",
    title: (await getMessages())(msg("Unable to open release notes")),
  });
}

function ReleaseNotesLink({
  shell,
  releaseUrl,
}: {
  shell: DesktopUpdateShell;
  releaseUrl: string;
}) {
  return (
    <button
      className="ml-2 inline cursor-pointer text-muted-foreground underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground"
      onClick={() => {
        void openDesktopUpdateReleaseNotes(shell, releaseUrl);
      }}
      type="button"
    >
      <T>Read more</T>
      <ArrowRightIcon
        aria-hidden
        className="ml-1 inline size-3 -rotate-45 align-[-0.125em]"
        strokeWidth={2.25}
      />
    </button>
  );
}

const UPSTREAM_NOTICE_DISMISSED_KEY = "t3code:upstream-release-notice-dismissed";
let shownUpstreamVersion: string | null = null;

function readDismissedUpstreamVersion(): string | null {
  try {
    return localStorage.getItem(UPSTREAM_NOTICE_DISMISSED_KEY);
  } catch {
    return null;
  }
}

function saveDismissedUpstreamVersion(version: string): void {
  try {
    localStorage.setItem(UPSTREAM_NOTICE_DISMISSED_KEY, version);
  } catch {
    // Without storage the notice returns on the next launch, which is harmless.
  }
}

export function showUpstreamReleaseToast(
  shell: DesktopUpdateShell,
  release: NonNullable<DesktopUpdateState["upstreamRelease"]>,
  m: M,
): void {
  if (
    shownUpstreamVersion === release.version ||
    readDismissedUpstreamVersion() === release.version
  ) {
    return;
  }
  shownUpstreamVersion = release.version;
  toastManager.add({
    type: "info",
    timeout: 0,
    title: m(msg("Official T3 Code has a new release")),
    description: (
      <>
        <T>
          Version <Var>{release.version}</Var>
        </T>
        <ReleaseNotesLink releaseUrl={release.url} shell={shell} />
      </>
    ),
    data: { onClose: () => saveDismissedUpstreamVersion(release.version) },
  });
}

export function showDesktopUpdateDownloadedToast(
  shell: DesktopUpdateShell,
  state: DesktopUpdateState,
  m: M,
  onUpdate?: () => void,
): void {
  const releaseUrl = getDesktopUpdateReleaseUrl(getDesktopUpdateDownloadedVersion(state));
  if (onUpdate) {
    toastManager.add({
      type: "success",
      title: state.releasedBy
        ? getForkUpdateTitle(state.releasedBy, m)
        : m(msg("Update downloaded")),
      actionProps: { children: m(msg("Update")), onClick: onUpdate },
    });
    return;
  }
  toastManager.add({
    type: "success",
    title: m(msg("Update downloaded")),
    description: (
      <>
        <T>Restart the app from the update button to install it.</T>
        {releaseUrl ? <ReleaseNotesLink releaseUrl={releaseUrl} shell={shell} /> : null}
      </>
    ),
  });
}
