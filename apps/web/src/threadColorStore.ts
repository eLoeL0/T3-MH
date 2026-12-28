import { ProjectIconColor } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

interface ThreadColorStoreState {
  colors: Readonly<Record<string, ProjectIconColor>>;
  setColor: (threadKey: string, color: ProjectIconColor | null) => void;
}

const isProjectIconColor = Schema.is(ProjectIconColor);

export function threadColorCss(color: ProjectIconColor): string {
  return `var(--color-${color}-500)`;
}

export const useThreadColorStore = create<ThreadColorStoreState>()(
  persist(
    (set) => ({
      colors: {},
      setColor: (threadKey, color) =>
        set((state) => {
          const colors = { ...state.colors };
          if (color === null) delete colors[threadKey];
          else colors[threadKey] = color;
          return { colors };
        }),
    }),
    {
      name: "t3code:thread-colors:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      partialize: ({ colors }) => ({ colors }),
      merge: (persisted, current) => {
        const stored = (persisted as { colors?: unknown } | null)?.colors;
        if (!stored || typeof stored !== "object") return current;
        return {
          ...current,
          colors: Object.fromEntries(
            Object.entries(stored).filter((entry): entry is [string, ProjectIconColor] =>
              isProjectIconColor(entry[1]),
            ),
          ),
        };
      },
    },
  ),
);
