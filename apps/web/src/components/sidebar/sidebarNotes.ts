import * as Schema from "effect/Schema";

import { randomUUID } from "../../lib/utils";

export const NoteRow = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  todo: Schema.Boolean,
  done: Schema.Boolean,
});
export type NoteRow = typeof NoteRow.Type;
export const NoteRows = Schema.Array(NoteRow);

export const NOTES_STORAGE_KEY = "t3code.sidebarNotes";

export interface NoteEdit {
  readonly rows: ReadonlyArray<NoteRow>;
  readonly focus: { readonly id: string; readonly caret: number };
}

export const blankRow = (todo = false): NoteRow => ({
  id: randomUUID(),
  text: "",
  todo,
  done: false,
});

const replaceAt = (rows: ReadonlyArray<NoteRow>, index: number, ...items: NoteRow[]) => [
  ...rows.slice(0, index),
  ...items,
  ...rows.slice(index + 1),
];

export function updateRow(
  rows: ReadonlyArray<NoteRow>,
  id: string,
  patch: Partial<Omit<NoteRow, "id">>,
): ReadonlyArray<NoteRow> {
  return rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
}

/** Enter: an empty checklist row leaves the checklist; otherwise the text after the caret moves to a new row of the same kind. */
export function splitRow(
  rows: ReadonlyArray<NoteRow>,
  id: string,
  selectionStart: number,
  selectionEnd: number,
): NoteEdit | null {
  const index = rows.findIndex((row) => row.id === id);
  const row = rows[index];
  if (!row) return null;
  if (row.todo && row.text === "") {
    return { rows: updateRow(rows, id, { todo: false, done: false }), focus: { id, caret: 0 } };
  }
  const next = { ...blankRow(row.todo), text: row.text.slice(selectionEnd) };
  return {
    rows: replaceAt(rows, index, { ...row, text: row.text.slice(0, selectionStart) }, next),
    focus: { id: next.id, caret: 0 },
  };
}

/** Backspace at the start: a checklist row first turns back into text, then rows join. */
export function joinWithPrevious(rows: ReadonlyArray<NoteRow>, id: string): NoteEdit | null {
  const index = rows.findIndex((row) => row.id === id);
  const row = rows[index];
  if (!row) return null;
  if (row.todo) {
    return { rows: updateRow(rows, id, { todo: false, done: false }), focus: { id, caret: 0 } };
  }
  const previous = rows[index - 1];
  if (!previous) return null;
  return {
    rows: replaceAt(rows.toSpliced(index, 1), index - 1, {
      ...previous,
      text: previous.text + row.text,
    }),
    focus: { id: previous.id, caret: previous.text.length },
  };
}

/** Delete at the end pulls the next row's text up. */
export function joinWithNext(rows: ReadonlyArray<NoteRow>, id: string): NoteEdit | null {
  const index = rows.findIndex((row) => row.id === id);
  const row = rows[index];
  const next = rows[index + 1];
  if (!row || !next) return null;
  return {
    rows: replaceAt(rows.toSpliced(index + 1, 1), index, { ...row, text: row.text + next.text }),
    focus: { id, caret: row.text.length },
  };
}

/** Pasting several lines makes one row per line, each of the pasted-into row's kind. */
export function pasteLines(
  rows: ReadonlyArray<NoteRow>,
  id: string,
  selectionStart: number,
  selectionEnd: number,
  pasted: string,
): NoteEdit | null {
  const index = rows.findIndex((row) => row.id === id);
  const row = rows[index];
  const lines = pasted.replace(/\r\n?/g, "\n").split("\n");
  if (!row || lines.length < 2) return null;
  const before = row.text.slice(0, selectionStart);
  const after = row.text.slice(selectionEnd);
  const last = lines.at(-1) ?? "";
  const added = lines.slice(1).map((line, lineIndex) => ({
    ...blankRow(row.todo),
    text: lineIndex === lines.length - 2 ? line + after : line,
  }));
  const lastAdded = added.at(-1);
  if (!lastAdded) return null;
  return {
    rows: replaceAt(rows, index, { ...row, text: before + lines[0] }, ...added),
    focus: { id: lastAdded.id, caret: last.length },
  };
}
