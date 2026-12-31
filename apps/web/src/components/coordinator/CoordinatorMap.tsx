// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  CoordinatorMap as CoordinatorMapState,
  CoordinatorMapChange,
  CoordinatorMapPlace,
} from "@t3tools/contracts/coordinatorMap";
import { useNavigate } from "@tanstack/react-router";
import {
  HandIcon,
  MaximizeIcon,
  MessageCircleQuestionIcon,
  MinusIcon,
  PlusIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactElement,
} from "react";
import { flushSync } from "react-dom";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { undoLatestThreadAction } from "../../hooks/showThreadUndoNotice";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActionMenu } from "../../hooks/useThreadActionMenu";
import { isEditableFocused } from "../../lib/editableFocus";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import { buildThreadRouteParams } from "../../threadRoutes";
import { canShareWithGuestAtom } from "../chat/guestShareAvailability";
import { threadContextDropTargetProps, useThreadContextDrop } from "../chat/threadContextDrag";
import { cancelLatestInboxSend } from "../inbox/inboxSendHold";
import { canGoOnMap } from "../sidebar/coordinatorRow.logic";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { CoordinatorBubble } from "./CoordinatorBubble";
import { CoordinatorDock } from "./CoordinatorDock";
import { ProjectLines } from "./ProjectLines";
import { coordinatorState, useCoordinator } from "./coordinatorChat";
import { useCoordinatorUi } from "./coordinatorUi";
import { MapController, type Held, type MapMemory } from "./mapController";
import { CarryGhost, MapHoverCard } from "./mapHover";
import { closeHover, hoverLine, leaveHover } from "./mapHoverStore";
import {
  arm,
  branch,
  checkerNode,
  inHand,
  layout,
  MOST,
  rectOf,
  shownOf,
  trunk,
  twig,
  way,
  type Rect,
} from "./mapLayout";
import { mapMessages, noteMessages } from "./mapMessages";
import { nextQuestion, questionLine, type MapSession } from "./mapModel";
import {
  CheckerPill,
  CoordinatorCard,
  MorePill,
  ProjectChip,
  SessionCard,
  SitePill,
  SubPill,
  type Edge,
} from "./mapNodes";
import { useCoordinatorNotes } from "./useCoordinatorNotes";

/** One change can carry this many sessions. */
const MOST_KEYS = 200;
const POPUP_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot$="popup"]';

function openBox(id: string, about = false) {
  closeHover();
  const ui = useCoordinatorUi.getState();
  const isSame = ui.open === id && (!about || ui.about);
  useCoordinatorUi.setState({ open: isSame ? null : id, about });
}

const closeBubble = () => useCoordinatorUi.setState({ open: null, about: false });
const closeChat = () => useCoordinatorUi.setState({ chat: false });

const placeStyle = (rect: Rect, hasHeight = true) => ({
  transform: `translate(${rect.x}px,${rect.y}px)`,
  width: rect.w,
  height: hasHeight ? rect.h : undefined,
});

/** The box of a card. Its text decides how high it is, and the lines need to know. */
function CardBox({
  id,
  onHeight,
  ...props
}: ComponentProps<"div"> & {
  readonly id: string;
  readonly onHeight: (id: string, height: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the browser knows how high the text of a card is
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return observeResize(element, () => onHeight(id, element.offsetHeight));
  }, [id, onHeight]);
  return <div ref={ref} data-node="card" data-id={id} data-n={id} data-solid {...props} />;
}

function ToolButton(props: { readonly label: string; readonly button: ReactElement }) {
  return <SharedTooltipTrigger side="left" label={props.label} render={props.button} />;
}

export interface CoordinatorMapProps {
  readonly sessions: ReadonlyArray<MapSession>;
  readonly members: CoordinatorMapState["members"];
  readonly places: CoordinatorMapState["places"];
  /** Every thread summary by thread key. Their changes are the messages on the lines. */
  readonly threads: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly machines: ReadonlyMap<EnvironmentId, string>;
  /** The open sessions that are not on the map yet. */
  readonly openKeys: ReadonlyArray<string>;
  readonly memory: MapMemory;
  readonly change: (change: CoordinatorMapChange) => void;
}

