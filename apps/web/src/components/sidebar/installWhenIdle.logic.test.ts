import { describe, expect, it, vi } from "vite-plus/test";

import { createInstallWhenIdle, decideInstallStep } from "./installWhenIdle.logic";

function setup(initialRunning: number) {
  let running = initialRunning;
  const listeners = new Set<() => void>();
  const waiting: Array<boolean> = [];
  const install = vi.fn(async () => true);
  const controller = createInstallWhenIdle({
    readRunningThreads: () => running,
    subscribeRunningThreads: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setWaiting: (value) => waiting.push(value),
  });
  const setRunning = (value: number) => {
    running = value;
    for (const listener of listeners) listener();
  };
  return { controller, install, listeners, setRunning, waiting };
}

describe("decideInstallStep", () => {
  it.each([
    [0, "install"],
    [1, "wait"],
    [3, "wait"],
  ] as const)("with %i running threads gives %s", (runningThreads, step) => {
    expect(decideInstallStep({ runningThreads })).toBe(step);
  });
});

describe("createInstallWhenIdle", () => {
  it("installs at once with no running threads", async () => {
    const { controller, install, waiting } = setup(0);
    await expect(controller.request({ install })).resolves.toBe("installed");
    expect(install).toHaveBeenCalledOnce();
    expect(waiting.at(-1)).toBe(false);
  });

  it("waits, and the last finishing thread installs once", async () => {
    const { controller, install, listeners, setRunning, waiting } = setup(2);
    await expect(controller.request({ install })).resolves.toBe("waiting");
    expect(waiting.at(-1)).toBe(true);

    setRunning(1);
    expect(install).not.toHaveBeenCalled();
    setRunning(0);
    setRunning(0);
    expect(install).toHaveBeenCalledOnce();
    expect(waiting.at(-1)).toBe(false);
    expect(listeners.size).toBe(0);
  });

  it("cancel stops the wait", async () => {
    const { controller, install, listeners, setRunning, waiting } = setup(1);
    await controller.request({ install });
    controller.cancel();
    setRunning(0);
    expect(install).not.toHaveBeenCalled();
    expect(waiting.at(-1)).toBe(false);
    expect(listeners.size).toBe(0);
  });

  it("downloads first, then decides", async () => {
    const { controller, install } = setup(0);
    const download = vi.fn(async () => {
      expect(install).not.toHaveBeenCalled();
      return true;
    });
    await expect(controller.request({ download, install })).resolves.toBe("installed");
    expect(download).toHaveBeenCalledOnce();
    expect(install).toHaveBeenCalledOnce();
  });

  it("does not install after a failed download", async () => {
    const { controller, install, waiting } = setup(0);
    await expect(controller.request({ download: async () => false, install })).resolves.toBe(
      "failed",
    );
    expect(install).not.toHaveBeenCalled();
    expect(waiting.at(-1)).toBe(false);
  });

  it("does not install when cancelled during the download", async () => {
    const { controller, install } = setup(0);
    const outcome = controller.request({
      download: async () => {
        controller.cancel();
        return true;
      },
      install,
    });
    await expect(outcome).resolves.toBe("cancelled");
    expect(install).not.toHaveBeenCalled();
  });

  it("reports a failed install", async () => {
    const { controller, waiting } = setup(0);
    await expect(controller.request({ install: async () => false })).resolves.toBe("failed");
    expect(waiting.at(-1)).toBe(false);
  });
});
