type Rgb = readonly [number, number, number];

const hex = (value: string): Rgb => [
  Number.parseInt(value.slice(1, 3), 16),
  Number.parseInt(value.slice(3, 5), 16),
  Number.parseInt(value.slice(5, 7), 16),
];
const SIRI = {
  light: ["#0877dc", "#a83fc0", "#e0264c", "#cf7400"].map(hex),
  dark: ["#3aa5ff", "#cf73e6", "#ff5f80", "#ffab45"].map(hex),
};
const VIOLET = { light: ["#8f7cb3", "#b3a1cc"], dark: ["#b9a3e3", "#75649c"] } as const;

/** The colour `t` of the way across the reply, from 0 at its left edge to 1 at its right edge. */
function siriInk(theme: "light" | "dark", t: number): string {
  const stops = SIRI[theme];
  const at = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
  const index = Math.min(Math.floor(at), stops.length - 2);
  const [from, to] = [stops[index]!, stops[index + 1]!];
  return `rgb(${from.map((value, i) => Math.round(value + (to[i]! - value) * (at - index))).join(" ")})`;
}

// A critically damped spring with a response of 0.4 s.
const SPRING = `linear(${Array.from({ length: 33 }, (_, index) => {
  const x = (index / 32) * 8.2;
  return index === 32 ? 1 : (1 - (1 + x) * Math.exp(-x)).toFixed(4);
}).join(",")})`;

/** Words past this many arrive or leave with a plain fade, so a long reply stays smooth. */
const MAX_WAVE_WORDS = 300;
/** How far outside the window a word still moves, in pixels. */
const NEAR_SCREEN = 200;
const GHOST_FONT = ["fontFamily", "fontSize", "fontStyle", "fontWeight", "letterSpacing"] as const;
const BLOCK_TAG = /^(?:P|LI|H[1-6]|BLOCKQUOTE|DIV)$/;
const TABLE = ".chat-markdown-table-container";
const SHOWS_BOX = 'li, blockquote, [data-reply-tag="panel"], [data-markdown-alert]';

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly lines: number;
}

interface Look {
  /** Line height that puts a copy's text where the box of the original has it. */
  readonly lineHeight: string;
  readonly opacity: number;
  readonly color: string;
  readonly textShadow: string;
  readonly font: ReadonlyArray<string>;
}

interface Run {
  readonly animations: Animation[];
  readonly restore: Array<() => void>;
}

const runs = new WeakMap<HTMLElement, Run>();

/** Ends a toggle's motion at once: the reply and what is around it stand at their final place. */
export function stopReplyDetail(root: HTMLElement): void {
  const run = runs.get(root);
  if (!run) return;
  runs.delete(root);
  for (const animation of run.animations) animation.cancel();
  for (const restore of run.restore) restore();
}

function boxOf(element: Element): Box | null {
  const rects = element.getClientRects();
  const first = rects[0];
  if (!first) return null;
  const { left, top, width, height } = first;
  return { left, top, width, height, lines: rects.length };
}

/** The middle of a line stays put when its text turns from inline into an inline block. */
const middleOf = ({ top, height }: Box) => top + height / 2;

const insetsOf = (style: CSSStyleDeclaration) =>
  [
    Number.parseFloat(style.paddingTop) + Number.parseFloat(style.borderTopWidth),
    Number.parseFloat(style.paddingBottom) + Number.parseFloat(style.borderBottomWidth),
  ] as const;

function boxesOf(elements: ReadonlyArray<HTMLElement>): Map<HTMLElement, Box> {
  const boxes = new Map<HTMLElement, Box>();
  for (const element of elements) {
    const box = boxOf(element);
    if (box) boxes.set(element, box);
  }
  return boxes;
}

/** A table only one view has comes row by row; a table both views have moves in one piece. */
const holdsNewTable = (element: HTMLElement) =>
  element.closest('[data-reply-tag="more"]') !== null &&
  (element.matches(TABLE) || element.querySelector(TABLE) !== null);

/** What moves in one piece (a word, a chip, a cell), and the blocks that hold such pieces. */
function partsOf(root: HTMLElement) {
  const pieces: HTMLElement[] = [];
  const blocks: HTMLElement[] = [];
  const visit = (parent: HTMLElement) => {
    for (const element of parent.children as HTMLCollectionOf<HTMLElement>) {
      if (element.tagName === "BR" || element.hasAttribute("data-reply-joint")) continue;
      if (element.matches(TABLE) && holdsNewTable(element)) {
        blocks.push(element);
        // The last child is the copy button.
        pieces.push(...element.querySelectorAll<HTMLElement>("th, td, :scope > :last-child"));
        continue;
      }
      if (
        element.dataset.replyUnit !== undefined ||
        !(element.querySelector("[data-reply-unit]") || holdsNewTable(element))
      ) {
        pieces.push(element);
        continue;
      }
      if (BLOCK_TAG.test(element.tagName)) blocks.push(element);
      visit(element);
    }
  };
  visit(root);
  return { pieces, blocks };
}

