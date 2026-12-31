// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import NumberFlow from "@number-flow/react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { resolveThreadProviderStack } from "@t3tools/client-runtime/state/models";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  BellRingIcon,
  BotIcon,
  CheckIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  Clock3Icon,
  ClockIcon,
  CrownIcon,
  FolderIcon,
  GlobeIcon,
  MessageCircleQuestionIcon,
  MoonIcon,
  PlusIcon,
  ScanSearchIcon,
  ShieldIcon,
  type LucideIcon,
} from "lucide-react";
import { memo, type ReactNode } from "react";
import { TextMorph } from "torph/react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useSessionAlarmStore } from "../../sessionAlarmStore";
import { useProject } from "../../state/entities";
import { useProjectIconFallbacks } from "../../state/projects";
import { textDirection } from "../../textDirection";
import { threadColorCss, useThreadColorStore } from "../../threadColorStore";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { SessionAlarmMarker } from "../sidebar/SidebarThreadRow";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { hoverBox, leaveHover } from "./mapHoverStore";
import { localhosts } from "./coordinatorButtons";
import type { MapMood, MapSession, MapSub } from "./mapModel";

/** The colour of the edge of a box is the colour of the line that goes through it. */
export type Edge = "ask" | "wait" | "on";

/** Opens a box. `about` shows the session itself, not its question. */
export type OpenBox = (id: string, about?: boolean) => void;

const MOODS: Record<MapMood, { readonly className: string; readonly Icon: LucideIcon }> = {
  working: { className: "text-info-foreground", Icon: CircleDashedIcon },
  waiting: { className: "text-muted-foreground", Icon: CircleDashedIcon },
  checking: { className: "text-foreground", Icon: ScanSearchIcon },
  reading: { className: "text-muted-foreground", Icon: CrownIcon },
  ask: { className: "text-warning-foreground", Icon: MessageCircleQuestionIcon },
  failed: { className: "text-destructive-foreground", Icon: CircleAlertIcon },
  done: { className: "text-success-foreground", Icon: CircleCheckIcon },
  idle: { className: "text-muted-foreground", Icon: MoonIcon },
};

/** The shield is the sign that the app uses for a permission. */
function signOf(session: MapSession): {
  readonly className: string;
  readonly Icon: LucideIcon;
} {
  if (session.woke) return { className: "text-info-foreground", Icon: ClockIcon };
  if (session.permission && session.mood === "ask") return { ...MOODS.ask, Icon: ShieldIcon };
  if (session.label === "Answer goes out") {
    return { className: "text-foreground", Icon: Clock3Icon };
  }
  return MOODS[session.mood];
}

function elapsed(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return `${Math.floor(hours / 24)}d`;
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}

function Since({ session }: { readonly session: MapSession }) {
  const nowMs = Date.parse(`${useNowMinute()}Z`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { since, mood } = session;
  // The end of its last run is not the time when it woke.
  if (since === null || session.woke || session.offers || mood === "reading") return null;
  if (mood !== "done" && mood !== "failed") {
    const startMs = Date.parse(since);
    return elapsed(toServerClock(session.ref.environmentId, nowMs) - startMs);
  }
  const isToday = new Date(since).toDateString() === new Date(nowMs).toDateString();
  return `${isToday ? "at " : ""}${formatDayAwareTimestamp(since, timestampFormat, nowMs)}`;
}

/** The bell of a session that will ring. While it rings, a click can stop it. */
function AlarmBell({
  sessionKey,
  canStop,
  className,
}: {
  readonly sessionKey: string;
  readonly canStop: boolean;
  readonly className: string;
}) {
  const isArmed = useSessionAlarmStore((state) => state.armed.includes(sessionKey));
  const isRinging = useSessionAlarmStore((state) => sessionKey in state.ringing);
  if (canStop) return <SessionAlarmMarker threadKey={sessionKey} />;
  return isArmed || isRinging ? (
    <BellRingIcon
      role="img"
      aria-label={isRinging ? "Alarm rings" : "Alarm on"}
      className={cn("shrink-0", className, isRinging ? "text-destructive" : "text-foreground/90")}
    />
  ) : null;
}

export function StatusLabel({
  session,
  canStopAlarm = false,
}: {
  readonly session: MapSession;
  /** Not inside a button: the ringing bell is a button itself. */
  readonly canStopAlarm?: boolean;
}) {
  const { className, Icon } = signOf(session);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs font-medium whitespace-nowrap tabular-nums",
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {session.label}
      <span className="empty:hidden">
        <Since session={session} />
      </span>
      <AlarmBell sessionKey={session.key} canStop={canStopAlarm} className="size-4" />
    </span>
  );
}

