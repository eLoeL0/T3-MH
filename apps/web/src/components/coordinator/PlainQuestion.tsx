// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import type { CoordinatorCard, CoordinatorPicture } from "@t3tools/contracts/coordinatorNotes";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { CheckIcon, ChevronRightIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { Fragment, type ReactNode, type Ref } from "react";

import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";

interface Place {
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
}

const DRAWN_BOX =
  "flex min-w-0 items-center justify-center rounded-lg border border-border bg-background px-2.5 py-2 text-center text-xs font-medium text-pretty break-words text-foreground dark:bg-card";

/** What goes to where: a green arrow for a way that works, a red cross for one that does not. */
function Drawing({ rows }: { readonly rows: CoordinatorPicture["rows"] }) {
  const isOneGoal = rows.every(({ to }) => to === rows[0]?.to);
  return (
    <div
      role="img"
      aria-label={rows
        .map(({ from, to, works }) => `${from} to ${to}: ${works ? "works" : "does not work"}`)
        .join(". ")}
      className="grid grid-cols-[minmax(0,5fr)_minmax(3rem,3fr)_minmax(0,5fr)] gap-y-2"
    >
      {rows.map(({ from, to, works }, index) => (
        <Fragment key={`${from}\n${to}`}>
          <span className={cn(DRAWN_BOX, "col-start-1")} style={{ gridRow: index + 1 }}>
            <span className="min-w-0">{from}</span>
          </span>
          <span className="col-start-2 flex items-center" style={{ gridRow: index + 1 }}>
            {works ? (
              <>
                <span className="flex-1 border-t-2 border-dashed border-success" />
                <ChevronRightIcon className="-ml-2.5 size-4 shrink-0 text-success-foreground" />
              </>
            ) : (
              <>
                <span className="flex-1 border-t-2 border-dashed border-muted-foreground/50" />
                <XIcon className="size-4 shrink-0 text-destructive-foreground" />
                <span className="flex-1 border-t-2 border-dashed border-muted-foreground/50" />
              </>
            )}
          </span>
          {isOneGoal && index > 0 ? null : (
            <span
              className={cn(DRAWN_BOX, "col-start-3")}
              style={{ gridRow: isOneGoal ? `1 / span ${rows.length}` : index + 1 }}
            >
              <span className="min-w-0">{to}</span>
            </span>
          )}
        </Fragment>
      ))}
    </div>
  );
}

/** A picture file of the session. A click makes it large. */
export function SessionPicture({
  path,
  alt,
  cwd,
  threadRef,
}: Place & { readonly path: string; readonly alt: string }) {
  return (
    <ChatMarkdown
      text={`![${alt}](<${path}>)`}
      cwd={cwd}
      threadRef={threadRef}
      environmentId={threadRef.environmentId}
    />
  );
}

function Picture({
  picture,
  cwd,
  threadRef,
}: Place & { readonly picture: CoordinatorPicture | null }) {
  if (picture === null) return null;
  if (picture.image === null) {
    return picture.rows.length === 0 ? null : <Drawing rows={picture.rows} />;
  }
  return (
    <SessionPicture
      path={picture.image}
      alt="The picture that the session shows"
      cwd={cwd}
      threadRef={threadRef}
    />
  );
}

/** What the user needs before they can answer, between the question and its answers. */
export function PlainLines({ words, cwd, threadRef }: Place & { readonly words: CoordinatorCard }) {
  return (
    <>
      <div className="flex flex-col gap-0.5 text-sm text-pretty break-words text-foreground/85">
        {words.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {words.catch ? <p className="font-medium text-warning-foreground">{words.catch}</p> : null}
        {words.verdict ? <p className="font-medium text-foreground">{words.verdict}</p> : null}
      </div>
      {words.facts.length > 0 ? (
        <ul
          aria-label="Is it safe?"
          className="flex flex-wrap justify-between gap-x-3 gap-y-1 rounded-lg border border-border bg-background px-2.5 py-2 text-xs dark:bg-card"
        >
          {words.facts.map(({ text, ok }) => (
            <li
              key={text}
              className={cn(
                "flex min-w-0 items-center gap-1.5 break-words",
                !ok && "text-warning-foreground",
              )}
            >
              {ok ? (
                <CheckIcon
                  role="img"
                  aria-label="Yes:"
                  className="size-3.5 shrink-0 text-success-foreground"
                />
              ) : (
                <TriangleAlertIcon role="img" aria-label="No:" className="size-3.5 shrink-0" />
              )}
              <span className="min-w-0">{text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <Picture picture={words.picture} cwd={cwd} threadRef={threadRef} />
    </>
  );
}

/** Behind "More": the reasons, then what the session itself wrote. */
export function PlainMore(props: {
  readonly ref?: Ref<HTMLDListElement>;
  readonly words: CoordinatorCard;
  /** What a permission is for, word for word. */
  readonly command: string | null;
  readonly children: ReactNode;
}) {
  const { why, meanwhile } = props.words;
  return (
    <dl
      ref={props.ref}
      className="grid min-w-0 grid-cols-1 gap-2 border-t border-border pt-3 text-xs text-muted-foreground transition-opacity duration-200 starting:opacity-0"
    >
      {why ? (
        <div>
          <dt className="inline text-foreground/85">Why I would do this: </dt>
          <dd className="inline break-words">{why}</dd>
        </div>
      ) : null}
      {meanwhile ? (
        <div>
          <dt className="inline text-foreground/85">Meanwhile: </dt>
          <dd className="inline break-words">{meanwhile}</dd>
        </div>
      ) : null}
      {props.command ? (
        <div>
          <dt className="text-foreground/85">The command:</dt>
          <dd className="mt-1 rounded-md bg-foreground/5 px-2 py-1.5 font-mono break-words whitespace-pre-wrap text-foreground/85 select-text">
            {props.command}
          </dd>
        </div>
      ) : null}
      {props.children ? (
        <div>
          <dt className="mb-1 text-foreground/85">What the session wrote:</dt>
          <dd className="min-w-0">{props.children}</dd>
        </div>
      ) : null}
    </dl>
  );
}
