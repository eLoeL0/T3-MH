// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type {
  AgentChange,
  AgentChanges,
  AgentChangesEdit,
  AgentChangesProject,
  AgentChangeTarget,
} from "@t3tools/contracts/agentChanges";
import type { CoordinatorCheck } from "@t3tools/contracts/coordinatorNotes";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";

/** A session that stands still this long after an order did not do it. */
const ARRIVES_MS = 60_000;

/** Where a project of the list can be sent to. */
export type ChangePlace = Pick<AgentChangesProject, "dev" | "production">;

/** What one look at a project needs to know. */
export interface ChangesLook {
  readonly place: ChangePlace;
  /** All changes of the project. */
  readonly changes: ReadonlyArray<AgentChange>;
  /** The session of the change does nothing right now. */
  readonly isStill: (change: AgentChange) => boolean;
  /** The time of the server. */
  readonly now: number;
}

export type Cell =
  | { readonly kind: "push"; readonly target: AgentChangeTarget }
  | { readonly kind: "way" }
  | { readonly kind: "there"; readonly words: string }
  | { readonly kind: "text"; readonly words: string }
  | { readonly kind: "none" };

type Clock = Pick<ChangesLook, "isStill" | "now">;

const isLate = (change: AgentChange, { isStill, now }: Clock) =>
  change.ordered !== null && isStill(change) && now - Date.parse(change.ordered.at) > ARRIVES_MS;

const isOnItsWay = (change: AgentChange, clock: Clock) =>
  change.ordered !== null && !isLate(change, clock);

/** The changes whose next stop is production, without those that are on their way. */
const waitForProduction = (look: ChangesLook) =>
  look.changes.filter(
    (change) =>
      (change.stage === "dev" || (change.stage === "ready" && look.place.dev === null)) &&
      !isOnItsWay(change, look),
  );

export function cellsOf(
  change: AgentChange,
  look: ChangesLook,
): { readonly dev: Cell; readonly production: Cell } {
  const { place } = look;
  const { stage } = change;
  const way = isOnItsWay(change, look) ? change.ordered?.target : undefined;

  const dev = (): Cell => {
    if (place.dev === null) return { kind: "text", words: "No dev" };
    if (stage !== "ready") {
      return change.saidLive ? { kind: "none" } : { kind: "there", words: "On dev" };
    }
    return way === "dev" ? { kind: "way" } : { kind: "push", target: "dev" };
  };
  const production = (): Cell => {
    if (stage === "live") return { kind: "there", words: "Live" };
    if (place.production === null) return { kind: "text", words: "No production" };
    if (way === "production") return { kind: "way" };
    if (stage === "dev" && place.dev !== null && waitForProduction(look).length > 1) {
      return { kind: "text", words: "Goes with the others" };
    }
    // Else nobody could say yes to a session that wants to skip dev.
    const wanted = change.asked?.target ?? change.ordered?.target;
    return stage === "dev" || place.dev === null || wanted === "production"
      ? { kind: "push", target: "production" }
      : { kind: "none" };
  };
  return { dev: dev(), production: production() };
}

/** What the buttons beside the name of a project send. Null: there is nothing to send together. */
export function pushAllOf(look: ChangesLook): {
  readonly dev: ReadonlyArray<AgentChange> | null;
  readonly production: ReadonlyArray<AgentChange> | null;
} {
  const { place } = look;
  const many = (changes: ReadonlyArray<AgentChange>) => (changes.length > 1 ? changes : null);
  return {
    dev:
      place.dev === null
        ? null
        : many(
            look.changes.filter((change) => change.stage === "ready" && !isOnItsWay(change, look)),
          ),
    production: place.production === null ? null : many(waitForProduction(look)),
  };
}

/** The line under the title. */
export function noteOf(
  change: AgentChange,
  clock: Clock,
): { readonly kind: "stopped" | "asked"; readonly words: string } | null {
  if (isLate(change, clock)) return { kind: "stopped", words: "It stopped before it arrived." };
  return change.asked === null
    ? null
    : { kind: "asked", words: `The session wants to push this to ${change.asked.target}.` };
}

export type ChangeCheck =
  /** Null when only the result of newer work is known: an older check has passed this. */
  | { readonly kind: "checked"; readonly check: CoordinatorCheck | null }
  | { readonly kind: "checking" | "faults"; readonly check: CoordinatorCheck };

