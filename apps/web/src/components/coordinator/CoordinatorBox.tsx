// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { ArrowUpIcon } from "lucide-react";
import type { RefObject } from "react";

import { Button } from "../ui/button";
import { tellCoordinator } from "./coordinatorChat";
import { useCoordinatorUi } from "./coordinatorUi";
import type { MapSession } from "./mapModel";

/** Where the user talks to the coordinator. The dock and its card share what stands in it. */
export function CoordinatorBox(props: {
  readonly sessions: ReadonlyArray<MapSession>;
  readonly field?: RefObject<HTMLTextAreaElement | null>;
  readonly onEscape: () => void;
}) {
  const text = useCoordinatorUi((state) => state.chatText);
  const send = () => void tellCoordinator(props.sessions);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      className="flex w-full items-end gap-2 rounded-2xl border border-foreground/14 bg-popover p-2 pl-3.5 transition-[border-color] focus-within:border-foreground/32"
    >
      <textarea
        ref={props.field}
        rows={1}
        value={text}
        onChange={(event) => useCoordinatorUi.setState({ chatText: event.target.value })}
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
      <Button type="submit" size="icon-pill" aria-label="Send" disabled={text.trim() === ""}>
        <ArrowUpIcon />
      </Button>
    </form>
  );
}
