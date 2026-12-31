// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
/* oxlint-disable shadcn/no-unknown-classes -- the map's own stylesheet is coordinator.css */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { stripReplyTags } from "@t3tools/shared/replyTags";
import { Link } from "@tanstack/react-router";
import { CrownIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import type { ComposerImageAttachment } from "../../composerDraftStore";
import { observeResize } from "../../lib/observeResize";
import { useThreadProjection } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import ChatMarkdown from "../ChatMarkdown";
import { AttachmentImage } from "../media/AttachmentImage";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type ChatLine, chatLines } from "./chatLines";
import { CoordinatorBox } from "./CoordinatorBox";
import {
  coordinatorState,
  hasNews,
  isAtWork,
  isStuck,
  markCoordinatorRead,
  useCoordinator,
} from "./coordinatorChat";
import { useCoordinatorUi } from "./coordinatorUi";
import type { MapSession } from "./mapModel";

const IDEAS = ["What needs me most right now?", "Tell every session that is done to clean up"];

const closeChat = () => useCoordinatorUi.setState({ chat: false });

interface Picture {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  /** Null until the server gave it. */
  readonly src: string | null;
}

function Words(props: {
  readonly text: string;
  readonly to: string | null;
  readonly pictures: ReadonlyArray<Picture>;
}) {
  const { text, to, pictures } = props;
  const [shown, setShown] = useState<number | null>(null);
  const images = pictures.flatMap(({ name, src }) => (src === null ? [] : [{ name, src }]));
  return (
    <div className="ml-auto flex max-w-[84%] flex-col gap-1.5 rounded-2xl bg-message px-3.5 py-2 text-sm">
      {to === null ? null : <p className="truncate text-xs text-muted-foreground">To {to}</p>}
      {pictures.length === 0 ? null : (
        <div className="flex flex-wrap gap-1.5 py-0.5">
          {pictures.map(({ id, name, mimeType, src }) =>
            src === null ? (
              <span key={id} className="size-16 rounded-lg bg-foreground/8" />
            ) : (
              <button
                key={id}
                type="button"
                aria-label={`Show ${name}`}
                onClick={() => setShown(images.findIndex((image) => image.src === src))}
                className="cursor-zoom-in overflow-hidden rounded-lg outline-ring focus-visible:outline-2 focus-visible:-outline-offset-2"
              >
                <AttachmentImage
                  src={src}
                  name={name}
                  mimeType={mimeType}
                  alt={name}
                  className="size-16 object-cover"
                />
              </button>
            ),
          )}
        </div>
      )}
      {text === "" ? null : <p className="break-words whitespace-pre-wrap">{text}</p>}
      {shown === null ? null : (
        <ExpandedImageDialog preview={{ images, index: shown }} onClose={() => setShown(null)} />
      )}
    </div>
  );
}

const picturesOf = (images: ReadonlyArray<ComposerImageAttachment>) =>
  images.map((image): Picture => ({ ...image, src: image.previewUrl }));

function Said(props: { readonly line: ChatLine; readonly environmentId: EnvironmentId }) {
  const { text, to, pictures } = props.line;
  const urls = useAssetUrls(
    props.environmentId,
    pictures.map(({ id }) => ({ _tag: "attachment", attachmentId: id })),
  );
  return (
    <Words
      text={text}
      to={to}
      pictures={pictures.map((picture, index) => ({ ...picture, src: urls[index] ?? null }))}
    />
  );
}

function Talk({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const items = useThreadProjection(ref)?.projection.turnItems;
  const sends = useCoordinatorUi((state) => state.chatSends);
  const lines = chatLines(items ?? []);
  const isOnItsWay = sends !== null && !lines.some((line) => line.id === sends.messageId);
  const end = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- what was said last stays in view while the talk grows
  useLayoutEffect(() => {
    const row = end.current;
    const talk = row?.parentElement;
    return talk ? observeResize(talk, () => row.scrollIntoView({ block: "nearest" })) : undefined;
  }, []);

  const isNew = hasNews(thread);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server that the user has the answer in front of them
  useEffect(() => {
    if (isNew) markCoordinatorRead();
  }, [isNew]);

  return (
    <div className="flex flex-col gap-4">
      {lines.map((line, index) =>
        line.mine ? (
          // The close button lies in the corner of the first one.
          <div key={line.id} className={index === 0 ? "flex pr-7" : "flex"}>
            <Said line={line} environmentId={thread.environmentId} />
          </div>
        ) : (
          <div key={line.id} className="min-w-0 text-sm">
            <ChatMarkdown
              text={line.text}
              cwd={undefined}
              threadRef={ref}
              environmentId={thread.environmentId}
              replyStyle
            />
          </div>
        ),
      )}
      {isOnItsWay ? (
        <div className={lines.length === 0 ? "flex pr-7" : "flex"}>
          <Words text={sends.text} to={null} pictures={picturesOf(sends.images)} />
        </div>
      ) : null}
      <div ref={end} className="flex items-center gap-3 text-xs text-muted-foreground">
        <span>{isOnItsWay && !isAtWork(thread) ? "On its way" : coordinatorState(thread)}</span>
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(ref)}
          className="ml-auto rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          Open the full chat
        </Link>
      </div>
    </div>
  );
}

