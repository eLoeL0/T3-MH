import type {
  CoordinatorMapChange,
  CoordinatorMapMember,
  CoordinatorMapPlace,
} from "@t3tools/contracts/coordinatorMap";

import { observeResize } from "../../lib/observeResize";
import { Camera, prefersReducedMotion, type CameraPose } from "./mapCamera";
import { closeHover, quietHover } from "./mapHoverStore";
import {
  blockOf,
  CARD_W,
  checkerNode,
  focus,
  free,
  GAP_L,
  GAP_R,
  mix,
  port,
  rectOf,
  snap,
  topOf,
  union,
  whole,
  wire,
  type Focus,
  type Guide,
  type Plan,
  type Point,
  type Rect,
  type View,
} from "./mapLayout";
import { endLights, light, ping } from "./mapLights";
import type { MapMessage } from "./mapMessages";
import type { MapSession } from "./mapModel";

type Places = Readonly<Record<string, CoordinatorMapPlace>>;

/** Pixels on the screen between the hand and the place where a box jumps into line. */
const SNAP = 8;
const GLIDE_MS = 280;
/** The whole map shows this long on the first visit, then the first question opens. */
const FIRST_LOOK_MS = 520;
/** After an answer the map stands still this long, then it goes on to the next question. */
const NEXT_QUESTION_MS = 1150;
/** The dock with its button lies at the bottom, and it must cover no card. */
const DOCK_ROOM = 116;
const NEW_CARD_H = 92;
const FAR_BELOW = 0.7;
const NEAR_ABOVE = 0.74;
/** How far from the pointer the corner of a carried box is. */
const GRIP = { x: 40, y: 20 };

/** The box in the hand. Null while a card is outside the map. */
export interface Held {
  readonly kind: "card" | "head" | "coord";
  readonly id: string;
  readonly to: Point;
  /** How far it is from where it was. The moved cards of a project go with it. */
  readonly by: Point;
  readonly cards: ReadonlyArray<string>;
  readonly guides: ReadonlyArray<Guide>;
}

/** What the map keeps while its page is closed. */
export interface MapMemory {
  camera: CameraPose | null;
  /** The user moved the map with their own hand since it last showed everything. */
  touched: boolean;
  wide: Readonly<Record<string, boolean>>;
  hinted: boolean;
}

export interface MapScene {
  /** Where the boxes belong. */
  readonly goal: Plan;
  /** Where they are drawn now. */
  readonly plan: Plan;
  readonly places: Places;
  readonly held: Held | null;
  /** The box whose bubble is open. */
  readonly open: string | null;
  readonly about: boolean;
  readonly ready: boolean;
  readonly sessions: ReadonlyArray<MapSession>;
  readonly members: ReadonlyArray<CoordinatorMapMember>;
  readonly wide: Readonly<Record<string, boolean>>;
  readonly answeredAt: number | null;
}

export interface MapHost {
  readonly onPlan: (plan: Plan) => void;
  readonly onHeld: (held: Held | null) => void;
  /** The biggest (1) or the smallest (-1) size, or between them (0). */
  readonly onEnd: (end: number) => void;
  readonly onHinted: () => void;
  /** The first look at the whole map is over. */
  readonly onReady: () => void;
  readonly onClose: () => void;
  /** Opens the next waiting question. False if there is none. */
  readonly onNextQuestion: () => boolean;
  readonly onChange: (change: CoordinatorMapChange) => void;
  /** A card is in the hand outside the map, or not any more. */
  readonly onCarry: (carry: { key: string; x: number; y: number; over: boolean } | null) => void;
  readonly onTakeOff: (key: string) => void;
}

interface MapElements {
  readonly box: HTMLElement;
  readonly world: HTMLElement;
  readonly layer: HTMLElement;
  readonly bubble: () => HTMLElement | null;
}

const samePlan = (a: Plan, b: Plan) => a === b || JSON.stringify(a) === JSON.stringify(b);