/** A state that is not here says nothing about the work: nobody looked at it. */
const CHECK_KINDS: Partial<Record<CoordinatorCheck["state"], ChangeCheck["kind"]>> = {
  waiting: "checking",
  checking: "checking",
  good: "checked",
  faults: "faults",
  stuck: "faults",
  accepted: "faults",
};

/**
 * What the checker of its session says about a change. Null when it did not look since, and for
 * work that ended before `from`.
 */
export function checkOn(
  change: Pick<AgentChange, "threadId" | "at">,
  checks: ReadonlyArray<CoordinatorCheck>,
  from: string | null,
): ChangeCheck | null {
  const check = checks.find(({ threadId }) => threadId === change.threadId);
  const at = Date.parse(change.at);
  if (check === undefined || from === null || at > Date.parse(check.at)) return null;
  if (at <= Date.parse(check.after)) {
    return at > Date.parse(from) ? { kind: "checked", check: null } : null;
  }
  const kind = CHECK_KINDS[check.state];
  return kind === undefined ? null : { kind, check };
}

export const countWaiting = (changes: ReadonlyArray<AgentChange>) =>
  changes.filter((change) => change.stage !== "live").length;

/** Null when the session of the row takes a message. */
export function whyOff(row: InboxRow | null, mayEdit: boolean): string | null {
  if (!mayEdit) return "This device can only look.";
  if (row === null) return "Its session is closed.";
  if (row.reason === "approval" || row.reason === "input") {
    return "Answer the request of its session first.";
  }
  return row.activity === "queued" || row.reason === "start-failed"
    ? "Its session has not started yet."
    : null;
}

/** Where each change stood when the user first saw it, by id. */
export type RowOrder = ReadonlyMap<string, readonly [stage: number, place: number]>;

const STAGES: Record<AgentChange["stage"], number> = { ready: 0, dev: 1, live: 2 };

/** Keeps the place of every known change, so no row runs away from under the pointer. */
export function rememberOrder(
  before: RowOrder | null,
  changes: ReadonlyArray<AgentChange>,
): RowOrder {
  const added = changes.filter((change) => before?.has(change.id) !== true);
  if (before !== null && added.length === 0) return before;
  // The list has the newest first, so what comes later stands before what is there.
  const first = -(before?.size ?? 0) - added.length;
  return new Map([
    ...(before ?? []),
    ...added.map(
      (change, index) => [change.id, [STAGES[change.stage], first + index] as const] as const,
    ),
  ]);
}

export const sortedBy = (order: RowOrder, changes: ReadonlyArray<AgentChange>) =>
  changes.toSorted((a, b) => {
    const [stageA, placeA] = order.get(a.id) ?? [0, 0];
    const [stageB, placeB] = order.get(b.id) ?? [0, 0];
    return stageA - stageB || placeA - placeB;
  });

export interface ChangeGroup {
  readonly projectId: ProjectId;
  readonly changes: ReadonlyArray<AgentChange>;
}

export function groupChanges(
  changes: ReadonlyArray<AgentChange>,
  projectOrder: ReadonlyArray<ProjectId>,
): ReadonlyArray<ChangeGroup> {
  const projectIds = new Set([...projectOrder, ...changes.map((change) => change.projectId)]);
  return [...projectIds].flatMap((projectId) => {
    const own = changes.filter((change) => change.projectId === projectId);
    return own.length === 0 ? [] : [{ projectId, changes: own }];
  });
}

export function applyChangesEdit(
  list: AgentChanges,
  edit: AgentChangesEdit,
  at: string,
): AgentChanges {
  switch (edit.type) {
    case "remove":
      return { ...list, changes: list.changes.filter((change) => change.id !== edit.id) };
    case "lock": {
      const project = list.projects[edit.projectId];
      if (project === undefined) return list;
      return {
        ...list,
        projects: { ...list.projects, [edit.projectId]: { ...project, locked: edit.locked } },
      };
    }
    case "order": {
      const { target } = edit;
      const ordered = target === null ? null : { target, at };
      return {
        ...list,
        changes: list.changes.map((change) =>
          edit.ids.includes(change.id) ? { ...change, asked: null, ordered } : change,
        ),
      };
    }
  }
}
