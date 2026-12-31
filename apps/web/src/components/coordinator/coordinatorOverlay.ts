import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { randomUUID } from "../../lib/utils";

export interface LiveValue<Value> {
  readonly environmentId: EnvironmentId;
  readonly value: Value;
}

interface Made {
  readonly now: string;
  readonly id: string;
}

interface PendingChange<Change> {
  readonly environmentId: EnvironmentId;
  readonly change: Change;
  readonly made: Made;
  /** The revision that holds this change; null until the server answers. */
  readonly savedAs: number | null;
}

/** Shows the user's own changes over the server's value until the server's value has them. */
export function createCoordinatorOverlay<
  Value extends { readonly revision: number },
  Change,
  E,
>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  /** The server's value; null while there is none to show. */
  readonly liveAtom: Atom.Atom<LiveValue<Value> | null>;
  readonly apply: (value: Value, change: Change, made: Made) => Value;
  readonly send: (
    environmentId: EnvironmentId,
    change: Change,
  ) => Promise<AtomCommandResult<Value, E>>;
  /** `result` is null when no server could take the change. */
  readonly onFailure: (
    result: Extract<AtomCommandResult<Value, E>, { readonly _tag: "Failure" }> | null,
    change: Change,
  ) => void;
}) {
  const { registry, liveAtom } = input;
  type Pending = PendingChange<Change>;
  const pendingAtom = Atom.make<ReadonlyArray<Pending>>([]).pipe(Atom.keepAlive);
  const valueAtom = Atom.make((get): Value | null => {
    const live = get(liveAtom);
    if (live === null) return null;
    return get(pendingAtom)
      .filter((pending) => pending.environmentId === live.environmentId)
      .reduce((value, pending) => input.apply(value, pending.change, pending.made), live.value);
  }).pipe(Atom.withLabel("web-coordinator-overlay"));

  let stopWatching: (() => void) | null = null;
  const setPending = (next: ReadonlyArray<Pending>) => {
    const live = registry.get(liveAtom);
    const waiting = next.filter(
      (pending) =>
        pending.savedAs === null ||
        live === null ||
        (live.environmentId === pending.environmentId && live.value.revision < pending.savedAs),
    );
    registry.set(pendingAtom, waiting);
    if (waiting.length === 0) {
      stopWatching?.();
      stopWatching = null;
    } else {
      stopWatching ??= registry.subscribe(liveAtom, () => setPending(registry.get(pendingAtom)));
    }
  };

  /**
   * Resolves when the server has answered. False when it did not save the change, and `onFailure`
   * then hears of it instead of the usual one.
   */
  const change = async (next: Change, onFailure = input.onFailure): Promise<boolean> => {
    const live = registry.get(liveAtom);
    if (live === null) {
      onFailure(null, next);
      return false;
    }
    const { environmentId } = live;
    const sent: Pending = {
      environmentId,
      change: next,
      made: { now: new Date().toISOString(), id: randomUUID() },
      savedAs: null,
    };
    setPending([...registry.get(pendingAtom), sent]);
    const result = await input.send(environmentId, next);
    const pending = registry.get(pendingAtom);
    if (result._tag === "Success") {
      setPending(
        pending.map((entry) =>
          entry === sent ? { ...sent, savedAs: result.value.revision } : entry,
        ),
      );
      return true;
    }
    setPending(pending.filter((entry) => entry !== sent));
    onFailure(result, next);
    return false;
  };

  return { valueAtom, change };
}
