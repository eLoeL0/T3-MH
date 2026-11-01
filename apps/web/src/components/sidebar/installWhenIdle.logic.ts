export type InstallStep = "install" | "wait";
export type InstallRequestOutcome = "installed" | "waiting" | "failed" | "cancelled";

export function decideInstallStep(input: { readonly runningThreads: number }): InstallStep {
  return input.runningThreads > 0 ? "wait" : "install";
}

export function createInstallWhenIdle(deps: {
  readonly readRunningThreads: () => number;
  readonly subscribeRunningThreads: (listener: () => void) => () => void;
  readonly setWaiting: (waiting: boolean) => void;
}) {
  let activeRequest: object | null = null;
  let unsubscribe: (() => void) | null = null;

  const stop = () => {
    unsubscribe?.();
    unsubscribe = null;
    activeRequest = null;
    deps.setWaiting(false);
  };
  const shouldInstall = () =>
    decideInstallStep({ runningThreads: deps.readRunningThreads() }) === "install";

  return {
    cancel: stop,
    request: async ({
      download,
      install,
    }: {
      readonly download?: () => Promise<boolean>;
      readonly install: () => Promise<boolean>;
    }): Promise<InstallRequestOutcome> => {
      if (activeRequest !== null) return "waiting";
      const request = {};
      activeRequest = request;
      deps.setWaiting(true);

      if (download && !(await download())) {
        if (activeRequest === request) stop();
        return "failed";
      }
      if (activeRequest !== request) return "cancelled";

      if (shouldInstall()) {
        stop();
        return (await install()) ? "installed" : "failed";
      }
      unsubscribe = deps.subscribeRunningThreads(() => {
        if (activeRequest !== request || !shouldInstall()) return;
        stop();
        void install();
      });
      return "waiting";
    },
  };
}