export function CoordinatorMap(props: CoordinatorMapProps) {
  const { sessions, members, places, threads, machines, openKeys, memory, change } = props;
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const controller = useRef<MapController>(null);
  const [heights, setHeights] = useState<Readonly<Record<string, number>>>({});
  const [held, setHeld] = useState<Held | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [end, setEnd] = useState(0);
  const [isHinted, setHinted] = useState(() => memory.hinted);
  const [isReady, setReady] = useState(() => memory.camera !== null);
  const [wide, setWide] = useState(() => memory.wide);
  const wanted = useCoordinatorUi((state) => state.open);
  const isAbout = useCoordinatorUi((state) => state.about);
  const answeredAt = useCoordinatorUi((state) => state.answeredAt);
  const carry = useCoordinatorUi((state) => state.carry);
  const later = useCoordinatorUi((state) => state.later);
  const { thread: coordinator } = useCoordinator();

  const home = layout(
    sessions.map((session) => ({
      id: session.key,
      project: session.projectKey,
      subs: session.subs.length,
      sites: session.sites.length > 0 ? 1 : 0,
    })),
    heights,
    places,
    wide,
    sessions.flatMap(({ key, checkerId }) => (checkerId === null ? [] : [checkerNode(key)])),
  );
  const goal = held ? inHand(home, held.kind, held.id, held.to) : home;
  const [shown, setShown] = useState(goal);
  const plan = held ? goal : shown;
  const open = wanted !== null && rectOf(goal, wanted) ? wanted : null;
  /** The session of the open branch. */
  const at = open === "@coord" ? null : open;

  const onHeight = useStableCallback((id: string, height: number) =>
    setHeights((known) => (known[id] === height ? known : { ...known, [id]: height })),
  );
  const openNext = (among: typeof sessions) => {
    // It must not take the place of a chat that the user has opened in the meantime.
    if (useCoordinatorUi.getState().chat) return true;
    const next = nextQuestion(among, useCoordinatorUi.getState().later);
    if (next !== null) useCoordinatorUi.setState({ open: next, about: false });
    return next !== null;
  };
  const onNextQuestion = useStableCallback(() => openNext(sessions));
  const onReady = useStableCallback(() => {
    setReady(true);
    // What a finished session offers may wait until the user looks at it.
    if (open === null) openNext(sessions.filter((session) => session.mood === "ask"));
  });
  const onTakeOff = useStableCallback((key: string) => {
    const title = sessions.find((session) => session.key === key)?.title ?? "The session";
    const place = places[key];
    change({ type: "remove", keys: [key] });
    const toast = toastManager.add({
      type: "success",
      title: `${title} is back in the list`,
      actionProps: {
        children: "Undo",
        onClick: () => {
          toastManager.close(toast);
          change({ type: "add", keys: [key], ...(place ? { places: { [key]: place } } : {}) });
        },
      },
    });
  });
  const add = (keys: ReadonlyArray<string>, at: Record<string, CoordinatorMapPlace> = {}) => {
    for (let from = 0; from < keys.length; from += MOST_KEYS) {
      const part = keys.slice(from, from + MOST_KEYS);
      const own = part.flatMap((key) => (at[key] ? [[key, at[key]] as const] : []));
      change({
        type: "add",
        keys: part,
        ...(own.length > 0 ? { places: Object.fromEntries(own) } : {}),
      });
    }
  };

  const scene = {
    goal,
    plan,
    places,
    held,
    open,
    about: isAbout,
    ready: isReady,
    sessions,
    members,
    wide,
    answeredAt,
  };
  const readScene = useStableCallback(() => scene);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the camera, the hand and the lights move the DOM without React while the map is on the screen
  useLayoutEffect(() => {
    if (!box.current || !world.current || !layer.current) return;
    const next = new MapController(
      {
        box: box.current,
        world: world.current,
        layer: layer.current,
        bubble: () => bubble.current,
      },
      memory,
      readScene(),
      {
        onPlan: setShown,
        onHeld: setHeld,
        onEnd: setEnd,
        onHinted: () => setHinted(true),
        onReady,
        onClose: closeBubble,
        onNextQuestion,
        onChange: change,
        onCarry: (next) => useCoordinatorUi.setState({ carry: next }),
        onTakeOff,
      },
    );
    controller.current = next;
    return () => {
      controller.current = null;
      next.destroy();
      closeHover();
    };
  }, [memory, readScene, onReady, onNextQuestion, onTakeOff, change]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the camera follows what React has just drawn
  useLayoutEffect(() => {
    controller.current?.update(scene);
  }, [scene]);

  const known = useRef(threads);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a light is the difference between two states of the summaries, and it runs outside React
  useEffect(() => {
    const before = known.current;
    known.current = threads;
    if (before === threads) return;
    const environments = new Set(sessions.map((session) => session.ref.environmentId));
    for (const environmentId of environments) {
      controller.current?.tell(
        mapMessages(
          before,
          threads,
          sessions.filter((session) => session.ref.environmentId === environmentId),
          toServerClock(environmentId, Date.now()),
        ),
      );
    }
  }, [threads, sessions]);

  const { open: notebook } = useCoordinatorNotes();
  const knownNotebook = useRef(notebook);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a light is the difference between two states of the notebook, and it runs outside React
  useEffect(() => {
    const before = knownNotebook.current;
    knownNotebook.current = notebook;
    if (before === notebook || before?.environmentId !== notebook?.environmentId) return;
    if (!before || !notebook) return;
    const { environmentId } = notebook;
    controller.current?.tell(
      noteMessages(
        before.notes,
        notebook.notes,
        sessions.filter((session) => session.ref.environmentId === environmentId),
        toServerClock(environmentId, Date.now()),
      ),
    );
  }, [notebook, sessions]);

  const navigate = useNavigate();
  const openChecker = (environmentId: EnvironmentId, checkerId: ThreadId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, checkerId)),
    });

  useThreadContextDrop(root, null, "coordinator-map", (refs, _isActive, point) => {
    const onMap = new Set(members.map((member) => member.key));
    const keys = refs
      .map((ref) => scopedThreadKey(scopeThreadRef(ref.environmentId, ref.threadId)))
      .filter((key) => {
        const thread = threads.get(key);
        return thread !== undefined && canGoOnMap(thread) && !onMap.has(key);
      });
    if (keys.length > 0) add(keys, controller.current?.placesFor(keys, point));
  });

  const [menuRef, setMenuRef] = useState<ScopedThreadRef | null>(null);
  const [canShare, setCanShare] = useState(false);
  const menu = useThreadActionMenu({
    threadRef: menuRef,
    projectCwd: null,
    canShareWithGuest: canShare,
  });
  const showMenu = useStableCallback(menu.openMenu);
  const openMenu = (event: MouseEvent, ref: ScopedThreadRef) => {
    event.preventDefault();
    controller.current?.letGo();
    closeHover();
    // One menu serves every card, so it must know the card before it opens.
    flushSync(() => {
      setMenuRef(ref);
      setCanShare(appAtomRegistry.get(canShareWithGuestAtom(ref.environmentId)));
    });
    showMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };

  const onKey = useStableCallback((event: KeyboardEvent) => {
    const map = controller.current;
    if (map === null || event.metaKey || event.ctrlKey || event.altKey) return false;
    if (event.key === "+" || event.key === "=") map.camera.zoomTo(1.25);
    else if (event.key === "-") map.camera.zoomTo(0.8);
    else if (event.key === "0") map.showWhole();
    else if (event.key === "Escape" && open !== null) closeBubble();
    else if (event.key === "Escape" && useCoordinatorUi.getState().chat) closeChat();
    else if (event.key !== "z") return false;
    // The question comes back by itself.
    else if (cancelLatestInboxSend() === null && !undoLatestThreadAction()) return false;
    event.preventDefault();
    return true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the keys of the map while it is on the screen
  useEffect(
    () =>
      registerCommands(
        {},
        {
          onKeyDown: onKey,
          when: (event) => {
            if (event.isComposing || isCommandPaletteOpen() || isModelPickerOpen()) return false;
            if (isEditableFocused(event.target)) return false;
            const popup = event.target instanceof Element && event.target.closest(POPUP_SELECTOR);
            return !popup || root.current?.contains(popup) === true;
          },
        },
      ),
    [onKey],
  );

  const byKey = new Map(sessions.map((session) => [session.key, session]));
  const moodOf = (id: string) => byKey.get(id)?.mood;
  const isAsking = (id: string) => moodOf(id) === "ask";
  const isQuiet = (id: string) =>
    (moodOf(id) === "done" || moodOf(id) === "idle") && byKey.get(id)?.woke !== true;
  const lit = at ?? hot;
  const edgeOf = (ids: ReadonlyArray<string>): Edge | undefined => {
    if (lit !== null && ids.includes(lit)) return isAsking(lit) ? "ask" : "on";
    return ids.some(isAsking) ? "wait" : undefined;
  };
  const drawn = plan.heads.flatMap((head) => head.cards).filter((id) => byKey.has(id));
  const branches = new Map(
    plan.heads.flatMap((head) =>
      head.cards.map((id) => [id, { below: branch(plan, head, id), all: way(plan, head, id) }]),
    ),
  );
  const twigsOf = (id: string) =>
    [...plan.subs[id]!, ...plan.sites[id]!].map((pill) => twig(plan.cards[id]!, pill)).join("");
  const armOf = (id: string) => {
    const node = checkerNode(id);
    return plan.checkers[node] ? arm(plan, node) : "";
  };
  const isHeld = (id: string, project: string) =>
    held !== null && (held.id === id || (held.kind === "head" && held.id === project));
  const liftOf = (isUp: boolean) => (isUp ? "z-3 drop-shadow-xl" : "");
  // What a finished session offers does not call the user.
  const questions = questionLine(
    sessions.filter((session) => session.mood === "ask"),
    later,
  );
  const isBusy = open !== null || carry !== null || !isReady;
  const carried = carry === null ? undefined : byKey.get(carry.key);

  return (
    <div ref={root} className="relative h-full overflow-clip" {...threadContextDropTargetProps()}>
      {open !== null && isReady ? (
        <CoordinatorBubble
          key={open}
          ref={bubble}
          open={open}
          sessions={sessions}
          onSize={() => controller.current?.aim(false)}
        />
      ) : null}
      <div
        ref={box}
        data-map
        className="absolute inset-0 cursor-grab touch-none overflow-clip select-none"
      >
        <div
          ref={world}
          data-world
          data-focus={at === null ? undefined : ""}
          className="absolute top-0 left-0 size-0"
        >
          <svg
            aria-hidden
            data-lines
            className="pointer-events-none absolute top-0 left-0 size-px overflow-visible"
          >
            {plan.heads.map((head) => {
              const cards = head.cards.filter((id) => byKey.has(id));
              const below = (ids: ReadonlyArray<string>) =>
                ids.map((id) => branches.get(id)!.below).join("");
              return cards.length === 0 ? null : (
                <ProjectLines
                  key={head.id}
                  head={head}
                  session={byKey.get(cards[0]!)!}
                  quiet={below(cards.filter(isQuiet))}
                  busy={below(cards.filter((id) => !isQuiet(id))) + cards.map(twigsOf).join("")}
                />
              );
            })}
            <path
              d={[...plan.heads.map((head) => trunk(plan, head.id)), ...drawn.map(armOf)].join("")}
            />
            <path
              data-wait
              d={drawn
                .filter((id) => isAsking(id) && id !== at)
                .map((id) => branches.get(id)!.all)
                .join("")}
            />
            {drawn.map((id) => (
              <path
                key={id}
                data-way={isAsking(id) ? "ask" : ""}
                data-on={id === at ? "open" : id === hot && at === null ? "hot" : undefined}
                pathLength={1}
                d={branches.get(id)!.all}
              />
            ))}
            {drawn.map((id) => (
              <path
                key={id}
                data-way=""
                data-on={id === lit ? "hot" : undefined}
                d={twigsOf(id) + armOf(id)}
              />
            ))}
            {/* A line is thin, so a wide one that nobody sees lies around it for the pointer. */}
            {drawn.flatMap((id) => {
              const subs = plan.subs[id]!;
              const { subs: agents } = byKey.get(id)!;
              const lines = [
                { node: id, line: branches.get(id)!.below },
                ...subs.flatMap((pill, index) => {
                  const isMore = agents.length > MOST && index === subs.length - 1;
                  const sub = isMore ? undefined : agents[index];
                  return sub
                    ? [{ node: `${id}/${sub.key}`, line: twig(plan.cards[id]!, pill) }]
                    : [];
                }),
              ];
              const checker = armOf(id);
              if (checker !== "") lines.push({ node: checkerNode(id), line: checker });
              return lines.map(({ node, line }) => (
                <path
                  key={node}
                  data-touch
                  d={line}
                  onPointerEnter={(event) => {
                    if (event.buttons !== 0) return;
                    setHot(id);
                    hoverLine(event, node);
                  }}
                  onPointerLeave={() => {
                    setHot(null);
                    leaveHover();
                  }}
                />
              ));
            })}
          </svg>
          {held?.guides.map((guide) => (
            <i
              key={guide.w ? "row" : "column"}
              aria-hidden
              data-guide
              style={{
                transform: `translate(${guide.x}px,${guide.y}px)`,
                width: guide.w || undefined,
                height: guide.h || undefined,
              }}
            />
          ))}
          <div ref={layer} />
          <div
            data-node="coord"
            data-id="@coord"
            data-n="@coord"
            data-solid
            data-on={open === null ? undefined : ""}
            className={cn("rounded-2xl", liftOf(held?.kind === "coord"))}
            style={placeStyle(plan.coord)}
          >
            <CoordinatorCard
              working={
                sessions.filter(({ mood }) => mood === "working" || mood === "checking").length
              }
              asking={sessions.filter((session) => session.mood === "ask").length}
              state={coordinator === null ? null : coordinatorState(coordinator)}
              isOpen={open === "@coord"}
              edge={lit === null ? undefined : edgeOf([lit])}
              onOpen={openBox}
            />
          </div>
          {sessions.map(({ key, ref, title, checkerId }) => {
            const node = checkerNode(key);
            const rect = plan.checkers[node];
            return rect && checkerId !== null ? (
              // It belongs to the coordinator, so the hand moves both.
              <div
                key={checkerId}
                data-node="coord"
                data-id="@coord"
                data-n={node}
                data-new
                data-on={at === key || open === "@coord" ? "" : undefined}
                className={cn("rounded-full", liftOf(held?.kind === "coord"))}
                style={placeStyle(rect)}
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse" && event.buttons === 0) setHot(key);
                }}
                onPointerLeave={() => setHot(null)}
              >
                <CheckerPill
                  title={title}
                  isLit={at === key}
                  onOpen={() => openChecker(ref.environmentId, checkerId)}
                />
              </div>
            ) : null;
          })}
          {plan.heads.map((head) => {
            const session = head.cards.map((id) => byKey.get(id)).find(Boolean);
            return session ? (
              <div
                key={head.id}
                data-node="head"
                data-id={head.id}
                data-solid
                data-on={at !== null && head.cards.includes(at) ? "" : undefined}
                data-calls={head.cards.some(isAsking) ? "" : undefined}
                className={cn(
                  "cursor-grab active:cursor-grabbing",
                  liftOf(held?.kind === "head" && held.id === head.id),
                )}
                style={{ ...placeStyle(head.rect), width: "fit-content" }}
              >
                <ProjectChip
                  session={session}
                  count={head.cards.length}
                  edge={edgeOf(head.cards)}
                  onLook={(project) => {
                    closeBubble();
                    controller.current?.showProject(project);
                  }}
                />
              </div>
            ) : null;
          })}
          {sessions.map((session) => {
            const { key, projectKey, mood } = session;
            const rect = plan.cards[key];
            return rect ? (
              <CardBox
                key={key}
                id={key}
                onHeight={onHeight}
                data-on={at === key ? "" : undefined}
                data-calls={mood === "ask" ? "" : undefined}
                className={cn("rounded-xl", liftOf(isHeld(key, projectKey)))}
                style={placeStyle(rect, false)}
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse" && event.buttons === 0) setHot(key);
                }}
                onPointerLeave={() => setHot(null)}
                onContextMenu={(event) => openMenu(event, session.ref)}
                onKeyDown={openContextMenuFromKeyboard}
              >
                <SessionCard
                  session={session}
                  machine={machines.get(session.ref.environmentId) ?? null}
                  isOpen={at === key}
                  onOpen={openBox}
                />
              </CardBox>
            ) : null;
          })}
          {sessions.flatMap((session) => {
            const { key, projectKey, subs, sites } = session;
            const isWide = wide[key] ?? false;
            const visible = shownOf(subs.length, isWide);
            const pill = (id: string, node: string, rect: Rect, content: ReactElement) => (
              <div
                key={id}
                data-node="card"
                data-id={key}
                data-n={node}
                data-new
                data-on={at === key ? "" : undefined}
                className={cn("rounded-full", liftOf(isHeld(key, projectKey)))}
                style={placeStyle(rect)}
              >
                {content}
              </div>
            );
            return [
              ...(plan.subs[key] ?? []).map((rect, index) => {
                const sub = subs[index];
                if (subs.length > MOST && index === visible) {
                  return pill(
                    `${key}/more`,
                    `${key}/${index}`,
                    rect,
                    <MorePill
                      count={subs.length - visible}
                      isWide={isWide}
                      onClick={() => setWide({ ...wide, [key]: !isWide })}
                    />,
                  );
                }
                return sub
                  ? pill(
                      `${key}/${sub.key}`,
                      `${key}/${index}`,
                      rect,
                      <SubPill sub={sub} sessionKey={key} isLit={at === key} onOpen={openBox} />,
                    )
                  : null;
              }),
              ...(plan.sites[key] ?? []).map((rect) =>
                pill(
                  `${key}/sites`,
                  `${key}/sites`,
                  rect,
                  <SitePill
                    count={sites.length}
                    sessionKey={key}
                    isLit={at === key}
                    onOpen={openBox}
                  />,
                ),
              ),
            ];
          })}
        </div>
      </div>

      {sessions.length === 0 ? (
        <div className="pointer-events-none absolute inset-x-0 top-48 mx-auto flex max-w-72 flex-col items-center gap-4 text-center text-sm text-muted-foreground">
          <p>Drag a session here from the left, or press its plus.</p>
          {openKeys.length > 0 ? (
            <div className="pointer-events-auto">
              <Button size="sm" variant="outline" onClick={() => add(openKeys)}>
                {openKeys.length === 1
                  ? "Add my open session"
                  : `Add my ${openKeys.length} open sessions`}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <CoordinatorDock sessions={sessions} isAway={isBusy}>
        {questions.length > 0 ? (
          <Button onClick={() => openBox(questions[0]!)}>
            <MessageCircleQuestionIcon />
            {questions.length === 1 ? "Answer 1 question" : `Answer ${questions.length} questions`}
          </Button>
        ) : null}
      </CoordinatorDock>
      {/* In a narrow window the buttons stand above the dock, and the hint has no room. */}
      <div className="@container pointer-events-none absolute inset-0 z-4">
        {isHinted || open !== null || sessions.length === 0 ? null : (
          <p className="absolute bottom-5 left-5 flex items-center gap-1.5 text-xs text-muted-foreground @max-[1080px]:hidden">
            <HandIcon aria-hidden className="size-3.5" />
            Drag to move. Each light is one message.
          </p>
        )}
        <div className="pointer-events-auto absolute right-4 bottom-4 flex flex-col items-center gap-1.5 @max-[600px]:bottom-28">
          <ToolButton
            label="Whole map (0)"
            button={
              <Button
                size="icon"
                variant="outline"
                aria-label="Whole map"
                onClick={() => controller.current?.showWhole()}
              >
                <MaximizeIcon />
              </Button>
            }
          />
          <span className="flex flex-col overflow-hidden rounded-(--control-radius) border border-input bg-popover">
            <ToolButton
              label="Bigger (+)"
              button={
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Bigger"
                  disabled={end === 1}
                  onClick={() => controller.current?.camera.zoomTo(1.25)}
                >
                  <PlusIcon />
                </Button>
              }
            />
            <ToolButton
              label="Smaller (-)"
              button={
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Smaller"
                  disabled={end === -1}
                  onClick={() => controller.current?.camera.zoomTo(0.8)}
                >
                  <MinusIcon />
                </Button>
              }
            />
          </span>
        </div>
      </div>
      {carry !== null && carried ? <CarryGhost carry={carry} session={carried} /> : null}
      <MapHoverCard sessions={sessions} />
    </div>
  );
}