function Segments({ progress }: { readonly progress: NonNullable<MapSession["progress"]> }) {
  const { done, running, total } = progress;
  return (
    <span aria-hidden className="flex h-1 flex-1 items-stretch gap-0.5">
      {Array.from({ length: total }, (_, task) => (
        <span
          key={task}
          className={cn(
            "min-w-0 flex-1 rounded-full transition-[background-color] duration-240",
            task < done
              ? "bg-foreground/70"
              : task < done + running
                ? "bg-info"
                : "bg-foreground/16",
          )}
        />
      ))}
    </span>
  );
}

function SessionLogo({ session }: { readonly session: MapSession }) {
  const instanceId = resolveThreadProviderStack(session.thread).at(-1);
  const entry = useAtomValue(sidebarProviderEntriesAtom, (entries) =>
    instanceId === undefined ? undefined : entries.get(session.ref.environmentId)?.get(instanceId),
  );
  if (!entry) return null;
  return (
    <ProviderInstanceIcon
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      accentColor={entry.accentColor}
      acpRegistryAgentId={entry.acpRegistryAgentId}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      size="compact"
      className="mt-0.75 shrink-0"
    />
  );
}

export function SessionProjectIcon({
  session,
  className,
}: {
  readonly session: MapSession;
  readonly className: string;
}) {
  const project = useProject(scopeProjectRef(session.ref.environmentId, session.thread.projectId));
  const fallbackProjects = useProjectIconFallbacks(
    project,
    useClientSettings(selectProjectGroupingSettings),
  );
  if (project === null) {
    return <FolderIcon aria-hidden className={cn("text-muted-foreground", className)} />;
  }
  return (
    <ProjectFavicon project={project} fallbackProjects={fallbackProjects} className={className} />
  );
}

/** Two layers in one box: small text for near, big text for far. They cross fade. */
const Near = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span data-layer="near" className={className}>
    {children}
  </span>
);
const Far = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span aria-hidden data-layer="far" className={cn("absolute inset-0 flex", className)}>
    {children}
  </span>
);

const BOX =
  "border border-border bg-background text-left outline-none transition-[border-color,background-color,scale] duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-[0.985] dark:bg-card";

const quietClassOf = ({ mood, woke }: MapSession) =>
  mood === "ask" || woke
    ? ""
    : mood === "working" || mood === "waiting" || mood === "checking" || mood === "reading"
      ? "opacity-72"
      : "opacity-60";

