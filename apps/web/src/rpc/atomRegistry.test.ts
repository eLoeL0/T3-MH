import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import { environmentShell } from "../state/shell";
import { environmentThreadStateAtom } from "../state/threads";
import { appAtomRegistry, holdServerData } from "./atomRegistry";

const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");

/** An atom with the label of the app's own source, and a value two steps away from it. */
function watch(label: string | undefined) {
  const source = Atom.make(0).pipe(Atom.withLabel(label ?? ""));
  const doubled = Atom.make((get) => get(source) * 2);
  const shown = Atom.make((get) => `${get(doubled)}`);
  const heard: Array<string> = [];
  const stop = appAtomRegistry.subscribe(shown, (value) => heard.push(value), { immediate: true });
  heard.length = 0;
  return {
    heard,
    stop,
    set: (value: number) => appAtomRegistry.set(source, value),
    read: () => appAtomRegistry.get(shown),
  };
}

describe("holdServerData", () => {
  it.each([
    ["the rows of all threads", environmentShell.stateAtom(environmentId)],
    ["a thread", environmentThreadStateAtom(environmentId, threadId)],
  ])("tells the newest value of %s once, on the last release", (_, source) => {
    const server = watch(source.label?.[0]);
    const release = holdServerData(1_000);
    const releaseNext = holdServerData(1_000);
    server.set(1);
    server.set(2);
    expect(server.read()).toBe("4");
    release();
    release();
    expect(server.heard).toEqual([]);
    releaseNext();
    expect(server.heard).toEqual(["4"]);
    server.set(3);
    expect(server.heard).toEqual(["4", "6"]);
    server.stop();
  });

  it("lets everything else through", () => {
    const local = watch("composer");
    const release = holdServerData(1_000);
    local.set(1);
    expect(local.heard).toEqual(["2"]);
    release();
    expect(local.heard).toEqual(["2"]);
    local.stop();
  });

  it("forgets a listener that left, and ends by itself", () => {
    vi.useFakeTimers();
    try {
      const label = environmentShell.stateAtom(environmentId).label?.[0];
      const stays = watch(label);
      const leaves = watch(label);
      holdServerData(1_000);
      stays.set(1);
      leaves.set(1);
      leaves.stop();
      vi.advanceTimersByTime(999);
      expect(stays.heard).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(stays.heard).toEqual(["2"]);
      expect(leaves.heard).toEqual([]);
      stays.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
