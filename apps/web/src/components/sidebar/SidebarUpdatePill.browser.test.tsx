import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { act, render } from "../../../test/render";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { cancelInstallWhenIdle } from "./useInstallWhenIdle";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    confirm: vi.fn<(message: string) => Promise<boolean>>(),
    threadsAtom: null as never as Atom.Writable<ReadonlyArray<{ readonly status: string }>>,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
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
// The pill only renders in the desktop app.
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  isElectron: true,
}));
vi.mock("./useUpdateEverything", () => ({
  useUpdateEverything: () => ({
    hasUpdates: mocks.hasUpdates,
    summary: "Update everything",
    version: null,
    providerCount: 0,
    rows: mocks.rows,
    restarts: [],
  }),
}));

vi.mock("../../localApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../localApi")>()),
  ensureLocalApi: () => ({ dialogs: { confirm: mocks.confirm } }),
}));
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

const RELEASE_NOTES: DesktopUpdateState["releaseNotes"] = [
  { version: "0.0.50-nightly.2", items: ["Faster sidebar."], totalItems: 1 },
];

function setup(
  update: DesktopUpdateState | null,
  {
    hasUpdates = false,
    rows = [],
  }: { hasUpdates?: boolean; rows?: ReadonlyArray<UpdateEverythingRow> } = {},
) {
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
}

function publish(update: DesktopUpdateState | null) {
  return act(() => {
    mocks.update = update;
    mocks.notify();
  });
}

const releaseNotes = () => document.querySelector('[aria-label="Update release notes"]');

describe("SidebarUpdatePill release notes", () => {
  it("closes when the release notes stop applying", async () => {
    setup(nightlyUpdate(RELEASE_NOTES));
    await using _screen = await render(<SidebarUpdatePill />);
    await userEvent.tab();
    await vi.waitFor(() => expect(releaseNotes()).not.toBeNull());

    await publish(nightlyUpdate([]));
    await vi.waitFor(() => expect(releaseNotes()).toBeNull());
  });

  it("opens when release notes arrive while the trigger has keyboard focus", async () => {
    setup(nightlyUpdate([]));
    await using _screen = await render(<SidebarUpdatePill />);
    await userEvent.tab();
    expect(releaseNotes()).toBeNull();

    await publish(
      nightlyUpdate([
        {
          version: "0.0.50-nightly.2",
          items: ["**One-time tasks.** Pick a date."],
          totalItems: 1,
          stats: "3 changes from 2 contributors",
          footer: "Plus 2 more bug fixes.",
        },
      ]),
    );
    await expect.element(page.getByText("One-time tasks.", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Plus 2 more bug fixes.")).toBeVisible();
  });
});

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
    window.desktopBridge = { installUpdate, downloadUpdate } as unknown as DesktopBridge;
    cancelInstallWhenIdle();
    mocks.confirm.mockReset();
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
    expect(mocks.confirm).not.toHaveBeenCalled();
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
    mocks.confirm.mockResolvedValue(true);
    await using screen = await render(<ForkPill />);
    await userEvent.click(screen.getByRole("button", { name: "Update", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Update now" }));

    await vi.waitFor(() => expect(installUpdate).toHaveBeenCalledOnce());
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringContaining("Any running tasks will be interrupted."),
    );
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
  it("does not refocus the update button after a pointer cancel", async () => {
    setup(null, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    const button = screen.getByRole("button", { name: "Update everything" });
    await userEvent.click(button);
    const cancel = page.getByRole("button", { name: "Cancel" });
    await expect.element(cancel).toBeVisible();

    await userEvent.click(cancel);
    await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    expect(document.activeElement).not.toBe(button.element());
  });

  it("returns focus to the update button after Escape", async () => {
    setup(null, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    const button = screen.getByRole("button", { name: "Update everything" });
    await userEvent.click(button);
    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.activeElement).toBe(button.element()));
  });

  it("exposes the machines as a table with each value in its column", async () => {
    const label = "DESKTOP-WORKSTATION-UPSTAIRS";
    setup(null, {
      hasUpdates: true,
      rows: [{ environmentId: null, label, app: "this-app", skipped: null, providers: ["Claude"] }],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    const table = page.getByRole("table");
    await expect.element(table.getByRole("columnheader", { name: "Machine" })).toBeVisible();
    await expect.element(table.getByRole("columnheader", { name: "T3 Code" })).toBeVisible();
    await expect.element(table.getByRole("columnheader", { name: "Providers" })).toBeVisible();
    const row = table.getByRole("row", { name: new RegExp(label) });
    await expect.element(row.getByRole("cell", { name: label, exact: true })).toBeVisible();
    await expect.element(row.getByRole("cell", { name: "Claude", exact: true })).toBeVisible();
  });
});
