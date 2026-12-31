import { type ReactNode, useEffectEvent, useLayoutEffect, useRef } from "react";

import { observeResize } from "../../lib/observeResize";

/** Soft edges while there is more to read. */
function updateEdges(body: HTMLElement) {
  const below = body.scrollHeight - body.clientHeight - body.scrollTop;
  body.classList.toggle("more-below", below > 6);
  body.classList.toggle("more-above", body.scrollTop > 6);
}

/** One part of the bubble. Its lower part stays in view while the rest scrolls. */
export function BubbleBody(props: {
  /** The height changed, so the map places the bubble again. */
  readonly onSize: () => void;
  readonly children: ReactNode;
  readonly foot?: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const reportSize = useEffectEvent(() => props.onSize());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the content's height, for the soft edges and for the map that places the bubble
  useLayoutEffect(() => {
    const node = body.current;
    const content = node?.firstElementChild;
    if (!node || !content) return;
    updateEdges(node);
    const parts = foot.current === null ? [node, content] : [node, content, foot.current];
    return observeResize(parts, () => {
      reportSize();
      updateEdges(node);
    });
  }, []);
  return (
    <div className="flex max-h-(--max) flex-col rounded-[inherit]">
      <div
        ref={body}
        data-body
        onScroll={(event) => updateEdges(event.currentTarget)}
        className="min-h-0 scroll-pt-16 overflow-x-hidden overflow-y-auto overscroll-contain rounded-[inherit] [scrollbar-width:thin]"
      >
        <div className="p-4.5">{props.children}</div>
      </div>
      {props.foot === undefined ? null : (
        <div ref={foot} data-foot className="shrink-0 px-2.5 pb-2.5">
          {props.foot}
        </div>
      )}
    </div>
  );
}