export const SessionCard = memo(function SessionCard({
  session,
  machine,
  isOpen,
  onOpen,
}: {
  readonly session: MapSession;
  /** The name of another computer that runs it. */
  readonly machine: string | null;
  readonly isOpen: boolean;
  readonly onOpen: OpenBox;
}) {
  const color = useThreadColorStore((state) => state.colors[session.key] ?? null);
  const { className, Icon } = signOf(session);
  const { progress, mood, title } = session;
  const edge: Edge | undefined =
    mood === "ask" ? (isOpen ? "ask" : "wait") : isOpen ? "on" : undefined;
  return (
    <div
      data-box="card"
      data-edge={edge}
      onPointerEnter={(event) => hoverBox(event, "card", session.key)}
      onPointerLeave={leaveHover}
      className={cn(
        BOX,
        "group/card relative w-full rounded-xl has-[>button:focus-visible]:ring-2 has-[>button:focus-visible]:ring-inset has-[>button:focus-visible]:ring-ring",
      )}
    >
      {/* It lies under the words, because the bell on the card is a button too. */}
      <button
        type="button"
        aria-label={`${title}, ${session.label}`}
        aria-pressed={isOpen}
        onClick={() => onOpen(session.key)}
        className="absolute inset-0 cursor-pointer rounded-xl outline-none"
      />
      {color ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-2 -left-0.5 w-[3px] rounded-full"
          style={{ background: threadColorCss(color) }}
        />
      ) : null}
      <span
        className={cn(
          "pointer-events-none relative block px-3 pt-2 pb-2.5 transition-opacity duration-200 group-hover/card:opacity-100",
          !isOpen && quietClassOf(session),
        )}
      >
        <Near className="flex flex-col gap-1.5">
          <span className="flex min-h-5 items-start gap-1.5">
            <span
              dir={textDirection(title)}
              className="line-clamp-2 min-w-0 flex-1 text-sm leading-5 font-medium text-pretty text-foreground"
            >
              {title}
            </span>
            <SessionLogo session={session} />
          </span>
          <span className="flex h-4 items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
            <span className="flex shrink-0 items-center gap-1">
              <StatusLabel session={session} canStopAlarm />
              {session.isChecked ? (
                <CheckIcon role="img" aria-label="Checked, no faults found" className="size-3.5" />
              ) : null}
            </span>
            {machine === null ? null : (
              <span dir="auto" className="min-w-0 truncate">
                {machine}
              </span>
            )}
          </span>
          {progress === null || progress.total === 0 || mood === "done" ? null : (
            <span className="flex h-3.5 items-center gap-2 text-xs text-muted-foreground tabular-nums">
              <Segments progress={progress} />
              {progress.done}/{progress.total}
            </span>
          )}
        </Near>
        <Far className="items-center gap-2 pr-3 pl-3.5">
          <span className="line-clamp-2 flex-1 font-medium tracking-tight text-pretty text-foreground">
            {title}
          </span>
          <AlarmBell sessionKey={session.key} canStop={false} className="size-5" />
          <Icon className={cn("size-6 shrink-0", className)} />
        </Far>
      </span>
    </div>
  );
});

const PILL =
  "relative flex h-full w-fit max-w-full cursor-pointer items-center rounded-full border border-border bg-background px-2.5 text-xs text-muted-foreground outline-none transition-[opacity,border-color,background-color] duration-200 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:bg-card";
const WORDS = "truncate transition-opacity duration-240 starting:opacity-0";

/** When it is finished, the pill says what it found. */
export const SubPill = memo(function SubPill({
  sub,
  sessionKey,
  isLit,
  onOpen,
}: {
  readonly sub: MapSub;
  readonly sessionKey: string;
  readonly isLit: boolean;
  readonly onOpen: OpenBox;
}) {
  const { name, words, over } = sub;
  return (
    <button
      type="button"
      data-box="pill"
      aria-label={words === name ? name : `${name}: ${words}`}
      onClick={() => onOpen(sessionKey, true)}
      onPointerEnter={(event) => hoverBox(event, "words", `${sessionKey}/${sub.key}`)}
      onPointerLeave={leaveHover}
      className={cn(PILL, !isLit && "opacity-80")}
    >
      <Near className="flex min-w-0 items-center gap-1.5">
        {over ? (
          <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
        ) : (
          <BotIcon aria-hidden className="size-3.5 shrink-0" />
        )}
        <span key={words} dir="auto" className={WORDS}>
          {words}
        </span>
      </Near>
      {/* It ends before the line of the next column. */}
      <Far className="right-auto w-64 items-center gap-2 px-1">
        <BotIcon className="size-5 shrink-0" />
        <span className="min-w-0 truncate">{name}</span>
      </Far>
    </button>
  );
});

/** An agent of the coordinator that tests the finished work of a session. */
export const CheckerPill = memo(function CheckerPill({
  title,
  isLit,
  onOpen,
}: {
  /** The session that it checks. */
  readonly title: string;
  readonly isLit: boolean;
  readonly onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-box="pill"
      aria-label={`Checker: Checks ${title}`}
      onClick={onOpen}
      className={cn(PILL, !isLit && "opacity-80")}
    >
      <Near className="flex min-w-0 items-center gap-1.5">
        <ScanSearchIcon aria-hidden className="size-3.5 shrink-0" />
        <span dir={textDirection(title)} className={WORDS}>
          Checks {title}
        </span>
      </Near>
      <Far className="items-center gap-2 px-1 whitespace-nowrap">
        <ScanSearchIcon className="size-5 shrink-0" />
        Checker
      </Far>
    </button>
  );
});

