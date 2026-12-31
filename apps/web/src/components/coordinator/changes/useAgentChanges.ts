// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import { atomCommandFailureMessage, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { AgentChanges, AgentChangesEdit } from "@t3tools/contracts/agentChanges";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { environmentPresentations } from "../../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../../state/primaryEnvironment";
import { environmentServerConfigsAtom, serverEnvironment } from "../../../state/server";
import { toastManager } from "../../ui/toast";
import { createChangesOverlay, type LiveChanges } from "./changesOverlay";

/** The same server that keeps the map. */
const changesEnvironmentIdAtom = Atom.make((get): EnvironmentId | null => {
  const configs = get(environmentServerConfigsAtom);
  const canKeep = (environmentId: EnvironmentId) =>
    configs.get(environmentId)?.environment.capabilities.agentChanges === true;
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
}).pipe(Atom.withLabel("web-agent-changes-environment"));

const liveChangesAtom = Atom.make((get): LiveChanges | null => {
  const environmentId = get(changesEnvironmentIdAtom);
  if (environmentId === null) return null;
  const result = get(serverEnvironment.agentChangesLive({ environmentId, input: {} }));
  const list = Option.getOrNull(AsyncResult.value(result));
  return list === null ? null : { environmentId, list };
}).pipe(Atom.withLabel("web-agent-changes-live"));

const mayEditAtom = Atom.make((get) => {
  const environmentId = get(changesEnvironmentIdAtom);
  return (
    environmentId !== null && get(serverEnvironment.editAgentChanges.permissionAtom(environmentId))
  );
}).pipe(Atom.withLabel("web-agent-changes-may-edit"));

const { listAtom, edit } = createChangesOverlay({
  registry: appAtomRegistry,
  liveAtom: liveChangesAtom,
  send: (environmentId, input) =>
    runAtomCommand(appAtomRegistry, serverEnvironment.editAgentChanges, { environmentId, input }),
  onFailure: (result) =>
    void toastManager.add({
      type: "error",
      title: "The list of changes could not be saved",
      description:
        result === null ? "The server is not connected." : atomCommandFailureMessage(result),
    }),
});

export function useAgentChanges(): {
  /** Null without a connected server that keeps the list. */
  readonly environmentId: EnvironmentId | null;
  /** Null until the first list is here. */
  readonly list: AgentChanges | null;
  readonly mayEdit: boolean;
  readonly edit: (edit: AgentChangesEdit) => void;
} {
  return {
    environmentId: useAtomValue(changesEnvironmentIdAtom),
    list: useAtomValue(listAtom),
    mayEdit: useAtomValue(mayEditAtom),
    edit,
  };
}
