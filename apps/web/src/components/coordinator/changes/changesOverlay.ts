import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { AgentChanges, AgentChangesEdit } from "@t3tools/contracts/agentChanges";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { applyChangesEdit } from "./changesModel";

export interface LiveChanges {
  readonly environmentId: EnvironmentId;
  readonly list: AgentChanges;
}

interface PendingEdit {
  readonly edit: AgentChangesEdit;
  readonly at: string;
  /** What the server said when the user pressed. */
  readonly before: LiveChanges;
  readonly isSaved: boolean;
}

/** Shows the user's own edits over the server's list until the server's list has them. */
export function createChangesOverlay<E>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly liveAtom: Atom.Atom<LiveChanges | null>;
  readonly send: (
    environmentId: EnvironmentId,
    edit: AgentChangesEdit,
  ) => Promise<AtomCommandResult<AgentChanges, E>>;
  /** `result` is null when there is no server. */
  readonly onFailure: (
    result: Extract<AtomCommandResult<AgentChanges, E>, { readonly _tag: "Failure" }> | null,
  ) => void;
}) {
  const { registry, liveAtom } = input;
  const pendingAtom = Atom.make<ReadonlyArray<PendingEdit>>([]).pipe(Atom.keepAlive);
  const listAtom = Atom.make((get): AgentChanges | null => {
    const live = get(liveAtom);
    if (live === null) return null;
    return get(pendingAtom)
      .filter((pending) => pending.before.environmentId === live.environmentId)
      .reduce((list, pending) => applyChangesEdit(list, pending.edit, pending.at), live.list);
  }).pipe(Atom.withLabel("web-agent-changes"));

  let stopWatching: (() => void) | null = null;
  const setPending = (next: ReadonlyArray<PendingEdit>) => {
    const live = registry.get(liveAtom);
    const waiting = next.filter((pending) => !pending.isSaved || live === pending.before);
    registry.set(pendingAtom, waiting);
    if (waiting.length === 0) {
      stopWatching?.();
      stopWatching = null;
    } else {
      stopWatching ??= registry.subscribe(liveAtom, () => setPending(registry.get(pendingAtom)));
    }
  };

  /** Shows at once and saves. An edit that cannot be saved goes back with a message. */
  const edit = (next: AgentChangesEdit): void => {
    const before = registry.get(liveAtom);
    if (before === null) {
      input.onFailure(null);
      return;
    }
    const sent: PendingEdit = {
      edit: next,
      at: new Date().toISOString(),
      before,
      isSaved: false,
    };
    setPending([...registry.get(pendingAtom), sent]);
    void input.send(before.environmentId, next).then((result) => {
      const isSaved = result._tag === "Success";
      setPending(
        registry
          .get(pendingAtom)
          .flatMap((entry) => (entry !== sent ? [entry] : isSaved ? [{ ...sent, isSaved }] : [])),
      );
      if (!isSaved) input.onFailure(result);
    });
  };

  return { listAtom, edit };
}