function FirstTime({ onPick }: { readonly onPick: (text: string) => void }) {
  const sends = useCoordinatorUi((state) => state.chatSends);
  if (sends !== null) {
    return (
      <div className="flex flex-col gap-4 pr-7">
        <Words text={sends.text} to={null} pictures={picturesOf(sends.images)} />
        <p className="text-xs text-muted-foreground">The coordinator starts</p>
      </div>
    );
  }
  return (
    <>
      <h2 className="pr-8 text-base font-semibold tracking-tight">What should get done?</h2>
      <p className="mt-1 text-sm text-pretty text-muted-foreground">
        One sentence is enough. I send it to the right session, or I start a new one.
      </p>
      <ul className="-mx-2 mt-2.5 -mb-1.5 grid gap-0.5">
        {IDEAS.map((idea) => (
          <li key={idea}>
            <button
              type="button"
              onClick={() => onPick(idea)}
              className="w-full cursor-pointer rounded-md px-2 py-1.5 text-left text-sm text-foreground/85 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {idea}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** One place to talk to the coordinator, on each pane. It makes room while a bubble is open. */
export function CoordinatorDock(props: {
  readonly sessions: ReadonlyArray<MapSession>;
  readonly isAway?: boolean;
  /** Stands above the box while the chat is closed. */
  readonly children?: ReactNode;
}) {
  const { sessions, isAway = false } = props;
  const { environmentId, thread } = useCoordinator();
  const isOpen = useCoordinatorUi((state) => state.chat) && environmentId !== null && !isAway;
  const field = useRef<HTMLTextAreaElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the chat opens from other places too, and the user types on in this box
  useLayoutEffect(() => {
    if (isOpen) field.current?.focus();
  }, [isOpen]);

  const news =
    thread !== null && (isStuck(thread) || (hasNews(thread) && !isAtWork(thread)))
      ? stripReplyTags(coordinatorState(thread) ?? thread.latestReport?.line ?? "")
      : "";
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-4 mx-auto flex w-[min(488px,calc(100%-32px))] flex-col gap-2 pb-4">
      {isOpen ? (
        <section
          aria-label="Chat with the coordinator"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            closeChat();
          }}
          className="chat-in pointer-events-auto relative rounded-2xl border border-foreground/14 bg-popover text-popover-foreground shadow-xl shadow-black/20"
        >
          <div className="max-h-[min(420px,52vh)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-[inherit] p-4.5 [scrollbar-width:thin]">
            {thread === null ? (
              <FirstTime
                onPick={(chatText) => {
                  useCoordinatorUi.setState({ chatText });
                  field.current?.focus();
                }}
              />
            ) : (
              <Talk key={thread.id} thread={thread} />
            )}
          </div>
          <div className="absolute top-2.5 right-2.5 rounded-lg bg-popover">
            <SharedTooltipTrigger
              label="Close (Esc)"
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label="Close the chat"
                  onClick={closeChat}
                />
              }
            >
              <XIcon />
            </SharedTooltipTrigger>
          </div>
        </section>
      ) : null}
      <div
        data-dock
        data-away={isAway ? "" : undefined}
        inert={isAway}
        className="flex flex-col items-center gap-2 *:pointer-events-auto"
      >
        {isOpen || news === "" ? null : (
          <button
            type="button"
            onClick={() => useCoordinatorUi.setState({ chat: true })}
            className="flex w-full cursor-pointer items-center gap-2 rounded-xl border border-foreground/14 bg-popover px-3.5 py-2 text-left text-sm shadow-lg shadow-black/15 outline-none hover:border-foreground/32 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <CrownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{news}</span>
          </button>
        )}
        {isOpen ? null : props.children}
        {environmentId === null ? null : (
          <div
            onFocus={() => {
              if (!isAway) useCoordinatorUi.setState({ chat: true });
            }}
            className="w-full rounded-2xl shadow-lg shadow-black/15"
          >
            <CoordinatorBox sessions={sessions} field={field} onEscape={closeChat} />
          </div>
        )}
      </div>
    </div>
  );
}
