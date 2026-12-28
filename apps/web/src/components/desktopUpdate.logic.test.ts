import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

import {
  getDesktopUpdateActionError,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateInstallConfirmationMessage,
  getDesktopUpdateReleaseUrl,
  installDesktopUpdate,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
  releasedBy: null,
  automaticChecksEnabled: true,
  upstreamNoticeEnabled: false,
  upstreamRelease: null,
  isForkBuild: false,
};

describe("fork update copy", () => {
  it.each([
    ["0.1.18-martin.22", "martin-0.1.18-martin.22"],
    ["0.1.18", "v0.1.18"],
  ])("links the notes of %s to the tag its release workflow creates", (version, tag) => {
    expect(getDesktopUpdateReleaseUrl(version, "owner/fork")).toBe(
      `https://github.com/owner/fork/releases/tag/${tag}`,
    );
  });

  it("names the releaser only when the build has one", () => {
    const available = { ...baseState, status: "available", availableVersion: "1.0.1" } as const;
    expect(getDesktopUpdateButtonTooltip({ ...available, releasedBy: "Martin" })).toBe(
      "Martin updated the app",
    );
    expect(getDesktopUpdateButtonTooltip(available)).toBe("Update 1.0.1 ready to download");
  });

  it("adds the resume note to the install warning on fork builds only", () => {
    const versions = { availableVersion: "1.0.1", downloadedVersion: "1.0.1" };
    const upstream = getDesktopUpdateInstallConfirmationMessage(versions);
    expect(upstream).not.toContain("Interrupted threads");
    expect(getDesktopUpdateInstallConfirmationMessage({ ...versions, isForkBuild: true })).toBe(
      `${upstream}\n\nInterrupted threads continue after the restart when that setting is on.`,
    );
  });
});

describe("desktop update button state", () => {
  it("explains a restart refused because the downloaded version changed", () => {
    const result = {
      accepted: false,
      completed: false,
      state: { ...baseState, status: "downloaded" as const, downloadedVersion: "1.2.0" },
    };
    expect(getDesktopUpdateActionError(result, "1.1.0")).toContain("1.2.0");
    expect(getDesktopUpdateActionError(result, "1.2.0")).toBeNull();
    expect(getDesktopUpdateActionError(result)).toBeNull();
  });

  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("reports an install the desktop refuses after accepting it", async () => {
    const downloaded: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    };
    const failed: DesktopUpdateState = {
      ...downloaded,
      message: "OSStatus error -60006.",
      errorContext: "install",
      canRetry: true,
    };
    const listeners = new Set<(state: DesktopUpdateState) => void>();
    const emit = (state: DesktopUpdateState) => listeners.forEach((listener) => listener(state));
    const install = installDesktopUpdate({
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      installUpdate: async () => {
        // A retry's pre-install check can restore the previous failure before the restart starts.
        emit(failed);
        return { accepted: true, completed: false, state: downloaded };
      },
    });
    let settled = false;
    void install.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    emit(failed);
    const result = await install;
    expect(getDesktopUpdateActionError(result)).toBe("OSStatus error -60006.");
    expect(listeners.size).toBe(0);
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });
});
