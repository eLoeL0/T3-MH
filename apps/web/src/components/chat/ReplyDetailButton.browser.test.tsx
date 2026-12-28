import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LegendListRef } from "@legendapp/list/react";
import { useRef, useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent, type Locator } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { chatMarkdownClipboardPayload } from "@t3tools/shared/markdownClipboard";
import { MessagesTimeline } from "./MessagesTimeline";
import { useTimelineFollow } from "./useTimelineFollow";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";
const REPLY = `**The import works again<swap to=" since 09:40"></swap>.**

- No data lost<swap to=". I compared 200 firms, and all match.">, 200 firms match.</swap>
- It is slower now. <more>That is fine, because it runs at night.</more>

<more>
The file grew to 5 GB.
</more>`;
const SHORT = [
  "The import works again.",
  "No data lost, 200 firms match.",
  "It is slower now.",
].join("\n");
const LONG = [
  "The import works again since 09:40.",
  "No data lost. I compared 200 firms, and all match.",
  "It is slower now. That is fine, because it runs at night.",
  "The file grew to 5 GB.",
].join("\n");

// Open replies are remembered by message id, so every test names its own.
function message(
  id: string,
  role: "user" | "assistant",
  text: string,
  { streaming = false, runId = null as RunId | null } = {},
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming,
    },
  };
}

const filler = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => [
    message(`${name}-question-${index}`, "user", `Question ${index}`),
    message(`${name}-answer-${index}`, "assistant", `Answer ${index}\n\n${"Text. ".repeat(80)}`),
  ]).flat();

function Timeline({
  threadKey,
  entries,
  ...props
}: { threadKey: string; entries: Entry[] } & Partial<TimelineProps>) {
  const listRef = useRef<LegendListRef | null>(null);
  const [, setTimelineAnchor] = useState<{
    readonly threadKey: string | null;
    readonly messageId: MessageId | null;
  }>({ threadKey, messageId: null });
  const follow = useTimelineFollow({
    legendListRef: listRef,
    composerTimelineInset: 0,
    routeThreadKey: threadKey,
    activeThreadKey: threadKey,
    isServerThread: false,
    detailLoaded: false,
    conversationRows: [],
    workRows: [],
    threadStatus: "live",
    activeActivityRun: null,
    activeRunningTurnId: null,
    timelineEntries: entries,
    timelineAnchorMessageId: null,
    setTimelineAnchor,
  });
  return (
    <div style={{ height: 600, width: 640, display: "flex", flexDirection: "column" }}>
      <MessagesTimeline
        isWorking={false}
        latestRun={null}
        turnDiffSummaries={[]}
        runs={[]}
        onOpenThread={() => {}}
        onForkFromRun={async () => {}}
        supportsConversationRollback={false}
        onRevertToTurnCount={() => {}}
        isRevertingCheckpoint={false}
        onImageExpand={() => {}}
        activeThreadEnvironmentId={ENVIRONMENT_ID}
        markdownCwd={undefined}
        resolvedTheme="light"
        timestampFormat="locale"
        workspaceRoot={undefined}
        anchorMessageId={null}
        onAnchorReady={() => {}}
        onAnchorSizeChanged={() => {}}
        contentInsetEndAdjustment={0}
        emptyPlaceholderInset={0}
        listRef={listRef}
        routeThreadKey={threadKey}
        displayThreadKey={threadKey}
        timelineEntries={entries}
        liveFollowEnabled={follow.timelineLiveFollowEnabled}
        onIsAtEndChange={follow.onIsAtEndChangeStable}
        onViewportAttach={follow.attachTimelineViewport}
        {...props}
      />
    </div>
  );
}

const replyOf = (id: string) =>
  document.querySelector<HTMLElement>(`[data-assistant-citation-source="${id}"] .chat-markdown`);
/** The text a reader sees: hidden words and the joints between words left out. */
const shownText = (id: string) =>
  replyOf(id)
    ?.innerText.replace(/\u2060/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n\s*/g, "\n")
    .trim();
/** A click that does not wait for the motion to end. */
const press = (button: Locator) => (button.element() as HTMLElement).click();
const ghosts = () => document.querySelectorAll("[data-reply-ghosts]");
const replyAnimations = (id: string) => replyOf(id)!.getAnimations({ subtree: true });
const endMotion = () => {
  for (const animation of document.getAnimations()) animation.finish();
};
const scrollerOf = () => document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
const distanceToEnd = ({ scrollHeight, clientHeight, scrollTop }: HTMLElement) =>
  scrollHeight - clientHeight - scrollTop;

