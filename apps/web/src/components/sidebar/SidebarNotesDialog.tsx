import { TaskItem, TaskList } from "@tiptap/extension-list";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { ListChecksIcon, PlusIcon, XIcon } from "lucide-react";
import type { CSSProperties, PointerEvent } from "react";
import { useState } from "react";
import { T, useGT } from "gt-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import {
  addTab,
  createNotesState,
  NOTES_SIZE_STORAGE_KEY,
  NOTES_STORAGE_KEY,
  type NoteTab,
  type NotesResizeEdge,
  NotesSize,
  NotesState,
  removeTab,
  resizeNotes,
  restoreTab,
  updateTab,
} from "./sidebarNotes";

const RESIZE_HANDLES: ReadonlyArray<{ edge: NotesResizeEdge; className: string }> = [
  { edge: { x: -1, y: 0 }, className: "inset-y-3 start-0 w-2 cursor-ew-resize" },
  { edge: { x: 1, y: 0 }, className: "inset-y-3 end-0 w-2 cursor-ew-resize" },
  { edge: { x: 0, y: -1 }, className: "inset-x-3 top-0 h-2 cursor-ns-resize" },
  { edge: { x: 0, y: 1 }, className: "inset-x-3 bottom-0 h-2 cursor-ns-resize" },
  { edge: { x: -1, y: -1 }, className: "start-0 top-0 size-3 cursor-nwse-resize" },
  { edge: { x: 1, y: 1 }, className: "end-0 bottom-0 size-3 cursor-nwse-resize" },
  { edge: { x: 1, y: -1 }, className: "end-0 top-0 size-3 cursor-nesw-resize" },
  { edge: { x: -1, y: 1 }, className: "start-0 bottom-0 size-3 cursor-nesw-resize" },
];

const NOTES_EXTENSIONS = [
  StarterKit.configure({ link: false }),
  TaskList,
  TaskItem.configure({ nested: true }),
];