/** Everything in the message list that moves when the reply grows: later siblings and other rows. */
function aroundOf(root: HTMLElement, scroller: Element): HTMLElement[] {
  const around: HTMLElement[] = [];
  let inRow = true;
  for (let element = root; element !== scroller; element = element.parentElement!) {
    if (!element.parentElement) break;
    const siblings = [...element.parentElement.children] as HTMLElement[];
    const from = inRow ? siblings.indexOf(element) + 1 : 0;
    for (const sibling of siblings.slice(from)) if (sibling !== element) around.push(sibling);
    if (element.hasAttribute("data-timeline-row-id")) inRow = false;
  }
  return around;
}

/** Gives each new word the colour of its place, for the tint it keeps while the reply is open. */
export function paintReplyDetail(root: HTMLElement): void {
  const { left, width } = root.getBoundingClientRect();
  const words = boxesOf([
    ...root.querySelectorAll<HTMLElement>('[data-reply-unit="fresh"], [data-reply-unit="stop"]'),
  ]);
  for (const [word, box] of words) {
    const t = (box.left - left) / width;
    word.style.setProperty(
      "--reply-ink",
      `light-dark(${siriInk("light", t)}, ${siriInk("dark", t)})`,
    );
  }
}

/** Rows of pieces that share a line, top to bottom, as the row number of each piece. */
function rowsOf(boxes: ReadonlyMap<HTMLElement, Box>) {
  // A tall piece such as a code block belongs to the row of its first line.
  const middle = ({ top, height }: Box) => top + Math.min(height, 24) / 2;
  const rows = new Map<HTMLElement, number>();
  let last = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (const [piece, box] of [...boxes].sort((a, b) => middle(a[1]) - middle(b[1]))) {
    if (middle(box) - last >= 9) {
      last = middle(box);
      count += 1;
    }
    rows.set(piece, count - 1);
  }
  return rows;
}

/**
 * Turns a mounted marked reply into its other view. `flip` must change the view before it returns.
 * Words both views share glide, old words dissolve, and new words arrive on one wave from the top.
 */