describe("ReplyDetailButton", () => {
  it("shows the short text and no button until a reply with detail is finished", async () => {
    const id = "streams";
    const timeline = (text: string, streaming: boolean) => (
      <Timeline
        threadKey="environment-local:streams"
        entries={[
          message(`${id}-q`, "user", "Fixed?"),
          message(id, "assistant", text, { streaming }),
        ]}
      />
    );
    await using screen = await render(timeline("It works.<more> The fi", true));
    const button = screen.getByRole("button", { name: "Show more context" });
    await vi.waitFor(() => expect(shownText(id)).toBe("It works."));
    await expect.element(button).not.toBeInTheDocument();

    await screen.rerender(timeline("It works.<more> The file was big.</more> Do", true));
    await vi.waitFor(() => expect(shownText(id)).toBe("It works. Do"));
    await expect.element(button).not.toBeInTheDocument();

    await screen.rerender(
      timeline(`It works.<more> ${"The file was big. ".repeat(5)}</more> Done.`, false),
    );
    await expect.element(button).toHaveAttribute("aria-expanded", "false");
    expect(shownText(id)).toBe("It works. Done.");
  });

  it.each([
    ["no detail", "It <ok>works</ok>. Write `<more>` for detail.", "Write <more> for detail."],
    ["a few words of detail", "It works.<more> The file was big.</more>", "The file was big."],
  ])("shows a reply with %s in full, without a button", async (_name, text, shown) => {
    await using screen = await render(
      <Timeline
        threadKey="environment-local:plain"
        entries={[message("plain", "assistant", text)]}
      />,
    );
    await vi.waitFor(() => expect(shownText("plain")).toContain(shown));
    await expect
      .element(screen.getByRole("button", { name: "Show more context" }))
      .not.toBeInTheDocument();
  });

  it("opens and closes from the keyboard, also in the middle of the motion", async () => {
    const id = "toggles";
    await using screen = await render(
      <Timeline
        threadKey="environment-local:toggles"
        entries={[message(`${id}-q`, "user", "Fixed?"), message(id, "assistant", REPLY)]}
      />,
    );
    const button = screen.getByRole("button", { name: /Show (more context|less)/ });
    await expect.element(button).toHaveTextContent("Show more context");
    expect(shownText(id)).toBe(SHORT);

    button.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(button).toHaveTextContent("Show less");
    await expect.element(button).toHaveAttribute("aria-expanded", "true");
    expect(shownText(id)).toBe(LONG);
    endMotion();
    await vi.waitFor(() => expect(ghosts()).toHaveLength(0));

    // Each toggle starts before the one before it has ended.
    for (const _ of [1, 2, 3]) press(button);
    expect(ghosts()).toHaveLength(1);
    expect(ghosts()[0]!.getAttribute("aria-hidden")).toBe("true");
    endMotion();
    await vi.waitFor(() => expect(ghosts()).toHaveLength(0));
    expect(shownText(id)).toBe(SHORT);
    // Words are inline blocks only while they move.
    expect(replyOf(id)!.querySelectorAll('[data-reply-unit][style*="display"]')).toHaveLength(0);
  });

  it("only fades new words in when the reader wants less motion", async () => {
    using _reduced = vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        Object.assign(new EventTarget(), {
          matches: query.includes("reduce"),
          media: query,
          onchange: null,
        }) as unknown as MediaQueryList,
    );
    const id = "reduced";
    await using screen = await render(
      <Timeline
        threadKey="environment-local:reduced"
        entries={[message(id, "assistant", REPLY)]}
      />,
    );
    const button = screen.getByRole("button", { name: "Show more context" });
    await expect.element(button).toBeInTheDocument();
    press(button);
    expect(ghosts()).toHaveLength(0);
    const effects = replyAnimations(id).map(({ effect }) => effect as KeyframeEffect);
    expect(effects.length).toBeGreaterThan(0);
    expect(
      effects.every(
        (effect) =>
          effect.getTiming().duration === 200 &&
          effect.getKeyframes().every((frame) => frame.transform === undefined),
      ),
    ).toBe(true);
  });

  it.each([
    { place: "at the end of the chat", after: 0 },
    { place: "in the middle of the chat", after: 8 },
  ])("keeps the top of the reply in place $place", async ({ after }) => {
    const id = `anchored-${after}`;
    await using _screen = await render(
      <Timeline
        threadKey={`environment-local:anchored-${after}`}
        entries={[
          ...filler(`${id}-before`, 8),
          message(`${id}-q`, "user", "Fixed?"),
          message(id, "assistant", REPLY),
          ...filler(`${id}-after`, after),
        ]}
      />,
    );
    const scroller = await vi.waitFor(() => {
      const element = scrollerOf();
      expect(distanceToEnd(element)).toBeLessThan(2);
      return element;
    });
    await vi.waitFor(() => {
      if (!replyOf(id)) {
        scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
        scroller.scrollTop -= 400;
      }
      expect(replyOf(id)).not.toBeNull();
    });
    const button = () =>
      replyOf(id)!
        .closest("[data-timeline-row-id]")!
        .querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    if (after > 0) {
      scroller.scrollTop += replyOf(id)!.getBoundingClientRect().top - 150;
      await vi.waitFor(() =>
        expect(Math.abs(replyOf(id)!.getBoundingClientRect().top - 150)).toBeLessThan(20),
      );
    }
    const top = replyOf(id)!.getBoundingClientRect().top;
    for (const text of [LONG, SHORT]) {
      button().click();
      endMotion();
      await vi.waitFor(() => expect(ghosts()).toHaveLength(0));
      expect(shownText(id)).toBe(text);
      expect(Math.abs(replyOf(id)!.getBoundingClientRect().top - top)).toBeLessThan(1);
    }
  });

  it("opens the reply from a menu that stands below a later failure", async () => {
    const id = "meta-row";
    const runId = RunId.make("run-1");
    const failure = {
      id: "failure",
      kind: "work",
      createdAt: CREATED_AT,
      entry: { id: "failure", createdAt: CREATED_AT, runId, label: "Stopped", tone: "error" },
    } as Entry;
    await using screen = await render(
      <Timeline
        threadKey="environment-local:meta-row"
        entries={[
          message(`${id}-q`, "user", "Fixed?"),
          message(id, "assistant", REPLY, { runId }),
          failure,
        ]}
      />,
    );
    const button = screen.getByRole("button", { name: /Show (more context|less)/ });
    await expect.element(button).toBeInTheDocument();
    expect(button.element().closest("[data-timeline-row-id]")!.contains(replyOf(id))).toBe(false);
    const top = replyOf(id)!.getBoundingClientRect().top;
    press(button);
    expect(shownText(id)).toBe(LONG);
    expect(replyOf(id)!.getBoundingClientRect().top).toBeCloseTo(top, 0);
    endMotion();
    await vi.waitFor(() => expect(ghosts()).toHaveLength(0));
  });

  it("keeps a reply open, tinted and still after its row was away", async () => {
    const id = "remounts";
    const timeline = (thread: string, entry: Entry) => (
      <Timeline threadKey={`environment-local:${thread}`} entries={[entry]} />
    );
    await using screen = await render(timeline("remounts", message(id, "assistant", REPLY)));
    const button = screen.getByRole("button", { name: /Show (more context|less)/ });
    await expect.element(button).toBeInTheDocument();
    press(button);
    // The row goes away in the middle of the motion.
    await screen.rerender(timeline("elsewhere", message("elsewhere", "assistant", "Other.")));
    await vi.waitFor(() => expect(replyOf(id)).toBeNull());
    expect(ghosts()).toHaveLength(0);

    await screen.rerender(timeline("remounts", message(id, "assistant", REPLY)));
    await vi.waitFor(() => expect(shownText(id)).toBe(LONG));
    await expect.element(button).toHaveTextContent("Show less");
    expect(replyAnimations(id)).toHaveLength(0);
    const fresh = replyOf(id)!.querySelector<HTMLElement>('[data-reply-unit="fresh"]')!;
    expect(fresh.style.getPropertyValue("--reply-ink")).toContain("light-dark(");
  });

  it("copies only the words of the view on screen", async () => {
    const id = "copies";
    await using screen = await render(
      <Timeline threadKey="environment-local:copies" entries={[message(id, "assistant", REPLY)]} />,
    );
    const button = screen.getByRole("button", { name: /Show (more context|less)/ });
    await expect.element(button).toBeInTheDocument();
    const copied = () => {
      const selection = window.getSelection()!;
      selection.selectAllChildren(replyOf(id)!);
      return chatMarkdownClipboardPayload(selection)!.text.replace(/\n+/g, "\n");
    };
    press(button);
    expect(copied()).toBe(
      LONG.replace("The import works again since 09:40.", "**The import works again since 09:40.**")
        .replace("No data", "- No data")
        .replace("It is", "- It is"),
    );
    press(button);
    expect(copied()).toBe(
      SHORT.replace("The import works again.", "**The import works again.**")
        .replace("No data", "- No data")
        .replace("It is", "- It is"),
    );
  });

  it("shows the long text while find is open", async () => {
    const id = "finds";
    const timeline = (findExpanded: boolean) => (
      <Timeline
        threadKey="environment-local:finds"
        entries={[message(id, "assistant", REPLY)]}
        findExpanded={findExpanded}
      />
    );
    await using screen = await render(timeline(true));
    await vi.waitFor(() => expect(shownText(id)).toBe(LONG));
    await screen.rerender(timeline(false));
    await vi.waitFor(() => expect(shownText(id)).toBe(SHORT));
  });

  it("opens a reply when a citation points at its hidden words", async () => {
    const id = "cited-detail";
    await using _screen = await render(
      <Timeline
        threadKey="environment-local:cited-detail"
        entries={[message(id, "assistant", REPLY)]}
        citationHistory={{ _tag: "found" }}
        citationRequest={{
          key: "activation-1",
          citation: {
            version: 1,
            environmentId: ENVIRONMENT_ID,
            threadId: ThreadId.make("thread-cited"),
            messageId: MessageId.make(id),
            text: "The file grew to 5 GB.",
            start: 0,
            end: 22,
            prefix: "",
            suffix: "",
          },
        }}
      />,
    );
    await vi.waitFor(() => expect(shownText(id)).toBe(LONG));
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")).not.toBeNull(),
    );
  });
});
