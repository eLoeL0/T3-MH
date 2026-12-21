import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { randomUUID } from "./lib/utils";
import { resolveStorage } from "./lib/storage";
import {
  gridMemberTarget,
  type GridPreset,
  type GridPresetSource,
  isCustomGridPreset,
} from "./sessionGrid.logic";

const MAX_GRID_SIZE = 5;
export const DEFAULT_GRID_SIZE = 2;

interface StoredSessionGrid {
  presets: GridPreset[];
  activePresetId: string | null;
  lastCustomPresetId: string | null;
}

interface SessionGridStoreState extends StoredSessionGrid {
  open: boolean;
  createCustomPreset: () => string;
  addProjectPreset: (projectKey: string) => string;
  deletePreset: (id: string) => void;
  renamePreset: (id: string, name: string | null) => void;
  setPresetSize: (id: string, rows: number, cols: number) => void;
  setActivePreset: (id: string) => void;
  setOpen: (open: boolean) => void;
  toggleMember: (threadKey: string) => void;
  removeMember: (presetId: string, threadKey: string) => void;
}

function newPreset(source: GridPresetSource): GridPreset {
  return {
    id: randomUUID(),
    name: null,
    rows: DEFAULT_GRID_SIZE,
    cols: DEFAULT_GRID_SIZE,
    source,
  };
}

function updatePreset(
  presets: readonly GridPreset[],
  id: string,
  update: (preset: GridPreset) => GridPreset,
): GridPreset[] {
  return presets.map((preset) => (preset.id === id ? update(preset) : preset));
}

function storedSize(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_GRID_SIZE, Math.max(1, Math.round(value)))
    : DEFAULT_GRID_SIZE;
}

function storedSource(value: unknown): GridPresetSource | null {
  const source = (value ?? {}) as { kind?: unknown; projectKey?: unknown; members?: unknown };
  if (source.kind === "project" && typeof source.projectKey === "string") {
    return { kind: "project", projectKey: source.projectKey };
  }
  if (source.kind === "custom" && Array.isArray(source.members)) {
    return {
      kind: "custom",
      members: source.members.filter((key): key is string => typeof key === "string"),
    };
  }
  return null;
}

function storedPreset(value: unknown): GridPreset | null {
  const preset = (value ?? {}) as Record<string, unknown>;
  const source = storedSource(preset.source);
  if (typeof preset.id !== "string" || source === null) return null;
  return {
    id: preset.id,
    name: typeof preset.name === "string" && preset.name.trim() !== "" ? preset.name : null,
    rows: storedSize(preset.rows),
    cols: storedSize(preset.cols),
    source,
  };
}

/** Version 1 kept one grid; its members become one custom preset. */
export function migrateStoredSessionGrid(persisted: unknown, version: number): unknown {
  if (version >= 2) return persisted;
  const stored = (persisted ?? {}) as { members?: unknown; rows?: unknown; cols?: unknown };
  const members = Array.isArray(stored.members)
    ? stored.members.filter((key): key is string => typeof key === "string")
    : [];
  if (members.length === 0) return { presets: [], activePresetId: null, lastCustomPresetId: null };
  const id = randomUUID();
  return {
    presets: [
      { id, name: null, rows: stored.rows, cols: stored.cols, source: { kind: "custom", members } },
    ],
    activePresetId: id,
    lastCustomPresetId: id,
  };
}

export function mergeStoredSessionGrid(persisted: unknown): StoredSessionGrid {
  const stored = (persisted ?? {}) as Record<string, unknown>;
  const presets = (Array.isArray(stored.presets) ? stored.presets : []).flatMap((value) => {
    const preset = storedPreset(value);
    return preset === null ? [] : [preset];
  });
  const knownId = (id: unknown) =>
    typeof id === "string" && presets.some((preset) => preset.id === id) ? id : null;
  return {
    presets,
    activePresetId: knownId(stored.activePresetId),
    lastCustomPresetId: knownId(stored.lastCustomPresetId),
  };
}

