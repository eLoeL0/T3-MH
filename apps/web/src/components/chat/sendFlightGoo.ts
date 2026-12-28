import { clamp, mix, smooth } from "./sendFlightMotion";

/**
 * The goo between the composer and a message that leaves it: two metaballs in the form of round
 * boxes. With a and b the distances to the two boxes, the skin of the goo is where
 * e^(-a/s) + e^(-b/s) + 3e^(-(a+b)/s) = 1. Far apart both boxes keep their exact shape; close
 * together their skins bulge towards each other, meet, and flow into one.
 */

export interface Box {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
}
/** Top left, top right, bottom right, bottom left. */
export type Corners = readonly [number, number, number, number];
export interface RoundBox extends Box {
  readonly radii: Corners;
}
/** A point on an outline and the direction away from the shape. */
export interface SkinPoint {
  readonly x: number;
  readonly y: number;
  readonly nx: number;
  readonly ny: number;
}
type Field = (x: number, y: number) => number;

/** How far a short and a wide message stretch the goo before it tears, in px. */
const STRETCH = { short: 34, wide: 72 };
const MESSAGE_WIDTH = { short: 94, wide: 589 };
/** Part of the message's half width that the neck keeps. */
const NECK = 1.2;
const SOFT_CORNER = 11;
const FLOW_BACK_MS = 110;
const FADE_MS = 240;
/** Two flat edges let go at a distance of HOLD * s. */
const HOLD = Math.log(9);
/** How fast a torn tip turns into a dome (time constant), and how the dome differs from the tip. */
const RECOIL_MS = 6;
const DOME = { rounder: 1.7, broader: 1.45, lower: 0.6 };

const centerX = (box: Box) => (box.l + box.r) / 2;
export const insetBox = (box: RoundBox, by: number): RoundBox => {
  const [tl, tr, br, bl] = box.radii;
  const radius = (value: number) => Math.max(0.01, value - by);
  return {
    l: box.l + by,
    t: box.t + by,
    r: box.r - by,
    b: box.b - by,
    radii: [radius(tl), radius(tr), radius(br), radius(bl)],
  };
};

interface Reach {
  d: number;
  x: number;
  y: number;
}

/** Writes the distance to the box, negative inside, and the direction away from it into `out`. */
function reachOf(box: RoundBox, x: number, y: number, out: Reach) {
  const dx = x - centerX(box);
  const dy = y - (box.t + box.b) / 2;
  const [tl, tr, br, bl] = box.radii;
  const radius = dy < 0 ? (dx < 0 ? tl : tr) : dx < 0 ? bl : br;
  const sideX = dx < 0 ? -1 : 1;
  const sideY = dy < 0 ? -1 : 1;
  const qx = Math.abs(dx) - (box.r - box.l) / 2 + radius;
  const qy = Math.abs(dy) - (box.b - box.t) / 2 + radius;
  if (qx > 0 && qy > 0) {
    const length = Math.hypot(qx, qy);
    out.d = length - radius;
    out.x = (sideX * qx) / length;
    out.y = (sideY * qy) / length;
  } else if (qx > qy) {
    out.d = qx - radius;
    out.x = sideX;
    out.y = 0;
  } else {
    out.d = qy - radius;
    out.x = 0;
    out.y = sideY;
  }
}

interface Goo {
  readonly card: RoundBox;
  /** Where the bridge stands on the composer. */
  readonly foot: number;
  readonly stretch: number;
  readonly neck: number;
  readonly soft: number;
  /** How much an edge at a right angle pulls: 1 while the two are joined, 0 long after. */
  readonly side: number;
}

/** Below zero inside the goo of `card` above `base`, and near the skin about the distance to it. */
function fieldOf(base: RoundBox, { card, foot, stretch, neck, soft, side }: Goo): Field {
  const a: Reach = { d: 0, x: 0, y: 0 };
  const b: Reach = { d: 0, x: 0, y: 0 };
  const half = (card.r - card.l) / 2;
  const center = centerX(card);
  const gap = base.t - card.b;
  const least = Math.min(0.9, (soft * HOLD) / stretch);
  // The middle of the card holds longest, so a wide edge opens from its ends and keeps a neck.
  const hold = (across: number) => {
    const part = 1 - (across / neck) ** 2;
    return (part + least + Math.sqrt((part - least) ** 2 + 0.02)) / 2;
  };
  const full = stretch / HOLD / hold(0);
  return (x, y) => {
    reachOf(card, x, y, a);
    reachOf(base, x, y, b);
    const near = Math.min(a.d, b.d);
    const far = Math.max(a.d, b.d);
    const axis = gap > 1 ? mix(center, foot, smooth((y - card.b) / gap)) : center;
    // Only edges that face each other pull, so nothing swells while the card is in the composer.
    const facing = -(a.x * b.x + a.y * b.y);
    const s =
      full * hold((x - axis) / half) * (facing > 0 ? mix(side, 1, facing) : side * (1 + facing));
    if (s < 0.01) return near;
    return near - s * Math.log1p(Math.exp((near - far) / s) + 3 * Math.exp(Math.min(40, -far / s)));
  };
}

