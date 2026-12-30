// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { formatModelSlugName } from "@t3tools/shared/model";
import { stripReplyTags } from "@t3tools/shared/replyTags";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { ArrowLeftIcon, BotIcon, CheckIcon, UnplugIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { PROJECT_ICON_COLORS } from "../../projectIconColors";
import { findLatestTaskList } from "../../session-logic";
import { useProject, useThreadStructureValue } from "../../state/entities";
import { useThreadColorStore } from "../../threadColorStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useInboxCardModel } from "../inbox/useInboxCardModel";
import { ProjectFavicon } from "../ProjectFavicon";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { SidebarProviderStack } from "../sidebar/SidebarThreadRow";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { BubbleSection, SiteList } from "./coordinatorButtons";
import { useCoordinatorUi } from "./coordinatorUi";
import type { MapSession } from "./mapModel";
import { StatusLabel } from "./mapNodes";
import { useCoordinatorMap } from "./useCoordinatorMap";

const DONE_MARK = (
  <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-success-foreground" />
);

function SubAgents({ session }: { readonly session: MapSession }) {
  if (session.subs.length === 0) return null;
  return (
    <BubbleSection title="Sub-agents">
      <ul className="grid gap-2">
        {session.subs.map((sub) => (
          <li key={sub.key} className="flex gap-2 text-sm">
            {sub.over ? (
              DONE_MARK
            ) : (
              <BotIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 text-pretty break-words">
              <span className="text-muted-foreground">
                {sub.name}
                {sub.words === sub.name ? "" : ": "}
              </span>
              {sub.words === sub.name ? null : stripReplyTags(sub.words)}
            </span>
          </li>
        ))}
      </ul>
    </BubbleSection>
  );
}

/** The summaries carry only counts, so the texts are read while this is open. */
function Tasks({ session }: { readonly session: MapSession }) {
  const steps = useThreadStructureValue(session.ref, findLatestTaskList)?.steps ?? [];
  if (steps.length === 0) return null;
  const done = steps.filter((step) => step.status === "completed").length;
  return (
    <BubbleSection
      title={
        <>
          Tasks{" "}
          <span className="font-normal text-muted-foreground tabular-nums">
            {done} of {steps.length}
          </span>
        </>
      }
    >
      <span aria-hidden className="mb-3 flex h-1 w-full items-stretch gap-0.5">
        {steps.map((step) => (
          <span
            key={step.id}
            className={cn(
              "min-w-0 flex-1 rounded-full transition-[background-color] duration-240",
              step.status === "completed"
                ? "bg-foreground/70"
                : step.status === "running"
                  ? "bg-info"
                  : "bg-foreground/16",
            )}
          />
        ))}
      </span>
      <ul className="grid gap-1.5 text-sm">
        {steps.map((step) => (
          <li
            key={step.id}
            className={cn(
              "flex gap-2",
              step.status === "completed" ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {step.status === "completed" ? (
              DONE_MARK
            ) : (
              <span
                aria-hidden
                className={cn(
                  "mx-0.5 mt-1 size-3 shrink-0 rounded-full border-2",
                  step.status === "running" ? "border-info bg-info/30" : "border-foreground/30",
                )}
              />
            )}
            <span className="min-w-0 break-words">{step.text}</span>
            {step.status === "running" ? (
              <span className="text-xs leading-5 text-info-foreground">now</span>
            ) : null}
          </li>
        ))}
      </ul>
    </BubbleSection>
  );
}

function Swatches({ threadKey }: { readonly threadKey: string }) {
  const current = useThreadColorStore((store) => store.colors[threadKey] ?? null);
  const setColor = useThreadColorStore((store) => store.setColor);
  const m = useMessages();
  return (
    <div
      role="group"
      aria-label="Session color"
      className="grid w-fit grid-cols-[repeat(9,1rem)] gap-1.5"
    >
      {PROJECT_ICON_COLORS.map((color) => {
        const selected = color.value === current;
        return (
          <button
            key={color.value}
            type="button"
            aria-label={m(color.label)}
            aria-pressed={selected}
            onClick={() => setColor(threadKey, selected ? null : color.value)}
            className={cn(
              "size-4 cursor-pointer rounded-full outline-none transition-transform duration-100 ease-out hover:scale-115 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
              color.swatchClassName,
              selected && "ring-2 ring-foreground ring-offset-2 ring-offset-popover",
            )}
          />
        );
      })}
    </div>
  );
}

export function BubbleSession({ session }: { readonly session: MapSession }) {
  const { key, ref, thread } = session;
  const navigate = useNavigate();
  const { map, change } = useCoordinatorMap();
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const providerEntries = useAtomValue(sidebarProviderEntriesAtom).get(thread.environmentId);
  const done = useInboxCardModel(session.row, {
    onActed: () => useCoordinatorUi.setState({ open: null }),
    onSendUndone: () => undefined,
  })?.done;

  const takeOff = () => {
    const place = map.places[key];
    change({ type: "remove", keys: [key] });
    useCoordinatorUi.setState({ open: null });
    const toast = toastManager.add({
      type: "success",
      title: `${session.title} is back in the list`,
      actionProps: {
        children: "Undo",
        onClick: () => {
          toastManager.close(toast);
          change({ type: "add", keys: [key], ...(place ? { places: { [key]: place } } : {}) });
        },
      },
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        {session.mood === "ask" ? (
          <div className="mb-2 -ml-2">
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={() => useCoordinatorUi.setState({ about: false })}
            >
              <ArrowLeftIcon />
              Back to the question
            </Button>
          </div>
        ) : null}
        <h2 className="pr-8 text-xl leading-tight font-semibold tracking-tight text-balance break-words">
          {session.title}
        </h2>
        {session.summary ? (
          <p className="mt-1.5 text-sm text-pretty break-words text-foreground/85">
            {stripReplyTags(session.summary)}
          </p>
        ) : null}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <StatusLabel session={session} />
          <span className="inline-flex items-center gap-1.5">
            {providerEntries ? (
              <SidebarProviderStack thread={thread} providerEntryByInstanceId={providerEntries} />
            ) : null}
            {formatModelSlugName(thread.modelSelection.model)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            {project ? <ProjectFavicon project={project} className="size-3.5 shrink-0" /> : null}
            {session.projectTitle}
          </span>
        </div>
      </div>
      <SubAgents session={session} />
      <SiteList sites={session.sites.map((site) => ({ site, line: site.processName }))} />
      <Tasks session={session} />
      <BubbleSection title="Color">
        <Swatches threadKey={key} />
      </BubbleSection>
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(ref),
            })
          }
        >
          Open session
        </Button>
        {done?.label === "Done" && done.disabledReason === null ? (
          <Button size="sm" variant="ghost" onClick={() => done.run()}>
            Mark as done
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={takeOff}>
          <UnplugIcon />
          Take it off the map
        </Button>
      </div>
    </div>
  );
}
