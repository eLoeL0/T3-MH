import { memo, useRef } from "react";
import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { act, render } from "../../../test/render";
import {
  dropThreadContext,
  threadContextDropTargetProps,
  useThreadContextDrop,
} from "./threadContextDrag";

const ENVIRONMENT_ID = "environment-local" as EnvironmentId;

// ChatComposer is memoized and reused across thread navigation; each render's
// drop callback must write into the draft of the thread it last rendered.
const ComposerDropTarget = memo(function ComposerDropTarget({
  draftKey,
  drafts,
  points,
}: {
  draftKey: string;
  drafts: Map<string, Array<ThreadId>>;
  points: Array<{ x: number; y: number }>;
}) {
  const targetRef = useRef<HTMLDivElement | null>(null);
  useThreadContextDrop(targetRef, ENVIRONMENT_ID, draftKey, (refs, isActive, point) => {
    if (!isActive()) return;
    points.push(point);
    drafts.get(draftKey)?.push(...refs.map((ref) => ref.threadId));
  });
  return (
    <div
      ref={targetRef}
      style={{ position: "fixed", inset: 0 }}
      {...threadContextDropTargetProps()}
    />
  );
});

describe("useThreadContextDrop", () => {
  it("drops where the pointer let go, into the last rendered thread's draft", async () => {
    const drafts = new Map<string, Array<ThreadId>>([
      ["thread-a", []],
      ["thread-b", []],
    ]);

    const points: Array<{ x: number; y: number }> = [];

    await using screen = await render(
      <ComposerDropTarget draftKey="thread-a" drafts={drafts} points={points} />,
    );
    await screen.rerender(
      <ComposerDropTarget draftKey="thread-b" drafts={drafts} points={points} />,
    );

    const dropped: ScopedThreadRef = {
      environmentId: ENVIRONMENT_ID,
      threadId: "thread-dropped" as ThreadId,
    };
    await act(() => {
      expect(dropThreadContext({ x: 40, y: 60 }, [dropped])).toBe(true);
    });

    expect(drafts.get("thread-b")).toEqual(["thread-dropped"]);
    expect(drafts.get("thread-a")).toEqual([]);
    expect(points).toEqual([{ x: 40, y: 60 }]);
  });
});
