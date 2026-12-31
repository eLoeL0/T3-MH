// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { ArrowUpIcon } from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { ComposerAttachButton, ComposerAttachInput } from "../chat/ComposerAttachmentStrip";
import { shouldHandleComposerAttachmentPaste } from "../chat/composerAttachmentFiles";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "../chat/workspaceFileDrop";
import { Button } from "../ui/button";
import { BoxPictures, useBoxPictures } from "./BoxPictures";
import { tellCoordinator, useCoordinator } from "./coordinatorChat";
import { useCoordinatorUi } from "./coordinatorUi";
import type { MapSession } from "./mapModel";

/** Where the user talks to the coordinator. The dock and its card share what stands in it. */
export function CoordinatorBox(props: {
  readonly sessions: ReadonlyArray<MapSession>;
  readonly field?: RefObject<HTMLTextAreaElement | null>;
  readonly onEscape: () => void;
}) {
  const { environmentId } = useCoordinator();
  const text = useCoordinatorUi((state) => state.chatText);
  const pictures = useBoxPictures(environmentId);
  const picker = useRef<HTMLInputElement>(null);
  const [isOver, setIsOver] = useState(false);
  const isEmpty = text.trim() === "" && pictures.images.length === 0;
  const canSend = !isEmpty && pictures.blockedReason === null;
  const send = () => {
    if (canSend) void tellCoordinator(props.sessions);
  };
  const drop = makeWorkspaceFileDropHandlers({
    setDragActive: setIsOver,
    addFiles: (files) => void pictures.addFiles(files),
    addFolders: (folders) => void pictures.addFiles(folders),
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      onDragEnter={drop.onDragEnter}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDrop={drop.onDrop}
      className={cn(
        "w-full rounded-2xl border border-foreground/14 bg-popover p-2 pl-3.5 transition-[border-color] focus-within:border-foreground/32",
        isOver && "border-primary/70 focus-within:border-primary/70",
      )}
    >
      {environmentId === null ? null : (
        <BoxPictures environmentId={environmentId} pictures={pictures} />
      )}
      <div className="flex items-end gap-1.5">
        <textarea
          ref={props.field}
          rows={1}
          value={text}
          onChange={(event) => useCoordinatorUi.setState({ chatText: event.target.value })}
          onPaste={(event) => {
            const { files } = splitTransferredFiles(event.clipboardData);
            const plainText = event.clipboardData.getData("text/plain");
            if (files.length === 0 || !shouldHandleComposerAttachmentPaste({ files, plainText }))
              return;
            event.preventDefault();
            void pictures.addFiles(files);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.stopPropagation();
              event.currentTarget.blur();
              props.onEscape();
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (!event.repeat) send();
            }
          }}
          placeholder="Tell the coordinator what you need"
          aria-label="Tell the coordinator what you need"
          className="field-sizing-content max-h-32 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-muted-foreground max-sm:text-base"
        />
        <ComposerAttachInput ref={picker} onPickFiles={(files) => void pictures.addFiles(files)} />
        <div className="flex h-8 items-center">
          <ComposerAttachButton onOpenPicker={() => picker.current?.click()} />
        </div>
        <Button
          type="submit"
          size="icon-pill"
          aria-label="Send"
          title={(isEmpty ? null : pictures.blockedReason) ?? undefined}
          disabled={!canSend}
        >
          <ArrowUpIcon />
        </Button>
      </div>
    </form>
  );
}
