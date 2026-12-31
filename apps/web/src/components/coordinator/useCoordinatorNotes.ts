// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import {
  atomCommandFailureMessage,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type CoordinatorAsk,
  type CoordinatorCheck,
  type CoordinatorNotes,
  type CoordinatorNotesChange,
  CoordinatorNotesError,
} from "@t3tools/contracts/coordinatorNotes";
import { applyCoordinatorNotesChange } from "@t3tools/shared/coordinatorNotes";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { toastManager } from "../ui/toast";
import { createCoordinatorOverlay, type LiveValue } from "./coordinatorOverlay";
import { askIdOf, askOf, checkOf, mendedCheckOf, type OpenNotes } from "./mapMood";
import { isOnCoordinatorMap, mapEnvironmentIdAtom } from "./useCoordinatorMap";

/** The server that keeps the map, if it is new enough to read the questions too. */
const notesEnvironmentIdAtom = Atom.make((get): EnvironmentId | null => {
  const environmentId = get(mapEnvironmentIdAtom);
  if (environmentId === null) return null;
  const config = get(environmentServerConfigsAtom).get(environmentId);
  return config?.environment.capabilities.coordinatorNotes === true ? environmentId : null;
}).pipe(Atom.withLabel("web-coordinator-notes-environment"));

const liveNotesAtom = Atom.make((get): LiveValue<CoordinatorNotes> | null => {
  const environmentId = get(notesEnvironmentIdAtom);
  if (environmentId === null) return null;
  const result = get(serverEnvironment.coordinatorNotesLive({ environmentId, input: {} }));
  const notes = Option.getOrNull(AsyncResult.value(result));
  return notes === null ? null : { environmentId, value: notes };
}).pipe(Atom.withLabel("web-coordinator-notes-live"));

const mayEditAtom = Atom.make((get) => {
  const environmentId = get(notesEnvironmentIdAtom);
  return (
    environmentId !== null &&
    get(serverEnvironment.changeCoordinatorNotes.permissionAtom(environmentId))
  );
}).pipe(Atom.withLabel("web-coordinator-notes-may-edit"));

const { valueAtom, change: changeCoordinatorNotes } = createCoordinatorOverlay({
  registry: appAtomRegistry,
  liveAtom: liveNotesAtom,
  apply: (notes: CoordinatorNotes, next: CoordinatorNotesChange, made) =>
    applyCoordinatorNotesChange(notes, next, made),
  send: (environmentId, input) =>
    runAtomCommand(appAtomRegistry, serverEnvironment.changeCoordinatorNotes, {
      environmentId,
      input,
    }),
  onFailure: (result) => {
    toastManager.add({
      type: "error",
      title: "The coordinator could not save this",
      description:
        result === null ? "The server is not connected." : atomCommandFailureMessage(result),
    });
  },
});

const isNotesError = Schema.is(CoordinatorNotesError);

/** Null without a connected server that keeps notes. Everything then works as it did before. */
export const openNotesAtom = Atom.make((get): OpenNotes | null => {
  const environmentId = get(notesEnvironmentIdAtom);
  const notes = get(valueAtom);
  return environmentId === null || notes === null ? null : { environmentId, notes };
}).pipe(Atom.withLabel("web-coordinator-notes"));

export function useCoordinatorNotes(): {
  /** Null without a connected server that keeps notes. */
  readonly open: OpenNotes | null;
  /** False on a device that may only look. */
  readonly mayEdit: boolean;
  /** Shows at once and saves. False when it could not be saved: it goes back with a message. */
  readonly change: (change: CoordinatorNotesChange) => Promise<boolean>;
} {
  return {
    open: useAtomValue(openNotesAtom),
    mayEdit: useAtomValue(mayEditAtom),
    change: changeCoordinatorNotes,
  };
}

/** What the coordinator has for the question that the row holds now. */
export function useOpenAsk(row: InboxRow): CoordinatorAsk | null {
  return askOf(useAtomValue(openNotesAtom), row);
}

/** The check of the work that the session stands at, or whose faults it mends right now. */
export function useOpenCheck(row: InboxRow): CoordinatorCheck | null {
  const open = useAtomValue(openNotesAtom);
  return checkOf(open, row) ?? mendedCheckOf(open, row);
}

/**
 * Tells the coordinator that the user answers this question themselves, before the answer goes
 * out, so that only one of the two arrives. False only when the coordinator gave its answer
 * already: after any other failure the user's answer counts. Null when there is nothing to tell.
 */
export function claimAsk(row: InboxRow): Promise<boolean> | null {
  const open = appAtomRegistry.get(openNotesAtom);
  const askId = askIdOf(row);
  const { environmentId, id: threadId } = row.thread;
  if (open?.notes.reads !== true || askId === null || open.environmentId !== environmentId) {
    return null;
  }
  const ask = askOf(open, row);
  // The question can be here before the coordinator says that it reads it.
  const isNew =
    ask === null && isOnCoordinatorMap(scopedThreadKey(scopeThreadRef(environmentId, threadId)));
  if (ask?.state !== "reading" && !isNew) return null;
  let isMine = true;
  return changeCoordinatorNotes({ type: "mine", threadId, askId }, (result) => {
    const error = result === null ? null : squashAtomCommandFailure(result);
    isMine = !(isNotesError(error) && error.isAnswered === true);
  }).then(() => isMine);
}

/** Whether the user's answer may go out now. The user reads why when it may not. */
export async function isStillMine(claimed: ReturnType<typeof claimAsk>): Promise<boolean> {
  if (claimed === null || (await claimed)) return true;
  toastManager.add({
    type: "info",
    title: "The coordinator answered this a moment ago",
    description: "You find it under Decided, and you can take it back there.",
  });
  return false;
}

export { changeCoordinatorNotes };
