import { describe, expect, it } from "vite-plus/test";

import { joinWithNext, joinWithPrevious, type NoteRow, pasteLines, splitRow } from "./sidebarNotes";

const row = (id: string, text: string, todo = false, done = false): NoteRow => ({
  id,
  text,
  todo,
  done,
});
const shape = (rows: ReadonlyArray<NoteRow>) =>
  rows.map(({ text, todo, done }) => ({ text, todo, done }));

describe("sidebar notes editing", () => {
  it("splits at the caret into a new row of the same kind", () => {
    const edit = splitRow([row("a", "buy milk", true, true)], "a", 3, 4);
    expect(shape(edit!.rows)).toEqual([
      { text: "buy", todo: true, done: true },
      { text: "milk", todo: true, done: false },
    ]);
    expect(edit!.focus).toEqual({ id: edit!.rows[1]!.id, caret: 0 });
  });

  it("leaves the checklist when Enter hits an empty checklist row", () => {
    const edit = splitRow([row("a", "", true)], "a", 0, 0);
    expect(shape(edit!.rows)).toEqual([{ text: "", todo: false, done: false }]);
  });

  it("turns a checklist row into text before joining rows", () => {
    const rows = [row("a", "one"), row("b", "two", true, true)];
    const unchecked = joinWithPrevious(rows, "b")!;
    expect(shape(unchecked.rows)).toEqual([
      { text: "one", todo: false, done: false },
      { text: "two", todo: false, done: false },
    ]);
    const joined = joinWithPrevious(unchecked.rows, "b")!;
    expect(shape(joined.rows)).toEqual([{ text: "onetwo", todo: false, done: false }]);
    expect(joined.focus).toEqual({ id: "a", caret: 3 });
    expect(joinWithPrevious(joined.rows, "a")).toBeNull();
  });

  it("pulls the next row up on Delete", () => {
    const edit = joinWithNext([row("a", "one"), row("b", "two")], "a")!;
    expect(shape(edit.rows)).toEqual([{ text: "onetwo", todo: false, done: false }]);
    expect(edit.focus).toEqual({ id: "a", caret: 3 });
    expect(joinWithNext(edit.rows, "a")).toBeNull();
  });

  it("pastes each line as its own row and keeps the text after the selection", () => {
    const edit = pasteLines([row("a", "[x]", true)], "a", 1, 2, "one\r\ntwo\nthree")!;
    expect(shape(edit.rows)).toEqual([
      { text: "[one", todo: true, done: false },
      { text: "two", todo: true, done: false },
      { text: "three]", todo: true, done: false },
    ]);
    expect(edit.focus).toEqual({ id: edit.rows[2]!.id, caret: 5 });
    expect(pasteLines([row("a", "")], "a", 0, 0, "single line")).toBeNull();
  });
});
