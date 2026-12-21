import { CheckIcon, ListChecksIcon } from "lucide-react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { useRef, useState } from "react";
import { T, useGT } from "gt-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import {
  blankRow,
  joinWithNext,
  joinWithPrevious,
  type NoteEdit,
  type NoteRow,
  NoteRows,
  NOTES_STORAGE_KEY,
  pasteLines,
  splitRow,
  updateRow,
} from "./sidebarNotes";

const EMPTY_ROWS: ReadonlyArray<NoteRow> = [];

export function SidebarNotesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const [storedRows, setRows] = useLocalStorage(NOTES_STORAGE_KEY, EMPTY_ROWS, NoteRows);
  const [placeholderRow] = useState(blankRow);
  const rows = storedRows.length > 0 ? storedRows : [placeholderRow];
  const inputs = useRef(new Map<string, HTMLTextAreaElement>());
  const pendingFocus = useRef<NoteEdit["focus"] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  const focusRow = (focus: NoteEdit["focus"]) => {
    const input = inputs.current.get(focus.id);
    if (!input) {
      // The row mounts with this render; its ref callback takes the focus.
      pendingFocus.current = focus;
      return;
    }
    input.focus();
    input.setSelectionRange(focus.caret, focus.caret);
  };

  const apply = (edit: NoteEdit | null) => {
    if (!edit) return false;
    setRows(edit.rows);
    focusRow(edit.focus);
    return true;
  };

  const toggleTodo = (id: string) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return;
    setRows(updateRow(rows, id, { todo: !row.todo, done: false }));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, row: NoteRow) => {
    if (event.nativeEvent.isComposing) return;
    const { selectionStart, selectionEnd, value } = event.currentTarget;
    const collapsed = selectionStart === selectionEnd;
    const index = rows.indexOf(row);
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      apply(splitRow(rows, row.id, selectionStart, selectionEnd));
    } else if (event.key === "Backspace" && collapsed && selectionStart === 0) {
      if (apply(joinWithPrevious(rows, row.id))) event.preventDefault();
    } else if (event.key === "Delete" && collapsed && selectionEnd === value.length) {
      if (apply(joinWithNext(rows, row.id))) event.preventDefault();
    } else if (event.key === "ArrowUp" && collapsed && selectionStart === 0 && index > 0) {
      const previous = rows[index - 1];
      if (!previous) return;
      event.preventDefault();
      focusRow({ id: previous.id, caret: previous.text.length });
    } else if (event.key === "ArrowDown" && collapsed && selectionEnd === value.length) {
      const next = rows[index + 1];
      if (!next) return;
      event.preventDefault();
      focusRow({ id: next.id, caret: 0 });
    } else if (
      event.key.toLowerCase() === "l" &&
      event.shiftKey &&
      (event.metaKey || event.ctrlKey)
    ) {
      event.preventDefault();
      toggleTodo(row.id);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>, row: NoteRow) => {
    const { selectionStart, selectionEnd } = event.currentTarget;
    const pasted = event.clipboardData.getData("text/plain");
    if (apply(pasteLines(rows, row.id, selectionStart, selectionEnd, pasted))) {
      event.preventDefault();
    }
  };

  const registerInput = (id: string) => (input: HTMLTextAreaElement | null) => {
    if (!input) {
      inputs.current.delete(id);
      return;
    }
    inputs.current.set(id, input);
    const focus = pendingFocus.current;
    if (focus?.id === id) {
      pendingFocus.current = null;
      input.focus();
      input.setSelectionRange(focus.caret, focus.caret);
    }
  };

  const lastRowInput = () => {
    const last = rows.at(-1);
    const input = last ? inputs.current.get(last.id) : undefined;
    if (input) input.setSelectionRange(input.value.length, input.value.length);
    return input ?? true;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="h-[min(36rem,80vh)] sm:max-w-xl" initialFocus={lastRowInput}>
        <DialogHeader>
          <div className="flex items-center gap-2 pe-10">
            <DialogTitle className="flex-1">
              <T>Notes</T>
            </DialogTitle>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={rows.some((row) => row.id === activeId && row.todo)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => toggleTodo(activeId ?? rows.at(-1)?.id ?? "")}
            >
              <ListChecksIcon />
              <T>Checklist</T>
            </Button>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-0.5">
            {rows.map((row) => (
              <div key={row.id} className="flex items-start gap-2">
                {row.todo ? (
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={row.done}
                    aria-label={row.done ? gt`Mark as not done` : gt`Mark as done`}
                    onClick={() => setRows(updateRow(rows, row.id, { done: !row.done }))}
                    className={cn(
                      "mt-1 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-muted-foreground/60 transition-colors hover:border-foreground",
                      row.done && "border-primary bg-primary text-primary-foreground",
                    )}
                  >
                    {row.done ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
                  </button>
                ) : null}
                <textarea
                  ref={registerInput(row.id)}
                  rows={1}
                  value={row.text}
                  aria-label={gt`Note line`}
                  placeholder={rows.length === 1 ? gt`Write a note…` : undefined}
                  onFocus={() => setActiveId(row.id)}
                  onChange={(event) =>
                    setRows(updateRow(rows, row.id, { text: event.currentTarget.value }))
                  }
                  onKeyDown={(event) => handleKeyDown(event, row)}
                  onPaste={(event) => handlePaste(event, row)}
                  className={cn(
                    "field-sizing-content min-h-6 w-full resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-muted-foreground",
                    row.done && "text-muted-foreground line-through",
                  )}
                />
              </div>
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