/** Walks clockwise along the skin from the point nearest to (x, y). Steps get short at bends. */
function walkSkin(
  field: Field,
  x: number,
  y: number,
  done: (point: SkinPoint, count: number) => boolean,
): SkinPoint[] {
  const probe = 0.02;
  const settle = (startX: number, startY: number): SkinPoint => {
    let px = startX;
    let py = startY;
    let gx = 0;
    let gy = 0;
    for (let round = 0; round < 6; round += 1) {
      const distance = field(px, py);
      gx = (field(px + probe, py) - field(px - probe, py)) / (2 * probe);
      gy = (field(px, py + probe) - field(px, py - probe)) / (2 * probe);
      const move = clamp(distance / Math.max(0.05, gx * gx + gy * gy), -4, 4);
      px -= move * gx;
      py -= move * gy;
      if (Math.abs(distance) < 0.004) break;
    }
    const length = Math.hypot(gx, gy) || 1;
    return { x: px, y: py, nx: gx / length, ny: gy / length };
  };
  let at = settle(x, y);
  let step = 2;
  const points = [at];
  while (points.length < 3000) {
    let next: SkinPoint;
    let turn: number;
    for (;;) {
      next = settle(at.x - at.ny * step, at.y + at.nx * step);
      turn = at.nx * next.nx + at.ny * next.ny;
      const went = Math.hypot(next.x - at.x, next.y - at.y);
      if ((turn > 0.994 && went < step * 1.5 && went > step * 0.5) || step <= 0.1) break;
      step = Math.max(0.1, step / 2);
    }
    at = next;
    points.push(at);
    if (done(at, points.length)) break;
    if (turn > 0.999) step = Math.min(step * 1.5, 9);
  }
  return points;
}

export interface SendGooInput {
  /** The message card `ms` after takeoff. */
  readonly cardAt: (ms: number) => Box;
  readonly radii: Corners;
  /** The composer, whose top edge moves while it shrinks. */
  readonly composer: { readonly l: number; readonly r: number; readonly radius: number };
  readonly edgeAt: (ms: number) => number;
  readonly durationMs: number;
  /** How far the foot of the bridge is behind the card. */
  readonly lagMs: number;
  /** False sends the message off without goo, for a composer with something on its top edge. */
  readonly sticks: boolean;
}

/** The composer's outline from its left side over the top to its right side. */
interface ComposerSkin {
  readonly outline: readonly SkinPoint[];
  /** The part that is not on its plain edge. */
  readonly lifted: readonly SkinPoint[];
}

export interface SendGooFrame {
  /** The card without goo, for the middle of its border. */
  readonly card: RoundBox;
  /** The composer, for the middle of its border. Only its top edge counts. */
  readonly base: RoundBox;
  /** What stands out of the composer, or null for its plain edge. */
  readonly foot: ComposerSkin | null;
  /** The message by itself, or null while the composer's own skin covers it. */
  readonly message: {
    /** Null is the plain card. */
    readonly outline: readonly SkinPoint[] | null;
    /** 0 is the composer's glass, 1 the bubble's color. */
    readonly solid: number;
  } | null;
}

