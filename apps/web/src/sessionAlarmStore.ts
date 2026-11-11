import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

interface SessionAlarmStoreState {
  armed: string[];
  /** Thread titles by thread key, for the armed threads that rang and are not stopped yet. */
  ringing: Record<string, string>;
  toggleArmed: (threadKey: string) => void;
  startRinging: (threadKey: string, title: string) => void;
  stopAll: () => void;
}

export const useSessionAlarmStore = create<SessionAlarmStoreState>()(
  persist(
    (set) => ({
      armed: [],
      ringing: {},
      toggleArmed: (threadKey) =>
        set((state) => {
          if (!state.armed.includes(threadKey)) return { armed: [...state.armed, threadKey] };
          const { [threadKey]: _stopped, ...ringing } = state.ringing;
          return { armed: state.armed.filter((key) => key !== threadKey), ringing };
        }),
      startRinging: (threadKey, title) =>
        set((state) =>
          state.armed.includes(threadKey)
            ? { ringing: { ...state.ringing, [threadKey]: title } }
            : state,
        ),
      stopAll: () => set({ ringing: {} }),
    }),
    {
      name: "t3code:session-alarm:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      partialize: ({ armed }) => ({ armed }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as { armed?: unknown };
        return {
          ...current,
          armed: Array.isArray(stored.armed)
            ? stored.armed.filter((key): key is string => typeof key === "string")
            : current.armed,
        };
      },
    },
  ),
);