const placeKeyOf = ({ kind, id }: Pick<Held, "kind" | "id">) =>
  kind === "head" ? `project:${id}` : id;

/** The places that change if the box is let go where it is now. */
function placesOf(held: Held, places: Places): Record<string, CoordinatorMapPlace> {
  const key = placeKeyOf(held);
  const next = { [key]: { ...places[key], ...held.to } };
  for (const id of held.cards) {
    const own = places[id];
    if (own) next[id] = { ...own, x: own.x + held.by.x, y: own.y + held.by.y };
  }
  return next;
}

/** The camera, the hand and the lights of the map. React draws the boxes and calls `update`. */
export class MapController {
  readonly camera: Camera;
  private readonly elements: MapElements;
  private readonly memory: MapMemory;
  private readonly host: MapHost;
  private scene: MapScene;
  private spot: Focus | null = null;
  private pen = "";
  private end = 0;
  /** The hand moved the open branch, so the bubble must come back into view. */
  private refit = false;
  /** A click on empty space closed the bubble, so no card gets the focus. */
  private isClickedAway = false;
  private isQuietFocus = false;
  private glideFrame = 0;
  private nextTimer = 0;
  private mailTimer = 0;
  private mail: MapMessage[] = [];
  private stopHand: (() => void) | null = null;
  private readonly cleanups: Array<() => void> = [];

  constructor(elements: MapElements, memory: MapMemory, scene: MapScene, host: MapHost) {
    this.elements = elements;
    this.memory = memory;
    this.scene = scene;
    this.host = host;
    this.camera = new Camera(elements.world, (view) => this.paint(view));
    const { box } = elements;
    const { camera } = this;
    camera.bounds = scene.goal.box;
    camera.w = box.clientWidth;
    camera.h = box.clientHeight;
    if (memory.camera) {
      camera.stand(memory.camera);
      camera.touched = memory.touched;
    } else this.showWhole("jump");
    if (!scene.ready) {
      const timer = window.setTimeout(host.onReady, prefersReducedMotion() ? 0 : FIRST_LOOK_MS);
      this.cleanups.push(() => window.clearTimeout(timer));
    }
    this.cleanups.push(
      observeResize(box, () => {
        camera.size(box.clientWidth, box.clientHeight);
        this.aim(false);
      }),
    );
    this.listen(box, "wheel", (event) => this.wheel(event as WheelEvent), { passive: false });
    this.listen(box, "pointerdown", (event) => this.press(event as PointerEvent));
    this.listen(box, "focusin", (event) => this.bringIn(event as FocusEvent));
    // A pinch over the bubble must not make the whole window bigger.
    this.listen(
      box.parentElement ?? box,
      "wheel",
      (event) => {
        if ((event as WheelEvent).ctrlKey) event.preventDefault();
      },
      { passive: false },
    );
  }

  destroy() {
    this.memory.touched = this.camera.touched;
    this.stopHand?.();
    this.stopGlide();
    window.clearTimeout(this.nextTimer);
    window.clearTimeout(this.mailTimer);
    for (const cleanup of this.cleanups) cleanup();
    this.camera.destroy();
    endLights();
  }

  /** After each commit that changed something here. */
  update(scene: MapScene) {
    const was = this.scene;
    const isFirst = was === scene;
    this.scene = scene;
    this.memory.wide = scene.wide;
    const moved = !samePlan(was.goal, scene.goal);
    // A light that is on its way would leave its line.
    if (moved || (scene.held !== null && was.held === null)) endLights();
    this.camera.bounds = scene.goal.box;
    if (scene.held) this.stopGlide();
    else if (moved || !samePlan(scene.plan, scene.goal)) this.glide(moved);

    const { open, ready } = scene;
    if (was.open !== null && was.open !== open) {
      const isGone = open === null && !rectOf(scene.goal, was.open);
      if (isGone) this.host.onClose();
      const isAnswered = scene.answeredAt !== was.answeredAt;
      if (open === null && !isAnswered && !this.isClickedAway) this.giveFocusBack(was.open);
      this.isClickedAway = false;
    }
    const isNew = open !== was.open || scene.about !== was.about || ready !== was.ready || isFirst;
    if (ready && open && isNew) {
      closeHover();
      this.camera.touched = false;
      this.aim(true);
    } else if (open && scene.places !== was.places && this.shouldRefit(scene)) {
      this.aim(true);
    } else if (moved && ready && !scene.held) {
      this.aim(false);
    }
    if (scene.places !== was.places) this.refit = false;

    if (moved && !open) this.showNew(was, scene);
    if (scene.answeredAt !== null && scene.answeredAt !== was.answeredAt) this.goOn();
    this.camera.draw();
  }

