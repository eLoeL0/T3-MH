import * as Schema from "effect/Schema";

import { getLocalStorageItem } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";

export const NoteTab = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  html: Schema.String,
});
export type NoteTab = typeof NoteTab.Type;

export const NotesState = Schema.Struct({
  tabs: Schema.Array(NoteTab),
  activeTabId: Schema.String,
});
export type NotesState = typeof NotesState.Type;

export const NOTES_STORAGE_KEY = "t3code.sidebarNotes.v2";

// The first release kept one page as a list of lines.
const LEGACY_NOTES_STORAGE_KEY = "t3code.sidebarNotes";
const LegacyNoteRows = Schema.Array(
  Schema.Struct({ text: Schema.String, todo: Schema.Boolean, done: Schema.Boolean }),
);
type LegacyNoteRows = typeof LegacyNoteRows.Type;

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function legacyRowsToHtml(rows: LegacyNoteRows): string {
  let html = "";
  let inTaskList = false;
  for (const row of rows) {
    if (row.todo !== inTaskList) {
      html += row.todo ? '<ul data-type="taskList">' : "</ul>";
      inTaskList = row.todo;
    }
    const paragraph = `<p>${escapeHtml(row.text)}</p>`;
    html += row.todo
      ? `<li data-type="taskItem" data-checked="${row.done}">${paragraph}</li>`
      : paragraph;
  }
  return inTaskList ? `${html}</ul>` : html;
}

export function createNotesState(firstTitle: string): NotesState {
  const legacy = getLocalStorageItem(LEGACY_NOTES_STORAGE_KEY, LegacyNoteRows);
  const tab = { id: randomUUID(), title: firstTitle, html: legacy ? legacyRowsToHtml(legacy) : "" };
  return { tabs: [tab], activeTabId: tab.id };
}

export function addTab(state: NotesState, title: string): NotesState {
  const tab = { id: randomUUID(), title, html: "" };
  return { tabs: [...state.tabs, tab], activeTabId: tab.id };
}

export function updateTab(
  state: NotesState,
  id: string,
  patch: Partial<Omit<NoteTab, "id">>,
): NotesState {
  return { ...state, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)) };
}

/** Removing the open tab opens its right neighbour, or its left one at the end. The last tab stays. */
export function removeTab(state: NotesState, id: string): NotesState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index === -1 || state.tabs.length === 1) return state;
  const tabs = state.tabs.toSpliced(index, 1);
  const activeTabId =
    state.activeTabId === id
      ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? state.activeTabId)
      : state.activeTabId;
  return { tabs, activeTabId };
}

export function restoreTab(state: NotesState, tab: NoteTab, index: number): NotesState {
  if (state.tabs.some((candidate) => candidate.id === tab.id)) return state;
  return { tabs: state.tabs.toSpliced(index, 0, tab), activeTabId: tab.id };
}

export const NOTES_SIZE_STORAGE_KEY = "t3code.sidebarNotes.size";
export const NotesSize = Schema.NullOr(
  Schema.Struct({ width: Schema.Number, height: Schema.Number }),
);
export type NotesSize = NonNullable<typeof NotesSize.Type>;
export type NotesResizeEdge = { readonly x: -1 | 0 | 1; readonly y: -1 | 0 | 1 };

const MIN_NOTES_SIZE: NotesSize = { width: 360, height: 240 };
const VIEWPORT_MARGIN = 48;

/** The window stays centred, so an edge dragged by d moves both sides and the size changes by 2d. */
export function resizeNotes(
  start: NotesSize,
  edge: NotesResizeEdge,
  delta: { readonly x: number; readonly y: number },
  viewport: NotesSize,
): NotesSize {
  const clamp = (value: number, min: number, max: number) =>
    Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
  return {
    width: clamp(
      start.width + 2 * edge.x * delta.x,
      MIN_NOTES_SIZE.width,
      viewport.width - VIEWPORT_MARGIN,
    ),
    height: clamp(
      start.height + 2 * edge.y * delta.y,
      MIN_NOTES_SIZE.height,
      viewport.height - VIEWPORT_MARGIN,
    ),
  };
}
