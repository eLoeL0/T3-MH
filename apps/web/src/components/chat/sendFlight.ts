import { flushSync } from "react-dom";

import { holdServerData } from "../../rpc/atomRegistry";
import { DRAFT_HERO_TRANSITION_ANIMATION_ID } from "./draftHeroTransition";
import { createSendGlass, type ComposerGlass } from "./sendFlightGlass";
import { planSendGoo, type Box, type Corners } from "./sendFlightGoo";
import { clamp, mix, planSendFlight, SEND_FLIGHT_MS, smooth } from "./sendFlightMotion";
import type { TimelineViewport } from "./timelineViewport";

/** After a hitch the message flies on from where it was, it does not jump. */
const LONGEST_STEP_MS = 34;
/** Server data waits for the message no longer than this, however slowly it flies. */
const LONGEST_HOLD_MS = 2 * SEND_FLIGHT_MS;
/** A copy of a very long text costs more than one frame. */
const LONGEST_TEXT = 20_000;
/** The padding of a message, which stays around a text that opens on the way. */
const CARD_PADDING = 12;
const COMPARED_WORDS = 12;
const UNREAD_SELECTOR = 'button, h3, [aria-hidden="true"], .sr-only';

interface Word {
  /** From the first letter or digit on, so that `**bold**` is `bold**`. */
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

interface SendFlightInput {
  readonly overlay: HTMLElement;
  readonly readViewport: () => TimelineViewport | null;
  /** Tells the list how tall the composer is now, so that the message is measured at its place. */
  readonly publishComposerHeight: () => void;
}

export interface SendFlight {
  /** Call when the composer is empty. `showMessage` puts the message into the list. */
  readonly takeOff: (messageId: string, showMessage: () => void) => void;
}

/** The newest flight of each composer. The next message takes the composer and the list from it. */
const handOvers = new WeakMap<HTMLElement, () => void>();

const boxOf = (element: Element): Box => {
  const rect = element.getBoundingClientRect();
  return { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom };
};
const pixels = (value: string) => Number.parseFloat(value) || 0;

function firstWords(root: HTMLElement, count: number): Word[] {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, (node) =>
    node.parentElement?.closest(UNREAD_SELECTOR)
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  );
  const range = doc.createRange();
  const words: Word[] = [];
  for (let node = walker.nextNode(); node && words.length < count; node = walker.nextNode()) {
    for (const match of (node.nodeValue ?? "").matchAll(/\S+/g)) {
      const start = Math.max(0, match[0].search(/[\p{L}\p{N}]/u));
      range.setStart(node, match.index + start);
      range.setEnd(node, match.index + start + 1);
      const rect = range.getBoundingClientRect();
      words.push({ text: match[0].slice(start), x: rect.left, y: (rect.top + rect.bottom) / 2 });
      if (words.length === count) break;
    }
  }
  return words;
}

function readComposerGlass(shell: HTMLElement, host: HTMLElement): ComposerGlass {
  const pane = shell.dataset.contextRow === undefined ? shell : host;
  const style = getComputedStyle(pane, "::before");
  const filter =
    style.backdropFilter || style.getPropertyValue("-webkit-backdrop-filter") || "none";
  return {
    color: style.backgroundColor,
    filter,
    blurPx: pixels(/blur\(([^)]+)\)/.exec(filter)?.[1] ?? ""),
    line: getComputedStyle(host, "::after").borderTopColor,
  };
}

/** The space at the end of a row, below what it shows. */
const visibleBottom = (row: HTMLElement) =>
  row.getBoundingClientRect().bottom - pixels(getComputedStyle(row).paddingBottom);

/**
 * Lets a sent message rise out of the composer into its place in the list, as one object.
 * Reads the composer, so call it before the composer is emptied. Null means that the message
 * just appears: there is no text to follow, or its place is far away.
 */