  private shouldRefit(scene: MapScene) {
    return this.refit || Object.keys(scene.places).length === 0;
  }

  /** The focus was in the bubble that is gone. It goes to its box, and the map stays. */
  private giveFocusBack(id: string) {
    if (document.activeElement !== document.body) return;
    const { world } = this.elements;
    this.isQuietFocus = true;
    world
      .querySelector<HTMLElement>(`[data-n="${CSS.escape(id)}"] button`)
      ?.focus({ preventScroll: true });
    this.isQuietFocus = false;
  }

  /** The first cards of an empty map, or the one that the user just put there. */
  private showNew(was: MapScene, scene: MapScene) {
    const before = Object.keys(was.goal.cards).length;
    if (before === 0 || !scene.ready) {
      if (!this.camera.touched) this.showWhole(scene.ready ? "fly" : "jump");
      return;
    }
    if (was.members === scene.members || scene.held) return;
    const known = new Set(was.members.map((member) => member.key));
    const added = scene.members.filter((member) => !known.has(member.key));
    if (!this.camera.touched && added.some((member) => !scene.places[member.key])) {
      return this.showWhole();
    }
    const card = added.length === 1 ? scene.goal.cards[added[0]!.key] : undefined;
    if (card) this.look(card);
  }

  /** Shows a box. The hand did not move the map, so only an open bubble must not pull it back. */
  private look(rect: Rect) {
    const { camera, scene } = this;
    const { touched } = camera;
    camera.reveal(rect);
    if (scene.open === null) camera.touched = touched;
  }

  /** A menu opens over the map, so the press before it is no drag. */
  letGo() {
    this.stopHand?.();
  }

  showWhole(how: "fly" | "jump" = "fly") {
    const { camera, scene } = this;
    camera.touched = false;
    camera[how](whole(scene.goal, camera.w, camera.h - DOCK_ROOM));
  }

  showProject(id: string) {
    const { camera, scene } = this;
    const head = scene.goal.heads.find((other) => other.id === id);
    if (!head) return;
    const all = union([head.rect, ...head.cards.map((card) => blockOf(scene.goal, card))]);
    const z = Math.min(1, (camera.w - 120) / all.w, (camera.h - 160) / all.h);
    camera.fly({ z, x: (camera.w - all.w * z) / 2 - all.x * z, y: 70 - all.y * z });
  }

  /** The map moves so that the open branch and its bubble both fit. */
  aim(fly: boolean) {
    const { camera, scene } = this;
    const bubble = this.elements.bubble();
    if (!scene.open || !bubble || !rectOf(scene.goal, scene.open)) return;
    const body = bubble.querySelector<HTMLElement>("[data-body]") ?? bubble;
    // The whole text, the message box below it, and the border.
    const height = body.scrollHeight + bubble.offsetHeight - body.offsetHeight;
    const next = focus(scene.goal, scene.open, camera.w, camera.h, bubble.offsetWidth, height);
    // The place of the bubble counts only for its own camera. If the user moved the map, both stay.
    this.spot =
      !fly && camera.touched && this.spot
        ? { ...next, side: this.spot.side, dy: this.spot.dy }
        : next;
    bubble.style.setProperty("--max", `${next.max}px`);
    bubble.dataset.side = this.spot.side;
    if (fly || !camera.touched) camera.fly(next.cam);
    else camera.draw();
  }

