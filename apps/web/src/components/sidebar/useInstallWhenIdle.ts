import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "~/connection/catalog";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";
import { createInstallWhenIdle } from "./installWhenIdle.logic";

// Threads on servers this app hosts stop when it restarts. Only subscribed while a wait is active.
const runningLocalThreadCountAtom = Atom.make((get) => {
  let count = 0;
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (
      entry.target._tag !== "PrimaryConnectionTarget" &&
      !isDesktopLocalConnectionTarget(entry.target)
    ) {
      continue;
    }
    for (const thread of get(environmentThreadShells.environmentThreadsAtom(environmentId))) {
      if (
        thread.status === "preparing" ||
        thread.status === "queued" ||
        thread.status === "starting" ||
        thread.status === "running" ||
        thread.status === "waiting"
      ) {
        count += 1;
      }
    }
  }
  return count;
}).pipe(Atom.withLabel("web-running-local-thread-count"));

const installWaitingAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-install-when-idle-waiting"),
);

const installWhenIdle = createInstallWhenIdle({
  readRunningThreads: () => appAtomRegistry.get(runningLocalThreadCountAtom),
  subscribeRunningThreads: (listener) =>
    appAtomRegistry.subscribe(runningLocalThreadCountAtom, listener),
  setWaiting: (waiting) => appAtomRegistry.set(installWaitingAtom, waiting),
});

export const requestInstallWhenIdle = installWhenIdle.request;
export const cancelInstallWhenIdle = installWhenIdle.cancel;

export function useInstallWhenIdleWaiting(): boolean {
  return useAtomValue(installWaitingAtom);
}
