import type { DesktopUpdateState, DesktopBridge } from "@t3tools/contracts/ipc";
import { getMessages } from "gt-react";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal, act } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";
import type * as Atom from "effect/reactivity/Atom";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { cancelInstallWhenIdle } from "./useInstallWhenIdle";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    threadsAtom: null as never as Atom.Writable<ReadonlyArray<{ readonly status: string }>>,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
        uncheckedProvidersNote: null,
      };
    },
  };
});

vi.mock("~/connection/catalog", async (importOriginal) => {
  const { Atom } = await import("effect/reactivity");
  const original = await importOriginal<typeof import("~/connection/catalog")>();
  return {
    ...original,
    environmentCatalog: {
      ...original.environmentCatalog,
      catalogValueAtom: Atom.make({
        entries: new Map([["local", { target: { _tag: "PrimaryConnectionTarget" } }]]),
      }),
    },
  };
});
vi.mock("~/state/threads", async (importOriginal) => {
  const { Atom } = await import("effect/reactivity");
  const original = await importOriginal<typeof import("~/state/threads")>();
  mocks.threadsAtom = Atom.make<ReadonlyArray<{ readonly status: string }>>([]).pipe(
    Atom.keepAlive,
  );
  return {
    ...original,
    environmentThreadShells: {
      ...original.environmentThreadShells,
      environmentThreadsAtom: () => mocks.threadsAtom,
    },
  };
});

function ForkPill() {
  return (
    <AppAtomRegistryProvider>
      <SidebarUpdatePill />
      <ConfirmDialogHost />
    </AppAtomRegistryProvider>
  );
}

function runningThreadShells(count: number) {
  return Array.from({ length: count }, () => ({ status: "running" }));
}

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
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
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
}

describe("SidebarUpdatePill fork builds", () => {
  function setupFork(status: "available" | "downloaded", runningThreads: number) {
    const installUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: nightlyUpdate([]),
    }));
    const downloadUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: nightlyUpdate([]),
    }));
    window.desktopBridge = {
      installUpdate,
      downloadUpdate,
      onUpdateState: () => () => {},
    } as unknown as DesktopBridge;
    cancelInstallWhenIdle();
    appAtomRegistry.set(mocks.threadsAtom, runningThreadShells(runningThreads));
    setup({
      ...nightlyUpdate([]),
      status,
      downloadedVersion: status === "downloaded" ? "0.0.50-nightly.2" : null,
      releasedBy: "Martin",
      isForkBuild: true,
    });
    return { installUpdate, downloadUpdate };
  }

  it("shows the release name and installs at once with no running threads", async () => {
    const { installUpdate, downloadUpdate } = setupFork("available", 0);
    await using screen = await render(<ForkPill />);
    await expect.element(screen.getByText("Martin updated the app")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Update", exact: true }));
    await vi.waitFor(() => expect(installUpdate).toHaveBeenCalledOnce());
    expect(downloadUpdate).toHaveBeenCalledOnce();
    expect(page.getByRole("alertdialog").query()).toBeNull();
  });

  it("waits for running threads, then installs when the last one finishes", async () => {
    const { installUpdate } = setupFork("downloaded", 1);
    await using screen = await render(<ForkPill />);
    await userEvent.click(screen.getByRole("button", { name: "Update", exact: true }));
    await expect.element(screen.getByText("Updating when tasks finish")).toBeVisible();
    expect(installUpdate).not.toHaveBeenCalled();

    await act(() => appAtomRegistry.set(mocks.threadsAtom, runningThreadShells(0)));
    await vi.waitFor(() => expect(installUpdate).toHaveBeenCalledOnce());
  });

  it("cancels the wait", async () => {
    const { installUpdate } = setupFork("downloaded", 1);
    await using screen = await render(<ForkPill />);
    await userEvent.click(screen.getByRole("button", { name: "Update", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect.element(screen.getByRole("button", { name: "Update", exact: true })).toBeVisible();

    await act(() => appAtomRegistry.set(mocks.threadsAtom, runningThreadShells(0)));
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("Update now warns before it interrupts running threads", async () => {
    const { installUpdate } = setupFork("downloaded", 1);
    await using screen = await render(<ForkPill />);
    await userEvent.click(screen.getByRole("button", { name: "Update", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Update now" }));

    await expect.element(page.getByText(/Any running tasks will be interrupted/)).toBeVisible();
    expect(installUpdate).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Confirm" }));
    await vi.waitFor(() => expect(installUpdate).toHaveBeenCalledOnce());
  });

  it("keeps the upstream control when the build has no release name", async () => {
    setup(nightlyUpdate([]));
    await using screen = await render(<ForkPill />);
    await expect
      .element(screen.getByRole("button", { name: "Update 0.0.50-nightly.2 ready to download" }))
      .toBeVisible();
    expect(screen.getByText("Martin updated the app").query()).toBeNull();
  });
});

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

describe("SidebarUpdatePill install", () => {
  it("moves the release notes into the install dialog when a screen reader opens it", async () => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    setup({
      ...nightlyUpdate([
        { version: "0.0.50-nightly.2", items: ["Faster sidebar scrolling."], totalItems: 1 },
      ]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.2",
    });
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    // Already loaded in the running app, where the dialog takes focus right after the press.
    await getMessages();
    await userEvent.tab();
    await expect.element(page.getByText("Faster sidebar scrolling.")).toBeVisible();

    // Screen readers turn Enter into a whole pointer press. Base UI ignores focus moves until its
    // 0 ms pointerdown timer fires, and in the app the dialog takes focus before that.
    const setTimeout = window.setTimeout;
    using _timers = vi
      .spyOn(window, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number) =>
        setTimeout(run, ms || 250)) as typeof window.setTimeout);
    const button = screen.getByRole("button", { name: /restart and install/ }).element();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    await expect.element(page.getByRole("button", { name: "Confirm" })).toHaveFocus();
    const notes = page.getByText("Faster sidebar scrolling.");
    await expect
      .element(
        page
          .getByRole("region", { name: "Update release notes" })
          .getByText("Faster sidebar scrolling."),
      )
      .toBeVisible();
    await expect.element(notes).toHaveLength(1);
  });
});

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each([
    ["one update button", "up-to-date", 7],
    ["the manual update notice and Update everything", "manual", 8],
  ] as const)("keeps every button inside with %s", async (_, status, count) => {
    await page.viewport(1280, 800);
    setup({ ...nightlyUpdate([]), status }, { hasUpdates: true });
    await using screen = await render(
      <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
        <Sidebar>
          <SidebarChromeFooter isElectron />
        </Sidebar>
      </SidebarProvider>,
    );
    const last = screen.getByRole("button", { name: "Update everything" });
    await expect.element(last).toBeVisible();
    const footer = last.element().closest('[data-sidebar="footer"]')!;
    expect(footer.querySelectorAll("button")).toHaveLength(count);
    expect(last.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  });
});
