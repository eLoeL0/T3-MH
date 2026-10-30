/**
 * The Inbox's "cleared today" count and inbox-zero streak, kept in `localStorage`, and the
 * session-only combo. Broken or missing storage starts from zero and never throws.
 */

const STORAGE_KEY = "t3code:inbox-progress";
export const COMBO_WINDOW_MS = 30_000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface InboxProgress {
  /** The user's local calendar day, `yyyy-mm-dd`, that `cleared` counts. */
  readonly day: string;
  readonly cleared: number;
  readonly lastZeroDay: string | null;
  readonly zeroStreak: number;
}

/** Clears that came less than `COMBO_WINDOW_MS` apart. */
export interface InboxCombo {
  readonly count: number;
  readonly lastAt: number;
}

type ProgressStorage = Pick<Storage, "getItem" | "setItem">;

const pad = (value: number) => String(value).padStart(2, "0");

function localDay(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function dayBefore(day: string): string {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return localDay(new Date(year, month - 1, date - 1));
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;
const isDay = (value: unknown): value is string =>
  typeof value === "string" && DAY_PATTERN.test(value);

function decode(raw: string | null): InboxProgress | null {
  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null) return null;
  const { day, cleared, lastZeroDay, zeroStreak } = value as Record<string, unknown>;
  if (!isDay(day) || !isCount(cleared) || !isCount(zeroStreak)) return null;
  if (lastZeroDay !== null && !isDay(lastZeroDay)) return null;
  return { day, cleared, lastZeroDay, zeroStreak };
}

/** The same progress on `now`'s day: a new day starts `cleared` from zero. */
function onDay(progress: InboxProgress, now: Date): InboxProgress {
  const day = localDay(now);
  return progress.day === day ? progress : { ...progress, day, cleared: 0 };
}

export function loadInboxProgress(
  now: Date = new Date(),
  storage: () => ProgressStorage = () => localStorage,
): InboxProgress {
  const empty: InboxProgress = { day: localDay(now), cleared: 0, lastZeroDay: null, zeroStreak: 0 };
  try {
    const stored = decode(storage().getItem(STORAGE_KEY));
    return stored === null ? empty : onDay(stored, now);
  } catch {
    // Blocked storage or a broken entry: the count starts again from zero.
    return empty;
  }
}

export function saveInboxProgress(
  progress: InboxProgress,
  storage: () => ProgressStorage = () => localStorage,
): void {
  try {
    storage().setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Blocked or full storage: the count lives on in memory for this page only.
  }
}

/** Reads the stored progress, applies `change`, and stores the result. */
export function updateInboxProgress(
  change: (progress: InboxProgress, now: Date) => InboxProgress,
  now: Date = new Date(),
  storage: () => ProgressStorage = () => localStorage,
): InboxProgress {
  const next = change(loadInboxProgress(now, storage), now);
  saveInboxProgress(next, storage);
  return next;
}

export function recordClear(progress: InboxProgress, now: Date): InboxProgress {
  const today = onDay(progress, now);
  return { ...today, cleared: today.cleared + 1 };
}

export function undoClear(progress: InboxProgress, now: Date): InboxProgress {
  const today = onDay(progress, now);
  return { ...today, cleared: Math.max(today.cleared - 1, 0) };
}

/** The first inbox zero of a day adds one to a streak that reached yesterday, else starts at 1. */
export function recordInboxZero(progress: InboxProgress, now: Date): InboxProgress {
  const today = onDay(progress, now);
  if (today.lastZeroDay === today.day) return today;
  const zeroStreak = today.lastZeroDay === dayBefore(today.day) ? today.zeroStreak + 1 : 1;
  return { ...today, lastZeroDay: today.day, zeroStreak };
}

export function nextCombo(combo: InboxCombo | null, nowMs: number = Date.now()): InboxCombo {
  return combo !== null && nowMs - combo.lastAt < COMBO_WINDOW_MS
    ? { count: combo.count + 1, lastAt: nowMs }
    : { count: 1, lastAt: nowMs };
}

export function undoCombo(combo: InboxCombo | null): InboxCombo | null {
  return combo === null || combo.count <= 1 ? null : { ...combo, count: combo.count - 1 };
}