/** How many pages this session runs. The card names them. No message ever runs over this line. */
export const SitePill = memo(function SitePill({
  count,
  sessionKey,
  isLit,
  onOpen,
}: {
  readonly count: number;
  readonly sessionKey: string;
  readonly isLit: boolean;
  readonly onOpen: OpenBox;
}) {
  const name = localhosts(count);
  return (
    <button
      type="button"
      data-box="pill"
      onClick={() => onOpen(sessionKey, true)}
      className={cn(PILL, "border-dashed", !isLit && "opacity-80")}
    >
      <Near className="flex min-w-0 items-center gap-1.5 tabular-nums">
        <GlobeIcon aria-hidden className="size-3.5 shrink-0" />
        {name}
      </Near>
      <Far className="items-center gap-2 px-1 whitespace-nowrap tabular-nums">
        <GlobeIcon className="size-5 shrink-0" />
        {name}
      </Far>
    </button>
  );
});

export function MorePill({
  count,
  isWide,
  onClick,
}: {
  readonly count: number;
  readonly isWide: boolean;
  readonly onClick: () => void;
}) {
  const Icon = isWide ? ChevronUpIcon : PlusIcon;
  return (
    <button type="button" data-box="pill" aria-expanded={isWide} onClick={onClick} className={PILL}>
      <Near className="flex items-center gap-1.5">
        <Icon aria-hidden className="size-3.5" />
        {isWide ? "Show fewer" : `${count} more sub-agents`}
      </Near>
      <Far className="items-center px-2 whitespace-nowrap">
        {isWide ? "Fewer" : `${count} more`}
      </Far>
    </button>
  );
}

export const ProjectChip = memo(function ProjectChip({
  session,
  count,
  edge,
  onLook,
}: {
  /** Any session of the project. */
  readonly session: MapSession;
  readonly count: number;
  readonly edge: Edge | undefined;
  readonly onLook: (projectKey: string) => void;
}) {
  const { projectKey, projectTitle } = session;
  return (
    <SharedTooltipTrigger
      side="top"
      label={`Look at ${projectTitle}. Drag it to move the whole project.`}
      render={
        <button
          type="button"
          data-box="chip"
          data-edge={edge}
          onClick={() => onLook(projectKey)}
          className={cn(
            BOX,
            "relative flex h-full cursor-[inherit] items-center pr-3 pl-10 whitespace-nowrap",
          )}
        />
      }
    >
      <span data-pico className="absolute top-1/2 left-5 flex -translate-1/2">
        <SessionProjectIcon session={session} className="size-4.5" />
      </span>
      <span aria-hidden data-layer="far" className="leading-none font-semibold tracking-tight">
        {projectTitle}
      </span>
      <Near className="absolute inset-y-0 right-3 left-10 flex items-center justify-between text-sm font-semibold text-foreground">
        {projectTitle}
        <NumberFlow
          value={count}
          className="text-xs font-normal text-muted-foreground tabular-nums"
        />
      </Near>
    </SharedTooltipTrigger>
  );
});

export const CoordinatorCard = memo(function CoordinatorCard({
  working,
  asking,
  state,
  isOpen,
  edge,
  onOpen,
}: {
  readonly working: number;
  readonly asking: number;
  /** What it does itself, if anything. */
  readonly state: string | null;
  readonly isOpen: boolean;
  readonly edge: Edge | undefined;
  readonly onOpen: OpenBox;
}) {
  const words = [
    working > 0 ? `${working} working` : "",
    asking > 0 ? `${asking} ${asking === 1 ? "needs" : "need"} you` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      data-box="coord"
      data-edge={edge ?? (isOpen ? "on" : undefined)}
      aria-pressed={isOpen}
      onClick={() => onOpen("@coord")}
      className={cn(
        BOX,
        "relative flex h-full w-full cursor-pointer items-center gap-3 rounded-2xl px-4",
      )}
    >
      <CrownIcon aria-hidden className="size-5.5 shrink-0 text-foreground" />
      <Near className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-foreground">Coordinator</span>
        <span className="block text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          <TextMorph>{state ?? (words || "Nothing to do")}</TextMorph>
        </span>
      </Near>
      <Far className="items-center justify-between pr-4 pl-13 font-semibold tracking-tight">
        Coordinator
        {asking > 0 ? (
          <span className="flex items-center gap-1.5 font-medium text-warning-foreground tabular-nums">
            <MessageCircleQuestionIcon className="size-5.5" />
            {asking}
          </span>
        ) : null}
      </Far>
    </button>
  );
});
