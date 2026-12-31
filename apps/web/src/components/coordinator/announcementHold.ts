import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  askIdOf,
  askOf,
  isWaitingRow,
  needsUser,
  type OpenNotes,
  type WaitingRow,
} from "./mapMood";

/** So long the coordinator has to say that it takes a new question. */
export const NEWS_MS = 3_000;

interface Announcement {
  readonly key: string;
  /** The session as it is now. Null when it is gone. */
  readonly rowNow: () => WaitingRow | null;
  /** The user set an alarm for this session, so it rings also when nothing is needed. */
  readonly isArmed: boolean;
  readonly say: () => void;
}

/**
 * Holds the sound and the message of a session on the map while the coordinator reads its
 * question, and drops them when the user is not needed.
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
      let timer: ReturnType<typeof setTimeout> | undefined;
      const look = (isLate: boolean) => {
        const row = rowNow();
        // It goes on, or asks something else, which has a call of its own.
        if (row === null || askIdOf(row) !== askId) return stop(key);
        const open = registry.get(openAtom);
        const ask = askOf(open, row);
        const isNew =
          ask === null &&
          askId !== null &&
          open?.notes.reads === true &&
          open.environmentId === row.thread.environmentId;
        if (ask?.state === "reading" || (isNew && !isLate)) {
          if (isNew) timer ??= setTimeout(() => look(true), NEWS_MS);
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
        stop(key);
        if (isArmed || !isWaitingRow(row) || needsUser(open, row)) say();
      };
      look(false);
    },
    clear(): void {
      for (const key of held.keys()) stop(key);
    },
  };
}
