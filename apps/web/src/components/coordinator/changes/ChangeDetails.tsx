// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AgentChange } from "@t3tools/contracts/agentChanges";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { CoordinatorCheck } from "@t3tools/contracts/coordinatorNotes";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { notGoodText, takeBackText } from "@t3tools/shared/pushOrder";
import { useMessages } from "gt-react";
import { CheckIcon, ExternalLinkIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useAssetUrls, useAssetUrlState } from "../../../assets/assetUrls";
import { useOpenInSystemBrowser } from "../../../browser/useOpenInSystemBrowser";
import { cn } from "../../../lib/utils";
import { assetMediaActionsSource } from "../../chat/ChatMarkdownMedia";
import { ExpandedImageDialog } from "../../chat/ExpandedImageDialog";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { CheckResult } from "../CheckResult";
import { reportFailure } from "../coordinatorButtons";
import {
  type ChangesBoard,
  rowOf,
  SureButton,
  useSendToSession,
  whyNoMessage,
} from "./changesButtons";

type PictureFile = Extract<AssetResource, { readonly _tag: "media-file" }>;

const FRAME = "aspect-4/3 w-full rounded-md border border-border bg-muted";

function Picture(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: PictureFile;
  readonly label: string;
  readonly onOpen: () => void;
}) {
  const url = useAssetUrlState(props.environmentId, props.resource);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  if (url._tag === "Failure" || (url._tag === "Success" && url.url === brokenUrl)) {
    return (
      <span
        className={cn(
          FRAME,
          "flex items-center justify-center p-3 text-center text-xs text-balance text-muted-foreground",
        )}
      >
        This picture cannot be shown.
      </span>
    );
  }
  if (url._tag !== "Success") return <span aria-hidden className={FRAME} />;
  return (
    <button
      type="button"
      aria-label={`Make ${props.label} bigger`}
      onClick={props.onOpen}
      className="cursor-zoom-in rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <img
        src={url.url}
        alt=""
        draggable={false}
        onError={() => setBrokenUrl(url.url)}
        className={cn(FRAME, "object-cover object-top")}
      />
    </button>
  );
}

function Pictures(props: { readonly environmentId: EnvironmentId; readonly change: AgentChange }) {
  const { environmentId, change } = props;
  const resources = change.pictures.map((path): PictureFile => ({
    _tag: "media-file",
    threadId: change.threadId,
    path,
  }));
  const urls = useAssetUrls(environmentId, resources);
  const [shown, setShown] = useState<number | null>(null);
  return (
    <>
      <div
        className={cn("grid max-w-[400px] gap-3 self-start", resources.length > 1 && "grid-cols-2")}
      >
        {resources.map((resource, index) => (
          <Picture
            key={resource.path}
            environmentId={environmentId}
            resource={resource}
            label={`picture ${index + 1}`}
            onOpen={() => setShown(index)}
          />
        ))}
      </div>
      {shown === null ? null : (
        <ExpandedImageDialog
          preview={{
            images: resources.map((resource, index) => {
              const src = urls[index] ?? null;
              const name = change.title;
              return {
                src,
                name,
                actionsSource: assetMediaActionsSource({
                  environmentId,
                  resource,
                  kind: "image",
                  name,
                  src,
                }),
              };
            }),
            index: shown,
          }}
          onClose={() => setShown(null)}
        />
      )}
    </>
  );
}

const Fact = ({ name, children }: { readonly name: string; readonly children: ReactNode }) => (
  <>
    <dt className="text-muted-foreground">{name}</dt>
    <dd className="min-w-0 text-pretty break-words">{children}</dd>
  </>
);
const Nothing = ({ children }: { readonly children: ReactNode }) => (
  <span className="text-muted-foreground">{children}</span>
);

export function ChangeDetails(props: {
  readonly change: AgentChange;
  readonly board: ChangesBoard;
  /** What a checker found since. */
  readonly check: CoordinatorCheck | null;
  /** Who made it, if the row above does not say it. */
  readonly madeBy: ReactNode;
}) {
  const { change, board, check, madeBy } = props;
  const { link } = change;
  const m = useMessages();
  const openInBrowser = useOpenInSystemBrowser(board.environmentId);
  const { send, sender } = useSendToSession(rowOf(board, change));
  const [note, setNote] = useState<string | null>(null);
  const isOff = whyNoMessage(board, change) !== null;
  const hasPictures = change.pictures.length > 0;

  const sendBack = (text: string) => {
    if (text.trim() === "" || isOff) return;
    setNote(null);
    // The words come back with the field.
    send({ text: notGoodText(change, text), onNotSent: () => setNote(text) });
  };
  return (
    <div className="grid gap-x-8 gap-y-4 pt-1 pr-4 pb-5 pl-9 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)] xl:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
      {hasPictures ? <Pictures environmentId={board.environmentId} change={change} /> : null}
      <div className={cn("flex min-w-0 flex-col gap-4", !hasPictures && "lg:col-span-2")}>
        <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <Fact name="Why">
            {change.why || <Nothing>The session has not described this one.</Nothing>}
          </Fact>
          {change.touches.length > 0 ? (
            <Fact name="Touches">
              <ul className="grid gap-1">
                {change.touches.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Fact>
          ) : null}
          <Fact name="Tested">
            {change.tested.length > 0 ? (
              <ul className="grid gap-1">
                {change.tested.map((line) => (
                  <li key={line} className="flex gap-1.5">
                    <CheckIcon
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-success-foreground"
                    />
                    <span className="min-w-0">{line}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Nothing>The session named no check.</Nothing>
            )}
          </Fact>
          {check === null ? null : (
            <Fact name="Checked">
              <CheckResult
                check={check}
                threadRef={scopeThreadRef(board.environmentId, change.threadId)}
                cwd={undefined}
              />
            </Fact>
          )}
          {madeBy === null ? null : <Fact name="Made by">{madeBy}</Fact>}
        </dl>
        <div className="flex flex-wrap items-center gap-1.5">
          {link === null ? null : (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void openInBrowser(link).catch((error: unknown) =>
                  reportFailure("Could not open it", error, m),
                )
              }
            >
              <ExternalLinkIcon />
              Open it
            </Button>
          )}
          {change.stage === "live" ? (
            <SureButton
              label="Take it back"
              sureLabel="Yes, take it back"
              variant="ghost"
              disabled={isOff}
              onRun={() => send({ text: takeBackText(change) })}
            />
          ) : (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={note !== null}
              disabled={isOff}
              onClick={() => setNote(note === null ? "" : null)}
            >
              Not good yet
            </Button>
          )}
          <SureButton
            label="Remove from the list"
            sureLabel="Yes, remove it"
            variant="ghost"
            disabled={!board.mayEdit}
            onRun={() => board.edit({ type: "remove", id: change.id })}
          />
        </div>
        {note === null ? null : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              sendBack(note);
            }}
            className="flex flex-wrap items-center gap-1.5"
          >
            <span className="min-w-48 flex-1">
              <Input
                autoFocus
                size="sm"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.stopPropagation();
                  setNote(null);
                }}
                placeholder="What should be different?"
                aria-label="What should be different?"
              />
            </span>
            <Button
              size="sm"
              variant="outline"
              type="submit"
              disabled={isOff || note.trim() === ""}
            >
              Send it back
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setNote(null)}>
              Cancel
            </Button>
          </form>
        )}
        {sender}
      </div>
    </div>
  );
}