export function playReplyDetail({
  root,
  scroller,
  opening,
  reduced,
  flip,
}: {
  readonly root: HTMLElement;
  /** The message list, or the element that holds the reply where there is no list. */
  readonly scroller: HTMLElement;
  readonly opening: boolean;
  readonly reduced: boolean;
  readonly flip: () => void;
}): void {
  const view = root.ownerDocument.defaultView ?? window;
  const theme = root.closest(".dark") ? "dark" : "light";
  const isNear = ({ top, height }: Box) =>
    top < view.innerHeight + NEAR_SCREEN && top + height > -NEAR_SCREEN;
  const { pieces, blocks } = partsOf(root);

  // What is on screen now, moving parts included, so a second click turns back midway.
  const first = boxesOf(pieces);
  const firstBlocks = boxesOf(blocks);
  const firstAround = boxesOf(aroundOf(root, scroller));
  const looks = new Map<HTMLElement, Look>();
  for (const [element, box] of [...first, ...firstBlocks]) {
    if (!isNear(box)) continue;
    const style = view.getComputedStyle(element);
    const [top, bottom] = insetsOf(style);
    looks.set(element, {
      lineHeight: style.display === "inline" ? `${box.height - top - bottom}px` : style.lineHeight,
      opacity: Number(style.opacity),
      color: style.color,
      textShadow: style.textShadow,
      font: GHOST_FONT.map((property) => style[property]),
    });
  }

  stopReplyDetail(root);
  flip();

  const rootBox = root.getBoundingClientRect();
  const last = boxesOf(pieces);
  const lastBlocks = boxesOf(blocks);
  const lastAround = boxesOf(aroundOf(root, scroller));
  // Punctuation after detail stands in both views, but it leaves and arrives like a new word.
  const isStop = (piece: HTMLElement) => piece.dataset.replyUnit === "stop";
  const born = pieces.filter((piece) => {
    const box = last.get(piece);
    return box && isNear(box) && (!first.has(piece) || isStop(piece));
  });

  const run: Run = { animations: [], restore: [] };
  runs.set(root, run);
  const animate = (
    element: HTMLElement,
    frames: Keyframe[],
    { fill = "backwards", ...options }: KeyframeAnimationOptions,
  ) => run.animations.push(element.animate(frames, { fill, ...options }));
  const finish = () => {
    void Promise.allSettled(run.animations.map((animation) => animation.finished)).then(() => {
      if (runs.get(root) === run) stopReplyDetail(root);
    });
  };

  if (reduced) {
    for (const piece of born) animate(piece, [{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    finish();
    return;
  }

  const tall = new Map([...(opening ? last : first)].filter(([, box]) => isNear(box)));
  const rows = rowsOf(tall);
  // The wave spans the rows down to the last change, not what stands below it.
  const changed = [...rows].filter(([piece]) => !first.has(piece) || !last.has(piece));
  const count = Math.max(0, ...changed.map(([, row]) => row)) + 1;
  const step = Math.min(opening ? 70 : 28, (opening ? 560 : 200) / count);
  const settle = opening ? 0 : 130;
  const glide = { duration: 520, easing: SPRING };
  // A changed word leaves and arrives on one beat: both parts of a swap take the long part's place.
  const beatOf = (element: HTMLElement): number => {
    const own = rows.get(element);
    if (own !== undefined) return own * step;
    const long = element.closest('[data-reply-part="short"]')?.nextElementSibling ?? element;
    const inside = long.querySelector<HTMLElement>("[data-reply-unit]");
    return (inside ? (rows.get(inside) ?? 0) : 0) * step;
  };

  // Every read comes before the first write below, so the toggle costs one layout.
  const isInline = new Map<HTMLElement, boolean>();
  const insets = new Map<HTMLElement, readonly [top: number, bottom: number]>();
  for (const piece of pieces) {
    const box = last.get(piece) ?? first.get(piece);
    if (!box || !isNear(box)) continue;
    if (piece.dataset.replyUnit !== undefined) {
      isInline.set(piece, true);
      continue;
    }
    const style = view.getComputedStyle(piece);
    isInline.set(piece, style.display.startsWith("inline"));
    if (style.display === "inline") {
      insets.set(piece, insetsOf(style));
    }
  }
  const rest = new Map(
    born.map((piece) => {
      const { color, textShadow, borderBottomColor } = view.getComputedStyle(piece);
      return [piece, { color, textShadow, borderBottomColor }] as const;
    }),
  );
  // A table that fits does not scroll, so its scroll area need not cut off the glow of its cells.
  const unclipped = opening
    ? [
        ...root.querySelectorAll<HTMLElement>(`${TABLE} [data-slot="scroll-area-viewport"]`),
      ].flatMap((viewport) =>
        holdsNewTable(viewport) && viewport.scrollWidth <= viewport.clientWidth
          ? [viewport, viewport.parentElement!]
          : [],
      )
    : [];

  /** How far each shared block still has to travel, in page pixels. */
  const shifts = new Map<HTMLElement, number>();
  for (const [block, box] of lastBlocks) {
    const before = firstBlocks.get(block);
    if (before && (isNear(before) || isNear(box))) shifts.set(block, before.top - box.top);
  }
  const blockOf = (element: Element): HTMLElement | null => {
    let parent = element.parentElement;
    while (parent && parent !== root && !shifts.has(parent)) parent = parent.parentElement;
    return parent === root ? null : parent;
  };
  const shiftOf = (block: HTMLElement | null) => (block ? shifts.get(block)! : 0);

  const leaving = new Map<HTMLElement, { readonly box: Box; readonly plain: boolean }>();
  for (const [piece, box] of first) {
    if (!isNear(box) || (last.has(piece) && !isStop(piece))) continue;
    // A block that goes away with all of its words leaves in one piece, with its bullet or box.
    let whole = piece;
    if (!last.has(piece)) {
      let parent = piece.parentElement;
      while (parent && parent !== root) {
        if (firstBlocks.has(parent) && !lastBlocks.has(parent)) whole = parent;
        parent = parent.parentElement;
      }
    }
    if (leaving.has(whole)) continue;
    leaving.set(whole, { box: whole === piece ? box : firstBlocks.get(whole)!, plain: false });
  }

  // The list clips each row to its size, but text that leaves can stand outside the smaller row.
  for (
    let element = root.parentElement;
    element && element !== scroller;
    element = element.parentElement
  ) {
    // "content" is how a browser reports "layout style paint".
    if (!/paint|content|strict/.test(view.getComputedStyle(element).contain)) continue;
    const { style } = element;
    const { contain } = style;
    style.contain = "layout style";
    run.restore.push(() => {
      style.contain = contain;
    });
  }

  for (const { style } of unclipped) {
    const { overflow, maskImage } = style;
    Object.assign(style, { overflow: "visible", maskImage: "none" });
    run.restore.push(() => Object.assign(style, { overflow, maskImage }));
  }

  // Old words leave in a layer outside the elements React renders into, so a render can never trip
  // over it. It shows the view that was on screen before.
  const layer = root.ownerDocument.createElement("div");
  layer.className = root.className;
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  layer.dataset.replyGhosts = "";
  layer.dataset.replyDetail = opening ? "closed" : "open";
  if (root.dataset.replyStyle !== undefined) layer.dataset.replyStyle = "";
  root.after(layer);
  run.restore.push(() => layer.remove());
  const origin = layer.getBoundingClientRect();

  const slide = (element: HTMLElement, x: number, y: number, delay: number) => {
    if (Math.abs(x) <= 0.5 && Math.abs(y) <= 0.5) return;
    animate(element, [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], {
      ...glide,
      delay,
    });
  };
  /** Lets one-line inline text take a transform. Text over two lines keeps its shape instead. */
  const lift = (piece: HTMLElement): boolean => {
    if (!isInline.get(piece)) return true;
    if (last.get(piece)?.lines !== 1) return false;
    if (!piece.style.display) {
      // Padding of inline text does not make its line taller, but padding of an inline block does.
      const [top, bottom] = insets.get(piece) ?? [0, 0];
      Object.assign(piece.style, {
        display: "inline-block",
        marginTop: `${-top}px`,
        marginBottom: `${-bottom}px`,
      });
      run.restore.push(() => {
        for (const property of ["display", "margin-top", "margin-bottom"]) {
          piece.style.removeProperty(property);
        }
      });
    }
    return true;
  };

  for (const [block, shift] of shifts) slide(block, 0, shift - shiftOf(blockOf(block)), settle);
  for (const [piece, box] of last) {
    const before = first.get(piece);
    if (!before || isStop(piece) || !(isNear(before) || isNear(box))) continue;
    const x = before.left - box.left;
    if (!isInline.get(piece)) {
      slide(piece, x, before.top - box.top - shiftOf(blockOf(piece)), settle);
      continue;
    }
    const y = middleOf(before) - middleOf(box) - shiftOf(blockOf(piece));
    const delay = beatOf(piece) + settle;
    if (Math.abs(y) > 4) {
      // The word is on another line now: it fades over instead of crossing the text.
      if (isNear(before)) leaving.set(piece, { box: before, plain: true });
      animate(piece, [{ opacity: 0 }, { opacity: 1 }], {
        duration: 300,
        delay: delay + 120,
        easing: "ease-out",
      });
    } else if ((Math.abs(x) > 0.5 || Math.abs(y) > 0.5) && lift(piece)) slide(piece, x, y, delay);
  }

  const known = [...lastAround].filter(([element]) => firstAround.has(element));
  for (const [element, box] of lastAround) {
    // A row the list only now mounted moves like its nearest neighbour.
    const twin = known.reduce<(typeof known)[number] | undefined>(
      (nearest, entry) =>
        nearest && Math.abs(nearest[1].top - box.top) <= Math.abs(entry[1].top - box.top)
          ? nearest
          : entry,
      undefined,
    );
    const shift = twin ? firstAround.get(twin[0])!.top - twin[1].top : 0;
    if (isNear(box) || isNear({ ...box, top: box.top + shift })) slide(element, 0, shift, settle);
  }

  const riders = new Map<HTMLElement | null, HTMLElement>();
  let ghosts = 0;
  let tinted = 0;
  for (const [element, { box, plain }] of leaving) {
    if (box.lines > 1 && isInline.get(element)) continue;
    ghosts += 1;
    if (ghosts > MAX_WAVE_WORDS) break;
    const block = blockOf(element);
    let rider = riders.get(block);
    if (!rider) {
      rider = root.ownerDocument.createElement("div");
      layer.append(rider);
      riders.set(block, rider);
      const shift = shiftOf(block);
      if (Math.abs(shift) > 0.5) {
        animate(rider, [{ transform: "none" }, { transform: `translateY(${-shift}px)` }], {
          ...glide,
          delay: settle,
          fill: "both",
        });
      }
    }
    const look = looks.get(element)!;
    const ghost = element.cloneNode(true) as HTMLElement;
    GHOST_FONT.forEach((property, index) => {
      ghost.style[property] = look.font[index]!;
    });
    Object.assign(ghost.style, {
      position: "absolute",
      lineHeight: look.lineHeight,
      display: element.tagName === "LI" ? "list-item" : "",
      boxSizing: "border-box",
      margin: "0",
      left: `${box.left - origin.left}px`,
      top: `${box.top - origin.top}px`,
      width: isInline.has(element) && isInline.get(element) ? "max-content" : `${box.width}px`,
      color: look.color,
      textShadow: look.textShadow,
    });
    const list = element.tagName === "LI" ? element.parentElement : null;
    if (list) {
      // Only a list item inside a list draws its bullet or number.
      const shell = list.cloneNode(false) as HTMLElement;
      Object.assign(shell.style, { margin: "0", padding: "0" });
      if (list instanceof view.HTMLOListElement) {
        (ghost as HTMLLIElement).value = list.start + [...list.children].indexOf(element);
      }
      shell.append(ghost);
      rider.append(shell);
    } else rider.append(ghost);
    const { opacity } = look;
    const [violet, faded] = VIOLET[theme];
    const timing = {
      duration: plain ? 140 : block ? 250 : 170,
      delay: block ? beatOf(element) : 0,
      easing: "linear",
      fill: "both",
    } as const;
    if (plain) {
      animate(ghost, [{ opacity }, { opacity: 0 }], timing);
      continue;
    }
    animate(
      ghost,
      [
        { opacity, color: look.color, transform: "none", filter: "blur(0)" },
        {
          opacity: Math.min(opacity, 0.9),
          color: violet,
          transform: "translateY(1px)",
          filter: "blur(0)",
          offset: 0.4,
        },
        { opacity: 0, color: faded, transform: "translateY(5px)", filter: "blur(3px)" },
      ],
      timing,
    );
    // Words inside a whole block have a color of their own, so each one turns violet too.
    for (const word of ghost.querySelectorAll<HTMLElement>("[data-reply-unit], code, th")) {
      tinted += 1;
      if (tinted > MAX_WAVE_WORDS) break;
      animate(word, [{ color: violet, offset: 0.4 }, { color: faded }], timing);
    }
  }

  const glow = (ink: string, alpha: number) =>
    `0 0 ${theme === "dark" ? 18 : 14}px ${ink.replace(")", ` / ${alpha})`)}`;
  for (const [index, piece] of born.entries()) {
    const box = last.get(piece)!;
    const isCell = piece.tagName === "TD" || piece.tagName === "TH";
    const t = (box.left + (isCell ? box.width / 2 : 0) - rootBox.left) / rootBox.width;
    // The header's cells share one band of colour, so they arrive together.
    const delay = beatOf(piece) + 120 + (piece.tagName === "TH" ? 0 : t * 90);
    if (index >= MAX_WAVE_WORDS) {
      animate(piece, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay });
      continue;
    }
    lift(piece);
    const enter =
      piece.tagName === "TH"
        ? { opacity: 0, transform: "none", filter: "blur(0)" }
        : { opacity: 0, transform: "translateY(7px)", filter: "blur(5px)" };
    const stand = { opacity: 1, transform: "none", filter: "blur(0)" };
    const easing = "cubic-bezier(.2,.6,.3,1)";
    if (piece.dataset.replyUnit === undefined && piece.tagName !== "CODE" && !isCell) {
      animate(piece, [{ ...enter, easing }, stand], { duration: 344, delay });
      continue;
    }
    const { color, textShadow, borderBottomColor } = rest.get(piece)!;
    // The table draws the lines, not the cell, so a line has to fade in on its own.
    if (isCell) {
      animate(piece, [{ borderBottomColor: "transparent" }, { borderBottomColor }], {
        duration: 400,
        delay,
        easing: "ease-out",
      });
    }
    const ink = siriInk(theme, t);
    animate(
      piece,
      [
        { ...enter, color: ink, textShadow: glow(ink, 0.9), easing },
        {
          ...stand,
          color: ink,
          textShadow: glow(ink, theme === "dark" ? 0.85 : 0.5),
          offset: 0.42,
          easing: "ease-in-out",
        },
        {
          ...stand,
          color,
          textShadow: textShadow === "none" ? "0 0 11px transparent" : textShadow,
        },
      ],
      { duration: 820, delay },
    );
  }
  for (const [block, box] of lastBlocks) {
    if (firstBlocks.has(block) || !isNear(box) || !block.matches(SHOWS_BOX)) continue;
    animate(block, [{ opacity: 0 }, { opacity: 1 }], {
      duration: 200,
      delay: beatOf(block) + 120,
    });
  }
  finish();
}