export function SidebarNotesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const [initialState] = useState(() => createNotesState(gt`Notes`));
  const [notes, setNotes] = useLocalStorage(NOTES_STORAGE_KEY, initialState, NotesState);
  const [size, setSize] = useLocalStorage(NOTES_SIZE_STORAGE_KEY, null, NotesSize);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const activeTab = notes.tabs.find((tab) => tab.id === notes.activeTabId) ?? notes.tabs[0];
  const activeTabId = activeTab?.id;

  const editor = useEditor(
    {
      extensions: NOTES_EXTENSIONS,
      content: activeTab?.html ?? "",
      editorProps: {
        attributes: {
          class: "notes-editor min-h-full outline-none",
          "aria-label": gt`Notes`,
        },
      },
      onUpdate: ({ editor: instance }) => {
        if (!activeTabId) return;
        const html = instance.isEmpty ? "" : instance.getHTML();
        setNotes((current) => updateTab(current, activeTabId, { html }));
      },
    },
    [activeTabId],
  );
  const checklistActive = useEditorState({
    editor,
    selector: ({ editor: instance }) => instance?.isActive("taskList") ?? false,
  });

  const selectTab = (id: string) => setNotes((current) => ({ ...current, activeTabId: id }));

  const handleAddTab = () => {
    const number = notes.tabs.length + 1;
    const next = addTab(notes, gt`Note ${{ number }}`);
    setNotes(next);
    setRenamingId(next.activeTabId);
  };

  const handleRemoveTab = (tab: NoteTab) => {
    const index = notes.tabs.indexOf(tab);
    setNotes(removeTab(notes, tab.id));
    if (tab.html === "") return;
    toastManager.add({
      type: "info",
      title: gt`Deleted “${{ title: tab.title }}”`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => setNotes((current) => restoreTab(current, tab, index)),
      },
    });
  };

  const finishRename = (tab: NoteTab, title: string) => {
    setRenamingId(null);
    const trimmed = title.trim();
    if (trimmed && trimmed !== tab.title) {
      setNotes((current) => updateTab(current, tab.id, { title: trimmed }));
    }
    // The dialog refocuses itself when the name field unmounts, so hand focus back after that.
    requestAnimationFrame(() => editor?.commands.focus());
  };

  const startResize = (event: PointerEvent<HTMLDivElement>, edge: NotesResizeEdge) => {
    const popup = event.currentTarget.closest<HTMLElement>("[data-slot=dialog-popup]");
    if (!popup || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const rect = popup.getBoundingClientRect();
    const start = { width: rect.width, height: rect.height };
    const origin = { x: event.clientX, y: event.clientY };
    let next = start;
    const move = (moveEvent: globalThis.PointerEvent) => {
      next = resizeNotes(
        start,
        edge,
        { x: moveEvent.clientX - origin.x, y: moveEvent.clientY - origin.y },
        { width: window.innerWidth, height: window.innerHeight },
      );
      // Live drag writes the CSS variables directly; the saved size lands once on release.
      popup.style.setProperty("--notes-w", `${next.width}px`);
      popup.style.setProperty("--notes-h", `${next.height}px`);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (next !== start) setSize(next);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        className="h-[min(var(--notes-h,40rem),calc(100dvh-3rem))] sm:w-[min(var(--notes-w,56rem),calc(100vw-3rem))] sm:max-w-none"
        style={
          size
            ? ({
                "--notes-w": `${size.width}px`,
                "--notes-h": `${size.height}px`,
              } as CSSProperties)
            : undefined
        }
        initialFocus={() => editor?.view.dom ?? true}
      >
        {RESIZE_HANDLES.map(({ edge, className }) => (
          <div
            key={`${edge.x}:${edge.y}`}
            aria-hidden
            className={cn("absolute z-10 touch-none max-sm:hidden", className)}
            onPointerDown={(event) => startResize(event, edge)}
            onDoubleClick={() => setSize(null)}
          />
        ))}
        <DialogHeader>
          <div className="flex items-center gap-3 pe-10">
            <DialogTitle className="shrink-0">
              <T>Notes</T>
            </DialogTitle>
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist">
              {notes.tabs.map((tab) => (
                <NotesTabButton
                  key={tab.id}
                  tab={tab}
                  active={tab.id === activeTabId}
                  renaming={tab.id === renamingId}
                  canRemove={notes.tabs.length > 1}
                  onSelect={() => selectTab(tab.id)}
                  onStartRename={() => setRenamingId(tab.id)}
                  onFinishRename={(title) => finishRename(tab, title)}
                  onCancelRename={() => setRenamingId(null)}
                  onRemove={() => handleRemoveTab(tab)}
                />
              ))}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`New tab`}
                onClick={handleAddTab}
              >
                <PlusIcon />
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={checklistActive}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => editor?.chain().focus().toggleTaskList().run()}
            >
              <ListChecksIcon />
              <T>Checklist</T>
            </Button>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div
            className="min-h-[calc(min(var(--notes-h,40rem),100dvh-3rem)-9rem)] cursor-text text-sm leading-6"
            onMouseDown={(event) => {
              if (event.target !== event.currentTarget) return;
              event.preventDefault();
              editor?.commands.focus("end");
            }}
          >
            <EditorContent editor={editor} />
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function NotesTabButton({
  tab,
  active,
  renaming,
  canRemove,
  onSelect,
  onStartRename,
  onFinishRename,
  onCancelRename,
  onRemove,
}: {
  tab: NoteTab;
  active: boolean;
  renaming: boolean;
  canRemove: boolean;
  onSelect: () => void;
  onStartRename: () => void;
  onFinishRename: (title: string) => void;
  onCancelRename: () => void;
  onRemove: () => void;
}) {
  const gt = useGT();
  if (renaming) {
    return (
      <input
        autoFocus
        defaultValue={tab.title}
        aria-label={gt`Tab name`}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => onFinishRename(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onFinishRename(event.currentTarget.value);
          if (event.key === "Escape") {
            event.currentTarget.value = tab.title;
            event.preventDefault();
            event.stopPropagation();
            onCancelRename();
          }
        }}
        className="h-7 w-36 shrink-0 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
    );
  }
  return (
    <div
      className={cn(
        "group/tab flex h-7 shrink-0 items-center rounded-md text-sm transition-colors",
        active
          ? "bg-accent text-accent-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        className="h-full max-w-48 cursor-pointer truncate px-2.5"
        onClick={() => (active ? onStartRename() : onSelect())}
        onDoubleClick={onStartRename}
      >
        {tab.title}
      </button>
      {canRemove ? (
        <button
          type="button"
          aria-label={gt`Delete tab ${{ title: tab.title }}`}
          className={cn(
            "-ms-1.5 me-1 flex size-5 cursor-pointer items-center justify-center rounded-sm hover:bg-foreground/10",
            !active && "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100",
          )}
          onClick={onRemove}
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