  /** Free places for new cards that are dropped at a point of the window, one below the other. */
  placesFor(keys: ReadonlyArray<string>, point: Point): Record<string, CoordinatorMapPlace> {
    const { camera, scene } = this;
    const { goal } = scene;
    const bounds = this.elements.box.getBoundingClientRect();
    const others = [
      topOf(goal),
      ...goal.heads.map((head) => head.rect),
      ...Object.keys(goal.cards).map((id) => blockOf(goal, id)),
    ];
    const raw = camera.toWorld(point.x - GRIP.x - bounds.left, point.y - GRIP.y - bounds.top);
    let at: Point = snap(goal, "card", "", raw, SNAP / camera.z);
    const places: Record<string, CoordinatorMapPlace> = {};
    const added: Rect[] = [];
    for (const key of keys) {
      const block = { x: at.x, y: at.y, w: CARD_W, h: NEW_CARD_H };
      const off = free(block, [...others, ...added]);
      const box = { ...block, x: block.x + off.x, y: block.y + off.y };
      places[key] = { x: box.x, y: box.y, loose: true };
      added.push(box);
      at = { x: box.x, y: box.y + box.h + 20 };
    }
    if (added.length > 0) this.look(union(added));
    return places;
  }

  /** Each message is one light. The ones that come while the boxes move wait until they stand. */
  tell(messages: ReadonlyArray<MapMessage>) {
    if (messages.length === 0) return;
    this.mail.push(...messages);
    window.clearTimeout(this.mailTimer);
    this.mailTimer = window.setTimeout(() => {
      for (const message of this.mail.splice(0)) this.send(message);
    }, GLIDE_MS + 60);
  }

  private send({ node, up, ask }: MapMessage) {
    const { goal, held, open, sessions } = this.scene;
    const isChecker = goal.checkers[node] !== undefined;
    const session = sessions.find(({ key }) =>
      isChecker ? node === checkerNode(key) : node === key || node.startsWith(`${key}/`),
    );
    if (!session) return;
    const subs = goal.subs[session.key] ?? [];
    const isSub = !isChecker && node !== session.key;
    const index = session.subs.findIndex((sub) => node === `${session.key}/${sub.key}`);
    if (isSub && (index === -1 || subs.length === 0)) return;
    const low = isSub ? `${session.key}/${Math.min(index, subs.length - 1)}` : node;
    const line = held ? null : wire(goal, low);
    const at = open !== "@coord" ? open : null;
    const projectOf = (key: string) => goal.heads.find((head) => head.cards.includes(key))?.id;
    const dim =
      at === null || at === session.key
        ? null
        : node === session.key && projectOf(at) === session.projectKey
          ? "same"
          : "other";
    const onArrive = () => {
      const reader = up ? (isSub ? session.key : "@coord") : low;
      const box = this.elements.world.querySelector(`[data-n="${CSS.escape(reader)}"]`);
      if (box && !dim) ping(box, ask);
    };
    if (line === null) onArrive();
    else light(this.elements.layer, line, { up, ask, dim, pen: Number(this.pen) || 2 }, onArrive);
  }

  /** After an answer: the next question, unless the user has taken over. */
  private goOn() {
    this.camera.touched = false;
    window.clearTimeout(this.nextTimer);
    this.nextTimer = window.setTimeout(() => {
      if (this.scene.open || this.scene.held || this.camera.touched) return;
      if (!this.host.onNextQuestion()) this.showWhole();
    }, NEXT_QUESTION_MS);
  }

  /** Boxes and lines glide together when the layout changes. In the hand they follow at once. */
  private glide(isNewGoal: boolean) {
    if (!isNewGoal && this.glideFrame) return;
    this.stopGlide();
    const { goal, plan: from, ready } = this.scene;
    if (!ready || prefersReducedMotion()) return this.host.onPlan(goal);
    const start = performance.now();
    const tick = (now: number) => {
      const part = Math.min(1, Math.max(0, (now - start) / GLIDE_MS));
      this.glideFrame = part < 1 ? requestAnimationFrame(tick) : 0;
      this.host.onPlan(part === 1 ? goal : mix(from, goal, 1 - (1 - part) ** 4));
    };
    this.glideFrame = requestAnimationFrame(tick);
  }

