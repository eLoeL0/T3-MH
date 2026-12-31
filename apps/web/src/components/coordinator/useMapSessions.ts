import { useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";

import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { projectGroupsSpanEnvironments } from "../../sidebarProjectGrouping";
import { useQuietThreadShells } from "../../state/entities";
import { environmentAtomList } from "../../state/environmentAtomList";
import { useEnvironmentIdentities } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { previewEnvironment } from "../../state/preview";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadFamilies } from "../../state/threads";
import { useUiStateStore } from "../../uiStateStore";
import { useHeldInboxKeys } from "../inbox/inboxSendHold";
import { useAllInboxView } from "../inbox/useInboxView";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import { buildMapSessions, openSessionKeys, type MapSession } from "./mapModel";
import { useCoordinatorMap } from "./useCoordinatorMap";
import { openNotesAtom } from "./useCoordinatorNotes";

/** The summaries leave out finished sub-agents, so the map reads them for its own sessions. */
const familiesAtom = Atom.family((keys: string) =>
  Atom.make((get) => {
    for (const key of keys === "" ? [] : keys.split("\n")) {
      const ref = parseScopedThreadKey(key);
      if (ref) get(threadFamilies.mountAtom(ref.environmentId, ref.threadId, "coordinator"));
    }
    return null;
  }).pipe(Atom.withLabel("web-coordinator-map-families")),
);

const localServersAtom = environmentAtomList(
  "web-coordinator-map-local-servers",
  (environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const state = get(previewEnvironment.discoveredServers({ environmentId, input: {} }));
      const servers = Option.getOrNull(AsyncResult.value(state))?.servers ?? [];
      return [environmentId, servers] as const;
    }),
);

/** The server that should keep the map is connected, but it is from before the map. */
const isServerTooOldAtom = Atom.make((get) => {
  const configs = get(environmentServerConfigsAtom);
  const primary = get(primaryEnvironmentIdAtom);
  const connected = [...configs].filter(
    ([environmentId]) =>
      (primary === null || environmentId === primary) &&
      get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected",
  );
  return (
    connected.length > 0 &&
    connected.every(([, config]) => config.environment.capabilities.coordinatorMap !== true)
  );
}).pipe(Atom.withLabel("web-coordinator-map-server-too-old"));

function sameFields<Value extends object>(
  a: Value,
  b: Value,
  same: Partial<Record<keyof Value, (a: never, b: never) => boolean>> = {},
): boolean {
  const keys = Object.keys(b) as Array<keyof Value>;
  return (
    keys.length === Object.keys(a).length &&
    keys.every((key) => {
      const compare = same[key] as ((a: unknown, b: unknown) => boolean) | undefined;
      return Object.is(a[key], b[key]) || (compare?.(a[key], b[key]) ?? false);
    })
  );
}

const sameList = <Value extends object>(a: ReadonlyArray<Value>, b: ReadonlyArray<Value>) =>
  a.length === b.length && a.every((value, index) => sameFields(value, b[index]!));

const sameSession = (a: MapSession, b: MapSession) =>
  sameFields(a, b, {
    ref: sameFields,
    // The Inbox builds its rows again on each change of any thread.
    row: (rowA: InboxRow, rowB: InboxRow) => sameFields(rowA, rowB, { score: () => true }),
    subs: sameList,
    sites: sameList,
  });

/** Keeps every session that did not change, and the list itself if none did. */
export function shareSessions(
  before: ReadonlyArray<MapSession>,
  after: ReadonlyArray<MapSession>,
): ReadonlyArray<MapSession> {
  const known = new Map(before.map((session) => [session.key, session]));
  const shared = after.map((session) => {
    const was = known.get(session.key);
    return was && sameSession(was, session) ? was : session;
  });
  return shared.length === before.length &&
    shared.every((session, index) => session === before[index])
    ? before
    : shared;
}

/** Everything that the map draws, from the state that the app has already. */
export function useMapSessions() {
  const { supported, map, change } = useCoordinatorMap();
  const isServerTooOld = useAtomValue(isServerTooOldAtom);
  const shells = useQuietThreadShells();
  const view = useAllInboxView();
  const heldKeys = useHeldInboxKeys();
  const open = useAtomValue(openNotesAtom);
  const now = useSnoozeWakeClock(shells);
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const groups = useSidebarProjectGroups();
  const environments = useEnvironmentIdentities();
  const primary = useAtomValue(primaryEnvironmentIdAtom);

  const memberKeys = map.members.map((member) => member.key).sort();
  useAtomMount(familiesAtom(memberKeys.join("\n")));
  const memberEnvironments = new Set(
    memberKeys.flatMap((key) => parseScopedThreadKey(key)?.environmentId ?? []),
  );
  const localServers = useAtomValue(localServersAtom([...memberEnvironments].sort().join("\n")));

  const threads = new Map(
    shells.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const projects = new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map((ref) => [
        `${ref.environmentId}:${ref.projectId}`,
        { key: group.projectKey, title: group.displayName },
      ]),
    ),
  );
  const built = buildMapSessions({
    map,
    rows: new Map(
      [...view.needsYou, ...view.inProgress, ...view.later, ...view.done].map((row) => [
        row.key,
        row,
      ]),
    ),
    threads,
    projectOf: (thread) => projects.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
    localServers: new Map(localServers),
    heldKeys,
    open,
    now,
    lastVisitedAt: (key, thread) =>
      resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisits[key]),
  });
  const [kept, setKept] = useState<ReadonlyArray<MapSession>>(built);
  const sessions = shareSessions(kept, built);
  if (sessions !== kept) setKept(sessions);

  return {
    /** `connecting` also while the summaries of the sessions are on their way. */
    state: supported
      ? threads.size > 0 || map.members.length === 0
        ? "ready"
        : "connecting"
      : isServerTooOld
        ? "too-old"
        : "connecting",
    map,
    change,
    sessions,
    threads,
    /** The names of the other computers, if there are projects on more than one. */
    machines: new Map(
      projectGroupsSpanEnvironments(groups)
        ? environments
            .filter(({ environmentId }) => environmentId !== primary)
            .map(({ environmentId, label }) => [environmentId, label])
        : [],
    ) as ReadonlyMap<EnvironmentId, string>,
    openKeys: openSessionKeys(view, new Set(memberKeys)),
  } as const;
}