export function planSendGoo(input: SendGooInput) {
  const { cardAt, edgeAt, durationMs, lagMs, composer, radii, sticks } = input;
  const gapAt = (ms: number) => edgeAt(ms) - cardAt(ms).b;
  const timeOfGap = (from: number, px: number) => {
    let ms = from;
    while (ms < durationMs && gapAt(ms) < px) ms += 0.25;
    return ms;
  };
  const outMs = timeOfGap(0, 0);
  const landed = cardAt(durationMs);
  const wide = clamp(
    (landed.r - landed.l - MESSAGE_WIDTH.short) / (MESSAGE_WIDTH.wide - MESSAGE_WIDTH.short),
    0,
    1,
  );
  // A message that lands close to the composer lets go on the way there.
  const limitMs = timeOfGap(
    outMs,
    Math.min(mix(STRETCH.short, STRETCH.wide, wide), Math.max(0, gapAt(durationMs) * 0.6)),
  );
  const stretch = Math.max(1, gapAt(limitMs));

  // The foot follows a moment later, so the bridge leans, by a third of its length at most.
  const footAt = (ms: number) => {
    const x = centerX(cardAt(ms));
    const most = Math.max(0, gapAt(ms)) / 3;
    return x - clamp(x - centerX(cardAt(Math.max(0, ms - lagMs))), -most, most);
  };
  const baseAt = (ms: number): RoundBox => ({
    l: composer.l + 0.5,
    r: composer.r - 0.5,
    t: edgeAt(ms) + 0.5,
    b: edgeAt(ms) + 400.5,
    radii: [composer.radius, composer.radius, 0, 0],
  });
  const bodyAt = (ms: number) => insetBox({ ...cardAt(ms), radii }, 0.5);
  const composerSkin = (base: RoundBox, goo: Goo) =>
    walkSkin(
      fieldOf(base, goo),
      base.l,
      base.t + composer.radius + 2,
      (point) => point.x > base.r - composer.radius && point.y > base.t + composer.radius,
    );
  const bridge = (ms: number, card: RoundBox, rise: number): Goo => ({
    card,
    foot: footAt(ms),
    stretch,
    neck: NECK,
    soft: SOFT_CORNER * smooth(rise / 24),
    side: 1,
  });
  const reaches = (points: readonly SkinPoint[], card: RoundBox) =>
    points.some((point) => point.y < card.t + 1);
  const joinedAt = (ms: number) => {
    const base = baseAt(ms);
    const card = bodyAt(ms);
    return reaches(composerSkin(base, bridge(ms, card, base.t - card.t)), card);
  };
  // A leaning bridge is longer than the gap and tears a little earlier. The skin itself says when.
  let tearMs = sticks ? limitMs : 0;
  if (tearMs > outMs && !joinedAt(tearMs - 0.01)) {
    tearMs = outMs;
    for (let half = (limitMs - outMs) / 2; half > 0.05; half /= 2) {
      if (joinedAt(tearMs + half)) tearMs += half;
    }
  }
  const torn = { card: bodyAt(tearMs), foot: footAt(tearMs) };

  const footOf = (base: RoundBox, goo: Goo): ComposerSkin | null => {
    const outline = composerSkin(base, goo);
    const own: Reach = { d: 0, x: 0, y: 0 };
    const isLifted = (point: SkinPoint) => {
      reachOf(base, point.x, point.y, own);
      return own.d > 0.04;
    };
    const from = outline.findIndex(isLifted);
    if (from < 0) return null;
    const lifted = outline.slice(Math.max(0, from - 1), outline.findLastIndex(isLifted) + 2);
    return { outline, lifted };
  };

  return {
    /** The card has left the composer. */
    outMs,
    tearMs,
    endMs: Math.ceil(Math.max(durationMs, tearMs + Math.max(FLOW_BACK_MS, FADE_MS))),
    /** `shiftY` moves the message, after the list moved under it. */
    frameAt: (ms: number, shiftY = 0): SendGooFrame => {
      const base = baseAt(ms);
      const at = bodyAt(ms);
      const card = { ...at, t: at.t + shiftY, b: at.b + shiftY };
      if (ms < tearMs) {
        const rise = base.t - card.t;
        const foot = rise > 0.2 ? footOf(base, bridge(ms, card, rise)) : null;
        // Never a message without its card.
        const covered = rise < 1 || (foot !== null && reaches(foot.lifted, card));
        return { card, base, foot, message: covered ? null : { outline: null, solid: 0 } };
      }

      // Two bodies. The thin tip springs back at once and turns into a broad dome, which sinks in
      // its own time. The height of the dome says how far away the other body seems.
      const since = ms - tearMs;
      const back = clamp(since / FLOW_BACK_MS, 0, 1);
      const solid = smooth(since / FADE_MS);
      const tip = Math.exp(-since / RECOIL_MS);
      const reach = stretch * mix(DOME.rounder, 1, tip);
      const lift =
        (stretch / reach) * 0.46 * mix(DOME.lower, 1, tip) * (1 - back) ** 2 * (1 + 2 * back);
      if (!sticks || lift < 0.002) {
        return { card, base, foot: null, message: { outline: null, solid } };
      }
      const grown = 9 ** lift;
      const away = (reach * Math.log((grown * (grown + 3)) / (grown - 1))) / HOLD;
      const dome = {
        stretch: reach,
        neck: NECK * mix(DOME.broader, 1, tip),
        soft: SOFT_CORNER,
        side: tip,
      };
      const height = torn.card.b - torn.card.t;
      const foot = footOf(base, {
        card: { ...torn.card, t: base.t - away - height, b: base.t - away },
        foot: torn.foot,
        ...dome,
      });
      const drift = centerX(card) - centerX(torn.card);
      const below: RoundBox = {
        ...base,
        l: base.l + drift,
        r: base.r + drift,
        t: card.b + away,
        b: card.b + away + 400,
      };
      const middle = centerX(card);
      const outline = walkSkin(
        fieldOf(below, { card, foot: torn.foot + drift, ...dome }),
        middle,
        card.t,
        (point, count) =>
          count > 8 && point.y < card.t + 1 && point.x < middle && middle - point.x < 10,
      );
      return { card, base, foot, message: { outline, solid } };
    },
  };
}
