import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

const MAX_GRID_SIZE = 5;

interface SessionGridStoreState {
  members: string[];
  rows: number;
  cols: number;
  open: boolean;
  toggleMember: (threadKey: string) => void;
  setSize: (rows: number, cols: number) => void;
  setOpen: (open: boolean) => void;
}

function storedSize(value: unknown, fallback: number): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_GRID_SIZE
    ? value
    : fallback;
}

export const useSessionGridStore = create<SessionGridStoreState>()(
  persist(
    (set) => ({
      members: [],
      rows: 2,
      cols: 2,
      open: false,
      toggleMember: (threadKey) =>
        set((state) => ({
          members: state.members.includes(threadKey)
            ? state.members.filter((key) => key !== threadKey)
            : [...state.members, threadKey],
        })),
      setSize: (rows, cols) => set({ rows, cols }),
      setOpen: (open) => set({ open }),
    }),
    {
      name: "t3code:session-grid:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      partialize: ({ members, rows, cols }) => ({ members, rows, cols }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as { members?: unknown; rows?: unknown; cols?: unknown };
        return {
          ...current,
          members: Array.isArray(stored.members)
            ? stored.members.filter((key): key is string => typeof key === "string")
            : current.members,
          rows: storedSize(stored.rows, current.rows),
          cols: storedSize(stored.cols, current.cols),
        };
      },
    },
  ),
);