export const useSessionGridStore = create<SessionGridStoreState>()(
  persist(
    (set, get) => ({
      presets: [],
      activePresetId: null,
      lastCustomPresetId: null,
      open: false,
      createCustomPreset: () => {
        const preset = newPreset({ kind: "custom", members: [] });
        // An empty preset has nothing to show, so the grid closes instead of keeping a stale view.
        set((state) => ({
          presets: [...state.presets, preset],
          activePresetId: preset.id,
          lastCustomPresetId: preset.id,
          open: false,
        }));
        return preset.id;
      },
      addProjectPreset: (projectKey) => {
        const preset = newPreset({ kind: "project", projectKey });
        set((state) => ({ presets: [...state.presets, preset], activePresetId: preset.id }));
        return preset.id;
      },
      deletePreset: (id) =>
        set((state) => {
          const wasActive = state.activePresetId === id;
          return {
            presets: state.presets.filter((preset) => preset.id !== id),
            activePresetId: wasActive ? null : state.activePresetId,
            lastCustomPresetId: state.lastCustomPresetId === id ? null : state.lastCustomPresetId,
            open: wasActive ? false : state.open,
          };
        }),
      renamePreset: (id, name) => {
        const trimmed = name?.trim() ?? "";
        set((state) => ({
          presets: updatePreset(state.presets, id, (preset) => ({
            ...preset,
            name: trimmed === "" ? null : trimmed,
          })),
        }));
      },
      setPresetSize: (id, rows, cols) =>
        set((state) => ({
          presets: updatePreset(state.presets, id, (preset) => ({ ...preset, rows, cols })),
        })),
      setActivePreset: (id) =>
        set((state) => {
          const preset = state.presets.find((candidate) => candidate.id === id);
          if (preset === undefined) return {};
          return {
            activePresetId: id,
            lastCustomPresetId: isCustomGridPreset(preset) ? id : state.lastCustomPresetId,
          };
        }),
      setOpen: (open) => set({ open }),
      toggleMember: (threadKey) => {
        const state = get();
        const target = gridMemberTarget(state);
        if (target === null) {
          const preset = newPreset({ kind: "custom", members: [threadKey] });
          set({
            presets: [...state.presets, preset],
            activePresetId: state.activePresetId ?? preset.id,
            lastCustomPresetId: preset.id,
          });
          return;
        }
        const { members } = target.source;
        set({
          presets: updatePreset(state.presets, target.id, (preset) => ({
            ...preset,
            source: {
              kind: "custom",
              members: members.includes(threadKey)
                ? members.filter((key) => key !== threadKey)
                : [...members, threadKey],
            },
          })),
          lastCustomPresetId: target.id,
        });
      },
      removeMember: (presetId, threadKey) =>
        set((state) => ({
          presets: updatePreset(state.presets, presetId, (preset) =>
            isCustomGridPreset(preset)
              ? {
                  ...preset,
                  source: {
                    kind: "custom",
                    members: preset.source.members.filter((key) => key !== threadKey),
                  },
                }
              : preset,
          ),
        })),
    }),
    {
      name: "t3code:session-grid:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 2,
      partialize: ({ presets, activePresetId, lastCustomPresetId }) => ({
        presets,
        activePresetId,
        lastCustomPresetId,
      }),
      migrate: migrateStoredSessionGrid,
      merge: (persisted, current) => ({ ...current, ...mergeStoredSessionGrid(persisted) }),
    },
  ),
);

export function selectActiveGridPreset(state: StoredSessionGrid): GridPreset | null {
  return state.presets.find((preset) => preset.id === state.activePresetId) ?? null;
}

export function useProjectPresetId(projectKey: string): string | null {
  return useSessionGridStore(
    (state) =>
      state.presets.find(
        (preset) => preset.source.kind === "project" && preset.source.projectKey === projectKey,
      )?.id ?? null,
  );
}

/** Whether Add to grid's preset holds the thread, so the row button can say Remove. */
export function useIsGridMemberTarget(threadKey: string): boolean {
  return useSessionGridStore(
    (state) => gridMemberTarget(state)?.source.members.includes(threadKey) ?? false,
  );
}