  private stopGlide() {
    cancelAnimationFrame(this.glideFrame);
    this.glideFrame = 0;
  }

  /** The box leaves the hand, and glides from there to where it belongs. */
  private release() {
    this.host.onPlan(this.scene.plan);
    this.host.onHeld(null);
  }

  private paint(view: View) {
    const { world, bubble: bubbleOf } = this.elements;
    const { plan, open } = this.scene;
    world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
    const isFar = view.z < (world.dataset.zoom === "far" ? NEAR_ABOVE : FAR_BELOW);
    const zoom = isFar ? "far" : "near";
    if (world.dataset.zoom !== zoom) world.dataset.zoom = zoom;
    // Far away the lines get wider on the map, so they stay the same on the screen.
    const pen = Math.max(2, Math.round(16 / view.z) / 10).toFixed(1);
    if (this.pen !== pen) {
      this.pen = pen;
      world.style.setProperty("--pen", pen);
    }
    if (this.end !== this.camera.end) {
      this.end = this.camera.end;
      this.host.onEnd(this.end);
    }
    if (Object.keys(this.scene.goal.cards).length > 0) {
      this.memory.camera = { z: this.camera.z, cx: this.camera.cx, cy: this.camera.cy };
    }

    const bubble = bubbleOf();
    const box = open === null ? undefined : rectOf(plan, open);
    const { spot } = this;
    if (!bubble || !spot || !box || open === null) return;
    const width = bubble.offsetWidth;
    const height = bubble.offsetHeight;
    const head = plan.heads.find((other) => other.cards.includes(open));
    const rail = head ? Math.min(box.x, head.rect.x) : box.x;
    const x =
      spot.side === "right"
        ? (box.x + box.w) * view.z + view.x + GAP_R
        : spot.side === "left"
          ? rail * view.z + view.x - GAP_L - width
          : (box.x + box.w / 2) * view.z + view.x - width / 2;
    const y =
      spot.side === "below"
        ? (box.y + box.h) * view.z + view.y + 14
        : box.y * view.z + view.y + spot.dy;
    const tail = port(Math.min(box.h, 100)) * view.z - spot.dy;
    bubble.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
    bubble.style.setProperty("--tail", `${Math.max(20, Math.min(height - 20, tail))}px`);
  }

  private listen(
    target: HTMLElement,
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions,
  ) {
    target.addEventListener(type, listener, options);
    this.cleanups.push(() => target.removeEventListener(type, listener, options));
  }

  private hinted() {
    if (this.memory.hinted) return;
    this.memory.hinted = true;
    this.host.onHinted();
  }

  private wheel(event: WheelEvent) {
    event.preventDefault();
    closeHover();
    const { camera } = this;
    const unit = event.deltaMode === 1 ? 16 : 1;
    if (event.ctrlKey || event.metaKey) {
      const bounds = this.elements.box.getBoundingClientRect();
      const turn = Math.max(-30, Math.min(30, event.deltaY * unit));
      camera.zoom(Math.exp(-turn * 0.01), event.clientX - bounds.left, event.clientY - bounds.top);
    } else {
      const isSideways = event.shiftKey && !event.deltaX;
      camera.stop();
      camera.pan(
        -(isSideways ? event.deltaY : event.deltaX) * unit,
        -(isSideways ? 0 : event.deltaY) * unit,
        false,
      );
    }
    this.hinted();
  }

