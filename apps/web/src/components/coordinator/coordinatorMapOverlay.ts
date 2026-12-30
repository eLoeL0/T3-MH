import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorMap, CoordinatorMapChange } from "@t3tools/contracts/coordinatorMap";
import { applyCoordinatorMapChange } from "@t3tools/shared/coordinatorMap";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

export interface LiveCoordinatorMap {
  readonly environmentId: EnvironmentId;
  readonly map: CoordinatorMap;
}

interface PendingChange {
  readonly environmentId: EnvironmentId;
  readonly change: CoordinatorMapChange;
  readonly at: string;
  /** The revision that holds this change; null until the server answers. */
  readonly savedAs: number | null;
}

/** Shows the user's own changes over the server's map until the server's map has them. */
export function createCoordinatorMapOverlay<E>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  /** The server's map; null while there is none to show. */
  readonly liveAtom: Atom.Atom<LiveCoordinatorMap | null>;
  readonly send: (
    environmentId: EnvironmentId,
    change: CoordinatorMapChange,
  ) => Promise<AtomCommandResult<CoordinatorMap, E>>;
  /** `result` is null when no server could take the change. */
  readonly onFailure: (
    result: Extract<AtomCommandResult<CoordinatorMap, E>, { readonly _tag: "Failure" }> | null,
  ) => void;
}) {
  const { registry, liveAtom } = input;
  const pendingAtom = Atom.make<ReadonlyArray<PendingChange>>([]).pipe(Atom.keepAlive);
  const mapAtom = Atom.make((get): CoordinatorMap | null => {
    const live = get(liveAtom);
    if (live === null) return null;
    return get(pendingAtom)
      .filter((pending) => pending.environmentId === live.environmentId)
      .reduce(
        (map, pending) => applyCoordinatorMapChange(map, pending.change, pending.at),
        live.map,
      );
  }).pipe(Atom.withLabel("web-coordinator-map"));

  let stopWatching: (() => void) | null = null;
  const setPending = (next: ReadonlyArray<PendingChange>) => {
    const live = registry.get(liveAtom);
    const waiting = next.filter(
      (pending) =>
        pending.savedAs === null ||
        live === null ||
        (live.environmentId === pending.environmentId && live.map.revision < pending.savedAs),
    );
    registry.set(pendingAtom, waiting);
    if (waiting.length === 0) {
      stopWatching?.();
      stopWatching = null;
    } else {
      stopWatching ??= registry.subscribe(liveAtom, () => setPending(registry.get(pendingAtom)));
    }
  };

  const change = (next: CoordinatorMapChange): void => {
    const live = registry.get(liveAtom);
    if (live === null) {
      input.onFailure(null);
      return;
    }
    const { environmentId } = live;
    const sent: PendingChange = {
      environmentId,
      change: next,
      at: new Date().toISOString(),
      savedAs: null,
    };
    setPending([...registry.get(pendingAtom), sent]);
    void input.send(environmentId, next).then((result) => {
      const pending = registry.get(pendingAtom);
      if (result._tag === "Success") {
        setPending(
          pending.map((entry) =>
            entry === sent ? { ...sent, savedAs: result.value.revision } : entry,
          ),
        );
        return;
      }
      setPending(pending.filter((entry) => entry !== sent));
      input.onFailure(result);
    });
  };

  return { mapAtom, change };
}
