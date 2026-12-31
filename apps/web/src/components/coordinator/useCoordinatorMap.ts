// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import { atomCommandFailureMessage, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorMap, CoordinatorMapChange } from "@t3tools/contracts/coordinatorMap";
import { applyCoordinatorMapChange, emptyCoordinatorMap } from "@t3tools/shared/coordinatorMap";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { toastManager } from "../ui/toast";
import { createCoordinatorOverlay, type LiveValue } from "./coordinatorOverlay";

/** The one server that keeps the map: this app's own, else the first connected one that can. */
export const mapEnvironmentIdAtom = Atom.make((get): EnvironmentId | null => {
  const configs = get(environmentServerConfigsAtom);
  const canKeep = (environmentId: EnvironmentId) =>
    configs.get(environmentId)?.environment.capabilities.coordinatorMap === true;
  const primary = get(primaryEnvironmentIdAtom);
  if (primary !== null) return canKeep(primary) ? primary : null;
  for (const environmentId of configs.keys()) {
    if (
      canKeep(environmentId) &&
      get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected"
    ) {
      return environmentId;
    }
  }
  return null;
}).pipe(Atom.withLabel("web-coordinator-map-environment"));

const liveMapAtom = Atom.make((get): LiveValue<CoordinatorMap> | null => {
  const environmentId = get(mapEnvironmentIdAtom);
  if (environmentId === null) return null;
  const result = get(serverEnvironment.coordinatorMapLive({ environmentId, input: {} }));
  const map = Option.getOrNull(AsyncResult.value(result));
  return map === null ? null : { environmentId, value: map };
}).pipe(Atom.withLabel("web-coordinator-map-live"));

const { valueAtom: mapAtom, change } = createCoordinatorOverlay({
  registry: appAtomRegistry,
  liveAtom: liveMapAtom,
  apply: (map: CoordinatorMap, next: CoordinatorMapChange, { now }) =>
    applyCoordinatorMapChange(map, next, now),
  send: (environmentId, input) =>
    runAtomCommand(appAtomRegistry, serverEnvironment.changeCoordinatorMap, {
      environmentId,
      input,
    }),
  onFailure: (result) =>
    void toastManager.add({
      type: "error",
      title: "The map could not be saved",
      description:
        result === null ? "The server is not connected." : atomCommandFailureMessage(result),
    }),
});

/** The threads on the map, by key. */
export const memberKeysAtom = Atom.make(
  (get): ReadonlySet<string> => new Set(get(mapAtom)?.members.map((member) => member.key)),
).pipe(Atom.withLabel("web-coordinator-map-members"));

const isMap = (map: CoordinatorMap | null) => map !== null;

/** Re-renders only when the server starts or stops to keep a map, not on each change of it. */
export function useCoordinatorMapControl() {
  return { supported: useAtomValue(mapAtom, isMap), change };
}

export function useCoordinatorMap(): {
  /** False without a connected server that keeps a map; `map` is then empty. */
  readonly supported: boolean;
  readonly map: CoordinatorMap;
  /** Shows at once and saves. A change that cannot be saved goes back with a message. */
  readonly change: (change: CoordinatorMapChange) => Promise<boolean>;
} {
  const map = useAtomValue(mapAtom);
  return { supported: map !== null, map: map ?? emptyCoordinatorMap, change };
}

/** For handlers: whether the thread is on the map right now. */
export const isOnCoordinatorMap = (threadKey: string): boolean =>
  appAtomRegistry.get(memberKeysAtom).has(threadKey);

/** Re-renders only when this thread goes on or off the map. */
export function useIsOnMap(threadKey: string): boolean {
  return useAtomValue(memberKeysAtom, (keys) => keys.has(threadKey));
}