  /** The Tab key can reach a box outside the window, so the map brings it in. */
  private bringIn(event: FocusEvent) {
    const target = event.target as HTMLElement;
    const node = target.closest<HTMLElement>("[data-node]");
    if (!node || this.isQuietFocus || !target.matches(":focus-visible")) return;
    const { camera } = this;
    const bounds = this.elements.box.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    camera.reveal({
      ...camera.toWorld(rect.left - bounds.left, rect.top - bounds.top),
      w: rect.width / camera.z,
      h: rect.height / camera.z,
    });
  }

  private press(event: PointerEvent) {
    if (this.stopHand) return;
    const node = (event.target as Element).closest<HTMLElement>("[data-node]");
    const kind = node?.dataset.node;
    const id = node?.dataset.id;
    if (!node) {
      if (event.button === 0 || event.button === 1) this.pan(event);
    } else if (
      event.button === 0 &&
      id &&
      (kind === "card" || kind === "head" || kind === "coord")
    ) {
      this.grab(event, kind, id);
    }
  }

  /** Follows one pointer until it is let go. Escape puts everything back. */
  private follow(
    start: PointerEvent,
    threshold: number,
    hand: {
      readonly onStart: () => void;
      readonly onMove: (event: PointerEvent) => void;
      readonly onEnd: (how: "drop" | "cancel") => void;
      readonly onClick?: () => void;
    },
  ) {
    let isOn = false;
    const finish = (how: "drop" | "cancel") => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      this.stopHand = null;
      if (!isOn) return how === "drop" ? hand.onClick?.() : undefined;
      // The click that ends a drag opens nothing.
      const stop = (event: MouseEvent) => {
        event.stopPropagation();
        event.preventDefault();
      };
      window.addEventListener("click", stop, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", stop, true), 0);
      hand.onEnd(how);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== start.pointerId) return;
      const far = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY);
      if (!isOn && far < threshold) return;
      if (!isOn) {
        isOn = true;
        hand.onStart();
      }
      hand.onMove(event);
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId === start.pointerId) finish("drop");
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId === start.pointerId) finish("cancel");
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isOn) return;
      event.stopPropagation();
      event.preventDefault();
      finish("cancel");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    this.stopHand = () => finish("cancel");
  }

  /** Empty space moves the map. A click on it closes the bubble. */
  private pan(event: PointerEvent) {
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const { camera } = this;
    const { box } = this.elements;
    camera.stop();
    let trail = [{ x: event.clientX, y: event.clientY, at: performance.now() }];
    this.follow(event, 4, {
      onStart: () => {
        box.style.cursor = "grabbing";
        this.hinted();
      },
      onMove: ({ clientX: x, clientY: y }) => {
        const last = trail.at(-1)!;
        const at = performance.now();
        camera.pan(x - last.x, y - last.y);
        trail = [...trail.filter((point) => at - point.at < 90), { x, y, at }];
      },
      onEnd: () => {
        box.style.cursor = "";
        const first = trail[0]!;
        const last = trail.at(-1)!;
        const seconds = (performance.now() - first.at) / 1000;
        const speed = (distance: number) => (seconds > 0.01 ? distance / seconds : 0);
        camera.throwAt(speed(last.x - first.x), speed(last.y - first.y));
      },
      onClick: () => {
        this.isClickedAway = this.scene.open !== null;
        this.host.onClose();
      },
    });
  }

  /** A box moves itself, and a project takes its cards along. */
  private grab(event: PointerEvent, kind: Held["kind"], id: string) {
    const { camera, host } = this;
    const { goal } = this.scene;
    const bounds = this.elements.box.getBoundingClientRect();
    const head = kind === "head" ? goal.heads.find((other) => other.id === id) : undefined;
    const box = head?.rect ?? rectOf(goal, id);
    if (!box) return;
    const cards = head?.cards ?? [];
    let hand = { x: event.clientX, y: event.clientY };
    const from = camera.toWorld(hand.x - bounds.left, hand.y - bounds.top);
    let isFreehand = false;
    let isOut = false;
    let isOver = false;
    let frame = 0;
    let held: Held | null = null;

    const place = () => {
      const at = camera.toWorld(hand.x - bounds.left, hand.y - bounds.top);
      const raw = { x: box.x + at.x - from.x, y: box.y + at.y - from.y };
      // With the command key it stays exactly where the hand is.
      const { guides, ...to } = isFreehand
        ? { ...raw, guides: [] }
        : snap(goal, kind, id, raw, SNAP / camera.z);
      held = { kind, id, to, by: { x: to.x - box.x, y: to.y - box.y }, cards, guides };
      host.onHeld(held);
    };
    // Near the edge the map comes along, so a box can go farther than the window.
    const edge = () => {
      const pull = (value: number, low: number, high: number) => {
        const past = value < low + 36 ? low + 36 - value : Math.min(0, high - 36 - value);
        return isOut ? 0 : Math.max(-9, Math.min(9, past / 5));
      };
      const dx = pull(hand.x, bounds.left, bounds.right);
      const dy = pull(hand.y, bounds.top + 40, bounds.bottom);
      if (dx || dy) {
        camera.pan(dx, dy, false);
        place();
      }
      frame = requestAnimationFrame(edge);
    };

    this.follow(event, 6, {
      onStart: () => {
        camera.stop();
        closeHover();
        document.body.style.cursor = "grabbing";
        frame = requestAnimationFrame(edge);
      },
      onMove: (move) => {
        hand = { x: move.clientX, y: move.clientY };
        isFreehand = move.metaKey || move.ctrlKey;
        const wasOut = isOut;
        isOut = kind === "card" && hand.x < bounds.left;
        if (!isOut) {
          if (wasOut) host.onCarry(null);
          return place();
        }
        if (!wasOut) this.release();
        isOver =
          document.elementFromPoint(hand.x, hand.y)?.closest("[data-coordinator-return]") != null;
        host.onCarry({ key: id, ...hand, over: isOver });
      },
      onEnd: (how) => {
        cancelAnimationFrame(frame);
        document.body.style.cursor = "";
        quietHover();
        if (isOut) host.onCarry(null);
        if (how === "drop" && isOut && isOver) host.onTakeOff(id);
        else if (how === "drop" && !isOut && held) this.drop(held);
        if (!isOut) this.release();
      },
    });
  }

  /** It lies on no other box, and the map saves its place once. */
  private drop(held: Held) {
    const { goal, open, places } = this.scene;
    const { kind, id } = held;
    // A session can leave the map while its project is in the hand.
    const cards = held.cards.filter((card) => goal.cards[card]);
    // The user arranges the map now, so no question comes by itself.
    window.clearTimeout(this.nextTimer);
    const head = goal.heads.find((other) => other.id === id);
    const isHead = kind === "head" && head !== undefined;
    const from = isHead ? head.rect : rectOf(goal, id);
    if (!from) return;
    // The last move of the hand may not be drawn yet.
    const late = { x: held.to.x - from.x, y: held.to.y - from.y };
    const shift = (rect: Rect): Rect => ({ ...rect, x: rect.x + late.x, y: rect.y + late.y });
    const block = shift(
      isHead
        ? union([head.rect, ...cards.map((card) => blockOf(goal, card))])
        : kind === "coord"
          ? topOf(goal)
          : blockOf(goal, id),
    );
    const others = [
      ...(kind === "coord" ? [] : [topOf(goal)]),
      ...goal.heads.filter((other) => !isHead || other.id !== id).map((other) => other.rect),
      ...Object.keys(goal.cards)
        .filter((card) => card !== id && !cards.includes(card))
        .map((card) => blockOf(goal, card)),
    ];
    const off = free(block, others);
    const to = { x: held.to.x + off.x, y: held.to.y + off.y };
    if (open !== null && (kind === "coord" || id === open || cards.includes(open))) {
      this.refit = true;
    } else {
      this.look({ ...from, ...to, w: Math.min(from.w, CARD_W) });
    }
    const by = { x: held.by.x + off.x, y: held.by.y + off.y };
    this.host.onChange({ type: "place", places: placesOf({ ...held, to, by }, places) });
  }
}
