import type { CoordinatorDecision } from "@t3tools/contracts/coordinatorNotes";

const SHOWN_MS = 7 * 24 * 60 * 60_000;

/** What the coordinator decided in the last 7 days, also what the user took back since. */
export const decidedLately = (decisions: ReadonlyArray<CoordinatorDecision>, nowMs: number) =>
  decisions.filter(({ by, at }) => by === "coordinator" && Date.parse(at) >= nowMs - SHOWN_MS);

/** `seenAt` is the time of the newest decision that the user has seen. Empty before the first. */
export const countUnseen = (decisions: ReadonlyArray<CoordinatorDecision>, seenAt: string) =>
  decisions.filter(({ by, at }) => by === "coordinator" && !(Date.parse(at) <= Date.parse(seenAt)))
    .length;

/**
 * What a button sends to the session. The coordinator wrote its words, so they stand in quotes:
 * the push lock never takes a quote for an order of the user.
 */
export const insteadText = (label: string) =>
  `Do this instead: “${label
    .replace(/["“”`]/g, "'")
    .replace(/\s+/g, " ")
    .trim()}”`;
