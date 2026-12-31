import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  askIdOf,
  askOf,
  checkOf,
  isAtEndOfWork,
  isBeingChecked,
  isWaitingRow,
  needsUser,
  type OpenNotes,
  stuckCheckOf,
  type WaitingRow,
} from "./mapMood";

/** So long the coordinator has to say that it takes a new question, or finished work to check. */
export const NEWS_MS = 3_000;

interface Announcement {
  readonly key: string;
  /** The session as it is now. Null when it is gone. */
  readonly rowNow: () => WaitingRow | null;
  /** The user set an alarm for this session, so it rings also when nothing is needed. */
  readonly isArmed: boolean;
  /** `isStuck`: the checker still finds faults after the last round, so the user decides. */
  readonly say: (isStuck: boolean) => void;
}

/** The run ended a moment ago, and the notebook does not say yet if a checker looks at it. */
function mayBeChecked(open: OpenNotes | null, row: WaitingRow): boolean {
  if (!isAtEndOfWork(row) || open === null || open.environmentId !== row.thread.environmentId)
    return false;
  const { on, from } = open.notes.checking;
  // Work with a real question is not finished, so no checker looks at it.
  return on && from !== null && checkOf(open, row) === null && !needsUser(open, row);
}

/** Without a question, the run tells one end of work from the next. Null while it works. */
const newsIdOf = (row: WaitingRow) =>
  askIdOf(row) ?? (row.reason === null ? null : (row.thread.latestRun?.runId ?? null));

/**
 * Holds the sound and the message of a session on the map while the coordinator reads its
 * question or a checker looks at its work, and drops them when the user is not needed.
 */
export function createAnnouncementHold(
  registry: AtomRegistry.AtomRegistry,
  openAtom: Atom.Atom<OpenNotes | null>,
) {
  const held = new Map<string, () => void>();
  const stop = (key: string) => {
    held.get(key)?.();
    held.delete(key);
  };
  return {
    announce({ key, rowNow, isArmed, say }: Announcement): void {
      stop(key);
      const first = rowNow();
      const askId = first && askIdOf(first);
      const newsId = first && newsIdOf(first);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let hasSaid = false;
      const look = (isLate: boolean) => {
        const row = rowNow();
        // It goes on, or asks something else, which has a call of its own.
        if (row === null || newsIdOf(row) !== newsId) return stop(key);
        const open = registry.get(openAtom);
        const ask = askOf(open, row);
        const check = checkOf(open, row)?.state;
        const isNew =
          (ask === null &&
            askId !== null &&
            open?.notes.reads === true &&
            open.environmentId === row.thread.environmentId) ||
          mayBeChecked(open, row);
        // The session gets the faults in a moment, and then its next run brings the news.
        const isChecked = isAtEndOfWork(row) && (isBeingChecked(open, row) || check === "faults");
        if (ask?.state === "reading" || isChecked || (isNew && !isLate)) {
          if (isNew && !isChecked) timer ??= setTimeout(() => look(true), NEWS_MS);
          else {
            clearTimeout(timer);
            timer = undefined;
          }
          if (!held.has(key)) {
            const unsubscribe = registry.subscribe(openAtom, () => look(false));
            held.set(key, () => {
              unsubscribe();
              clearTimeout(timer);
            });
          }
          return;
        }
        // The check can still be written down late, and end with faults for the user.
        if (!mayBeChecked(open, row)) stop(key);
        const isStuck = stuckCheckOf(open, row) !== null;
        if (hasSaid && !isStuck) return;
        if (isArmed || !isWaitingRow(row) || needsUser(open, row)) {
          hasSaid = true;
          say(isStuck);
        }
      };
      look(false);
    },
    clear(): void {
      for (const key of held.keys()) stop(key);
    },
  };
}