export function prepareSendFlight(input: SendFlightInput): SendFlight | null {
  const { overlay, readViewport, publishComposerHeight } = input;
  const doc = overlay.ownerDocument;
  const view = doc.defaultView;
  const canvas = overlay.parentElement;
  const shell = overlay.querySelector<HTMLElement>('[data-slot="composer-shell"]');
  const host = shell?.querySelector<HTMLElement>('[data-slot="composer-host"]');
  const body = host?.querySelector<HTMLElement>('[data-chat-composer-body="true"]');
  const editor = body?.querySelector<HTMLElement>(".composer-tiptap");
  if (!view || !canvas || !shell || !host || !body || !editor || doc.hidden) return null;
  if (doc.documentElement.dataset.mobileComposerRouteTransition === "true") return null;
  const textLength = editor.textContent.trim().length;
  if (textLength === 0 || textLength > LONGEST_TEXT || body.offsetHeight === 0) return null;

  const viewport = readViewport();
  const scroller = viewport?.scrollNode;
  if (scroller) {
    const toEnd = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    if (toEnd > scroller.clientHeight) return null;
  }
  const hostBefore = boxOf(host);
  const typedBox: Box = {
    l: hostBefore.l + 1,
    t: hostBefore.t + 1,
    r: hostBefore.r - 1,
    b: body.getBoundingClientRect().bottom,
  };
  const textTop = editor.getBoundingClientRect().top;
  const typedWords = firstWords(editor, COMPARED_WORDS);
  const { color: typedColor, font: typedFont, fontSize: typedSize } = getComputedStyle(editor);
  // Of a tall text the composer shows the end, and the list folds it down to its start.
  const typedEnd = editor.scrollTop > 1 ? (editor.cloneNode(true) as HTMLElement) : null;
  const typedEndBox = editor.getBoundingClientRect();
  const typedEndScroll = editor.scrollTop;
  const scrollBefore = scroller?.scrollTop ?? 0;

  const launch = (messageId: string, release: () => void) => {
    const findBubble = () =>
      canvas.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(messageId)}"] [data-user-message-bubble]`,
      );
    const bubble = findBubble();
    if (!bubble || (scroller && !scroller.isConnected)) {
      release();
      return;
    }
    handOvers.get(overlay)?.();

    // A draft's composer moves down to the chat's edge. The message and the composer move on one
    // clock, so the flight plays that transition too.
    const dock = overlay
      .getAnimations({ subtree: true })
      .find((animation) => animation.id === DRAFT_HERO_TRANSITION_ANIMATION_ID);
    const dockEffect = dock?.effect as KeyframeEffect | null | undefined;
    if (dock) {
      dockEffect?.updateTiming({ duration: SEND_FLIGHT_MS, easing: "linear" });
      dock.pause();
      dock.currentTime = SEND_FLIGHT_MS;
    }

    const layer = doc.createElement("div");
    layer.setAttribute("aria-hidden", "true");
    layer.inert = true;
    // Above the composer overlay, which has z-20.
    layer.style.cssText =
      "position:absolute;inset:0;z-index:21;overflow:clip;contain:strict;pointer-events:none";
    canvas.append(layer);
    const origin = layer.getBoundingClientRect();
    const inLayer = (box: Box): Box => ({
      l: box.l - origin.left,
      t: box.t - origin.top,
      r: box.r - origin.left,
      b: box.b - origin.top,
    });

    const from = inLayer(typedBox);
    const before = inLayer(hostBefore);
    const after = inLayer(boxOf(host));
    const below = shell.getBoundingClientRect().bottom - host.getBoundingClientRect().bottom;
    const sticks = shell.querySelector('[data-composer-banner-surface="attached"]') === null;
    const grow = sticks ? Math.max(0, before.b - before.t - (after.b - after.t)) : 0;
    const docked = dock ? before.b - after.b : 0;

    // Where the list will have the message when it has scrolled to its end.
    const endOfList = () =>
      scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
    let scrollTop = scrollBefore;
    let toScroll = scroller ? endOfList() - scrollTop : 0;
    if (scroller && scroller.scrollTop !== scrollBefore) scroller.scrollTop = scrollBefore;
    const landed = inLayer(boxOf(bubble));
    const end: Box = { ...landed, t: landed.t - toScroll, b: landed.b - toScroll };
    const width = end.r - end.l;
    const height = end.b - end.t;
    const flight = planSendFlight({
      x: Math.max(Math.abs(from.l - end.l), Math.abs(from.r - end.r)),
      y: Math.abs(from.b - end.b),
      width,
      height,
    });

    // The first word lies on the same word in the composer, so nothing jumps on send. If the card
    // would cover the buttons below, or the word is scrolled away, it stands at the lower edge.
    const word = firstWords(bubble, 1)[0];
    const typed =
      typedWords.find((typedWord) => word && typedWord.text.startsWith(word.text)) ?? typedWords[0];
    // On a phone the composer's letters are larger than the message's.
    const textSize = getComputedStyle(bubble.querySelector(".chat-markdown") ?? bubble).fontSize;
    const typedScale = pixels(typedSize) / pixels(textSize) || 1;
    const low = from.b - end.b;
    const topOfText = textTop - origin.top - CARD_PADDING * typedScale;
    const swapsText =
      typedEnd !== null && bubble.querySelector('[data-user-message-collapsed="true"]') !== null;
    const dx =
      word && typed
        ? typed.x - origin.left - end.r + (end.r + origin.left - word.x) * typedScale
        : from.l + 16 - end.r + (width - CARD_PADDING) * typedScale;
    let dy = low;
    if (swapsText) dy = topOfText + height * typedScale - end.b;
    else if (word && typed && typed.y > textTop) {
      dy = typed.y - origin.top - end.b + (landed.b + origin.top - word.y) * typedScale;
    }
    dy = Math.min(dy, low + 24);
    // A taller text shows only its end in the composer. Its card opens on the way, so it never
    // stands on the messages above.
    const above = (topOfText - end.b - dy) / typedScale + height;
    const hiddenPx = above > 2 ? above : 0;

    // The bubble hangs on its bottom right corner, and shrinks towards that corner of the composer.
    const cornerX = from.r - end.r;
    const cornerY = from.b - end.b;
    const at = (ms: number) => {
      const step = flight.at(ms);
      return {
        ...step,
        size: step.scale * mix(1, typedScale, step.calm),
        tx: (dx - (1 - step.scale) * (dx - cornerX)) * step.x,
        ty: (dy - (1 - step.scale) * (dy - cornerY)) * step.y,
      };
    };
    const cardAt = (ms: number): Box => {
      const step = at(ms);
      const r = end.r + step.tx;
      const b = end.b + step.ty;
      return {
        r,
        b,
        l: r - width * step.size,
        t: b - (height - hiddenPx * step.calm) * step.size,
      };
    };

    const bubbleStyle = getComputedStyle(bubble);
    const radii: Corners = [
      pixels(bubbleStyle.borderTopLeftRadius),
      pixels(bubbleStyle.borderTopRightRadius),
      pixels(bubbleStyle.borderBottomRightRadius),
      pixels(bubbleStyle.borderBottomLeftRadius),
    ];
    const composerRadius = pixels(getComputedStyle(host).borderTopLeftRadius);
    const goo = planSendGoo({
      cardAt,
      radii,
      composer: { l: after.l, r: after.r, radius: composerRadius },
      edgeAt: (ms) => after.t + (docked - grow) * flight.at(ms).calm,
      durationMs: SEND_FLIGHT_MS,
      lagMs: flight.lagMs,
      sticks,
    });
    const glass = createSendGlass({
      layer,
      shell,
      host,
      glass: readComposerGlass(shell, host),
      composerRadius,
      radii,
      bubbleColor: bubbleStyle.backgroundColor,
    });

    // The copy stands in a box at whole pixels, as the bubble does in the list, so that its lines
    // are rounded the same way and nothing moves when the bubble takes over.
    const copy = doc.createElement("div");
    const words = bubble.cloneNode(true) as HTMLElement;
    const copyLeft = Math.floor(end.l);
    const copyTop = Math.floor(end.t);
    copy.style.cssText = `position:absolute;left:${copyLeft}px;top:${copyTop}px;width:${end.r - copyLeft}px;height:${end.b - copyTop}px;transform-origin:100% 100%;will-change:transform`;
    words.style.cssText = `position:absolute;right:0;bottom:0;width:${width}px;height:${height}px;max-width:none;margin:0;background:none`;
    copy.append(words);
    layer.append(copy);
    const bubbleTextColor = bubbleStyle.color;
    if (swapsText) {
      typedEnd.contentEditable = "false";
      typedEnd.style.cssText = `position:absolute;box-sizing:border-box;margin:0;left:${typedEndBox.left - origin.left}px;top:${typedEndBox.top - origin.top}px;width:${typedEndBox.width}px;height:${typedEndBox.height}px;max-height:none;font:${typedFont};color:${typedColor}`;
      layer.append(typedEnd);
      typedEnd.scrollTop = typedEndScroll;
    }

    // Older messages go up on the clock of the message. What was behind the composer goes first,
    // and all of them give way before the bounce touches them.
    const olderRows = [...canvas.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
      .map((element) => ({ element, top: boxOf(element).t - origin.top, room: 0 }))
      .filter((older) => older.top < landed.t && !older.element.contains(bubble))
      .toSorted((one, other) => other.top - one.top);
    let room = 0;
    let nextTop = landed.t;
    for (const older of olderRows) {
      room += Math.max(0, nextTop - (visibleBottom(older.element) - origin.top) - 2);
      older.room = room;
      nextTop = older.top;
    }
    const newestBottom = olderRows[0] ? visibleBottom(olderRows[0].element) - origin.top : 0;
    const covered =
      olderRows.length > 0 ? clamp(newestBottom - cardAt(0).t, 0, Math.max(0, toScroll)) : 0;
    const coveredMs = clamp(covered / 1.5, goo.outMs, SEND_FLIGHT_MS * 0.6);
    const listLeftAt = (ms: number) => {
      const { calm } = flight.at(ms);
      const part = toScroll > 0 ? covered / toScroll : 0;
      return (1 - part) * calm + part * (1 - smooth(ms / coveredMs));
    };

    // What stands around the message appears when the message has passed it.
    const fades: Animation[] = [];
    const fadeIn = (element: Element) => {
      const fade = element.animate([{ opacity: 0, offset: 0 }], {
        duration: 200,
        delay: SEND_FLIGHT_MS / 2,
        easing: "ease-out",
        fill: "backwards",
      });
      fade.pause();
      fades.push(fade);
    };
    const seenRows = new Set<Element>(olderRows.map((older) => older.element));

    let holdsComposer = true;
    let drivesList = scroller !== undefined;
    let shown = bubble;
    let shift = 0;
    let ms = 0;
    let stamp: number | null = null;
    let left = { list: 1, calm: 1 };
    let composerHeight = after.b - after.t;
    let frame = 0;
    const stopListening = viewport?.onFollowReleased(() => {
      drivesList = false;
    });

    const shapeComposer = (part: number) => {
      const extra = grow * part;
      shell.style.marginTop = extra > 0 ? `${-extra}px` : "";
      host.style.paddingTop = extra > 0 ? `${extra}px` : "";
      if (dock) dock.currentTime = (1 - part) * SEND_FLIGHT_MS;
      composerHeight = after.b - after.t + extra;
    };
    const leaveComposer = () => {
      if (!holdsComposer) return;
      holdsComposer = false;
      glass.leaveComposer();
      shapeComposer(0);
      delete host.dataset.sendFlight;
      dock?.finish();
    };
    const handOver = () => {
      leaveComposer();
      drivesList = false;
    };
    const land = () => {
      view.cancelAnimationFrame(frame);
      if (handOvers.get(overlay) === handOver) handOvers.delete(overlay);
      stopListening?.();
      leaveComposer();
      glass.remove();
      layer.remove();
      for (const fade of fades) fade.cancel();
      for (const { element } of olderRows) element.style.translate = "";
      shown.style.opacity = "";
      release();
    };

    /** False when the message has lost its place, for example after a switch to another thread. */
    const draw = () => {
      const shownRow = shown.closest<HTMLElement>("[data-message-id]");
      if (!shown.isConnected || shownRow?.dataset.messageId !== messageId) {
        shown.style.opacity = "";
        const moved = findBubble();
        if (!moved) return false;
        shown = moved;
      }
      const place = inLayer(boxOf(shown));
      for (const row of canvas.querySelectorAll("[data-timeline-row-id]")) {
        if (seenRows.has(row)) continue;
        seenRows.add(row);
        if (!row.contains(shown) && boxOf(row).t - origin.top > place.t) fadeIn(row);
      }
      // Something else changed the composer, so its drawn outline is no longer true.
      if (holdsComposer && Math.abs(host.offsetHeight - composerHeight) > 2) leaveComposer();
      if (Math.abs(place.r - end.r) > 1 || Math.abs(place.r - place.l - width) > 1) return false;
      for (const fade of fades) fade.currentTime = ms;
      const step = at(ms);
      const listLeft = listLeftAt(ms);
      let landing = place.b;
      if (scroller && drivesList) {
        const was = scroller.scrollTop;
        const goal = endOfList();
        scrollTop = goal - (goal - scrollTop) * (left.list > 0 ? listLeft / left.list : 0);
        if (Math.abs(scrollTop - was) > 0.01) scroller.scrollTop = scrollTop;
        landing += was - goal;
      }
      // The list can change under a message in the air. It takes up the difference on its way.
      const missing = landing - end.b;
      shift = missing - (missing - shift) * (left.calm > 0 ? step.calm / left.calm : 0);
      left = { list: listLeft, calm: step.calm };

      shown.style.opacity = "0";
      if (holdsComposer) {
        shapeComposer(step.calm);
        if (ms >= goo.outMs) delete host.dataset.sendFlight;
      }
      const state = goo.frameAt(ms, shift);
      glass.draw(state, after.b + docked * step.calm, below);
      copy.style.transform = `translate(${step.tx.toFixed(2)}px,${(step.ty + shift).toFixed(2)}px) scale(${step.size.toFixed(4)})`;
      copy.style.clipPath =
        hiddenPx > 0 && step.calm > 0
          ? `inset(${((hiddenPx + CARD_PADDING) * step.calm).toFixed(2)}px -9px -9px)`
          : "";
      if (swapsText) {
        const swapped = ms / goo.outMs;
        typedEnd.style.opacity = (1 - smooth(swapped / 0.6)).toFixed(3);
        typedEnd.style.transform = `translate(${(step.tx - dx).toFixed(2)}px,${(step.ty + shift - dy).toFixed(2)}px)`;
        words.style.opacity = smooth((swapped - 0.4) / 0.6).toFixed(3);
      }
      if (typedColor !== bubbleTextColor) {
        const solid = state.message?.solid ?? 0;
        words.style.color = `color-mix(in srgb,${bubbleTextColor} ${(solid * 100).toFixed(1)}%,${typedColor})`;
      }
      for (const older of olderRows) {
        const push = -step.ty - older.room;
        older.element.style.translate = push > 0 ? `0 ${(-push).toFixed(2)}px` : "";
      }
      return true;
    };
    const run = (now: number) => {
      ms += stamp === null ? 0 : Math.min(now - stamp, LONGEST_STEP_MS);
      stamp = now;
      let flying = false;
      try {
        flying = ms < goo.endMs && draw();
      } finally {
        if (flying) frame = view.requestAnimationFrame(run);
        else land();
      }
    };

    dockEffect?.setKeyframes([
      { transform: `translate3d(${before.l - after.l}px, ${docked}px, 0)` },
      { transform: "translate3d(0, 0, 0)" },
    ]);
    host.dataset.sendFlight = "";
    handOvers.set(overlay, handOver);
    for (const element of bubble.parentElement?.children ?? []) {
      if (element !== bubble) fadeIn(element);
    }
    run(view.performance.now());
    stamp = null;
  };

  const takeOff = (messageId: string, showMessage: () => void) => {
    const releaseEnd = viewport?.holdEnd();
    const releaseServerData = holdServerData(LONGEST_HOLD_MS);
    const release = () => {
      releaseEnd?.();
      releaseServerData();
    };
    flushSync(showMessage);
    flushSync(publishComposerHeight);
    // A tall message folds when its size is observed, after this task and before the next paint.
    const laidOut = new view.ResizeObserver(() => {
      laidOut.disconnect();
      launch(messageId, release);
    });
    laidOut.observe(canvas);
  };

  return { takeOff };
}
