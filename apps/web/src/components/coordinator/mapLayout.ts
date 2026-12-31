import type { CoordinatorMapPlace } from "@t3tools/contracts/coordinatorMap";

// Everything here is in map units. The camera turns them into pixels.
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface View extends Point {
  readonly z: number;
}
export interface LayoutSession {
  readonly id: string;
  readonly project: string;
  readonly subs: number;
  /** Rows for its local sites. */
  readonly sites: number;
}
export interface Head {
  readonly id: string;
  readonly rect: Rect;
  readonly cards: ReadonlyArray<string>;
}
export interface Plan {
  readonly coord: Rect;
  readonly heads: ReadonlyArray<Head>;
  readonly cards: Readonly<Record<string, Rect>>;
  /** The last one is the "3 more" pill, if there are more than MOST. */
  readonly subs: Readonly<Record<string, ReadonlyArray<Rect>>>;
  /** Local sites, under the sub-agents. */
  readonly sites: Readonly<Record<string, ReadonlyArray<Rect>>>;
  /** The checkers beside the coordinator, by their node. */
  readonly checkers: Readonly<Record<string, Rect>>;
  readonly box: Rect;
}

export const CARD_W = 280;
/** The rail of a project runs through the middle of its icon. */
export const RAIL = 21;
const CARD_H = 88;
const INDENT = 48;
const COLUMN_W = INDENT + CARD_W;
const COLUMN_GAP = 64;
const TRUNK = 96;
const HEAD_H = 38;
/** The part of a project's row that its icon and name fill. */
const CHIP_W = 150;
const FIRST = 26;
const GAP = 44;
/** A dropped box keeps 20 from the others. Closer than this, a card must go around it. */
const CLOSE = 16;
/** So many cards stand below each other. The next one starts a new column. */
const COLUMN_CARDS = 7;
const SUB_H = 30;
const SUB_X = 40;
const SUB_TOP = 16;
const SUB_GAP = 10;
const COORD_W = 264;
const COORD_H = 60;
const CHECKER_X = 48;
const CHECKER_W = 240;
/** More sub-agents than this fold, so the cards below stay near. */
export const MOST = 4;
/** How many sub-agents a card shows. */
export const shownOf = (count: number, wide: boolean) => (count <= MOST || wide ? count : MOST - 1);

export function union(list: ReadonlyArray<Rect>): Rect {
  const x = Math.min(...list.map((rect) => rect.x));
  const y = Math.min(...list.map((rect) => rect.y));
  return {
    x,
    y,
    w: Math.max(...list.map((rect) => rect.x + rect.w)) - x,
    h: Math.max(...list.map((rect) => rect.y + rect.h)) - y,
  };
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

const withBox = (plan: Omit<Plan, "box">): Plan => ({
  ...plan,
  box: union([
    plan.coord,
    ...plan.heads.map((head) => head.rect),
    ...Object.values(plan.cards),
    ...Object.values(plan.subs).flat(),
    ...Object.values(plan.sites).flat(),
    ...Object.values(plan.checkers),
  ]),
});

/** The node of the checker that looks at the work of a session. */
export const checkerNode = (session: string) => `@checker/${session}`;

/** The coordinator with its checkers. */
export const topOf = (plan: Plan) => union([plan.coord, ...Object.values(plan.checkers)]);

/** The box of a card or of the coordinator. */
export const rectOf = (plan: Plan, id: string): Rect | undefined =>
  id === "@coord" ? plan.coord : plan.cards[id];

/** A card with everything that hangs below it. */
export const blockOf = (plan: Plan, id: string) =>
  union([plan.cards[id]!, ...(plan.subs[id] ?? []), ...(plan.sites[id] ?? [])]);

export function layout(
  sessions: ReadonlyArray<LayoutSession>,
  heights: Readonly<Record<string, number>>,
  places: Readonly<Record<string, CoordinatorMapPlace>>,
  wide: Readonly<Record<string, boolean>>,
  checkerNodes: ReadonlyArray<string>,
): Plan {
  const projects = new Map<string, LayoutSession[]>();
  for (const session of sessions) {
    const list = projects.get(session.project);
    if (list) list.push(session);
    else projects.set(session.project, [session]);
  }
  const heightOf = (session: LayoutSession) => heights[session.id] ?? CARD_H;
  const pillsOf = ({ id, subs }: LayoutSession) =>
    subs > MOST ? shownOf(subs, wide[id] ?? false) + 1 : subs;
  /** A card with everything that hangs below it. */
  const blockAt = (session: LayoutSession, at: Point): Rect => {
    const rows = pillsOf(session) + session.sites;
    const below = rows > 0 ? SUB_TOP + rows * (SUB_H + SUB_GAP) - SUB_GAP : 0;
    return { x: at.x, y: at.y, w: CARD_W, h: heightOf(session) + below };
  };

  /** What the user moved. The other boxes go around it. */
  const moved: Array<{ project: string; id?: string; rect: Rect }> = sessions.flatMap((session) => {
    const own = places[session.id];
    return own ? [{ project: session.project, id: session.id, rect: blockAt(session, own) }] : [];
  });
  const coordAt = places["@coord"];
  if (coordAt) {
    const rect = { x: coordAt.x, y: coordAt.y, w: COORD_W, h: COORD_H };
    moved.push({ project: "@coord", rect });
  }
  const isFree = (rect: Rect, project: string) =>
    !moved.some((other) => other.project !== project && overlaps(rect, other.rect));

  const slots = new Map<string, Point>();
  /** Puts the cards of a project below it, and returns how many columns they need. */
  const fill = (id: string, list: ReadonlyArray<LayoutSession>, at: Point) => {
    let column = 0;
    let row = 0;
    let down = 0;
    for (const session of list) {
      // A moved card keeps its old place free, so the others stay where they are.
      // A card dropped in from the list never had one.
      if (places[session.id]?.loose) continue;
      const slot = () => ({
        x: at.x + INDENT + column * COLUMN_W,
        y: at.y + HEAD_H + FIRST + down,
      });
      while (true) {
        const rect = blockAt(session, slot());
        if (row === COLUMN_CARDS || !isFree(rect, id)) {
          column += 1;
          row = 0;
          down = 0;
          continue;
        }
        const tall = { ...rect, y: rect.y - CLOSE, h: rect.h + 2 * CLOSE };
        const hit = moved.find(
          (other) => other.project === id && other.id !== session.id && overlaps(tall, other.rect),
        );
        if (!hit) break;
        down += hit.rect.y + hit.rect.h + GAP - rect.y;
      }
      slots.set(session.id, slot());
      row += 1;
      down += blockAt(session, slot()).h + GAP;
    }
    return column + 1;
  };

  const columns = new Map<string, number>();
  for (const [id, list] of projects) {
    const own = places[`project:${id}`];
    if (!own) continue;
    columns.set(id, fill(id, list, own));
    const below = list.flatMap((session) =>
      places[session.id] ? [] : [blockAt(session, slots.get(session.id)!)],
    );
    for (const rect of [{ x: own.x, y: own.y, w: COLUMN_W, h: HEAD_H }, ...below]) {
      moved.push({ project: id, rect });
    }
  }

  const heads: Head[] = [];
  let left = 0;
  let last = 0;
  for (const [id, list] of projects) {
    last = left;
    const own = places[`project:${id}`];
    let at: Point = own ?? { x: left, y: COORD_H + TRUNK };
    if (!own) {
      const isTaken = ({ x, y }: Point) =>
        !isFree({ x, y, w: COLUMN_W, h: HEAD_H }, id) ||
        !isFree({ x: x + INDENT, y: y + HEAD_H + FIRST, w: CARD_W, h: CARD_H }, id);
      while (isTaken(at)) at = { x: at.x + COLUMN_W + COLUMN_GAP, y: at.y };
      left = at.x;
      columns.set(id, fill(id, list, at));
    }
    // A moved project keeps its old place free too.
    left += columns.get(id)! * COLUMN_W + COLUMN_GAP;
    heads.push({
      id,
      rect: { x: at.x, y: at.y, w: COLUMN_W, h: HEAD_H },
      cards: list.map((session) => session.id),
    });
  }

  const cards: Record<string, Rect> = {};
  const subs: Record<string, ReadonlyArray<Rect>> = {};
  const sites: Record<string, ReadonlyArray<Rect>> = {};
  for (const session of [...projects.values()].flat()) {
    const at = places[session.id] ?? slots.get(session.id)!;
    const card = { x: at.x, y: at.y, w: CARD_W, h: heightOf(session) };
    const pills = pillsOf(session);
    const rows = Array.from({ length: pills + session.sites }, (_, row) => ({
      x: card.x + SUB_X,
      y: card.y + card.h + SUB_TOP + row * (SUB_H + SUB_GAP),
      w: CARD_W - SUB_X,
      h: SUB_H,
    }));
    cards[session.id] = card;
    subs[session.id] = rows.slice(0, pills);
    sites[session.id] = rows.slice(pills);
  }
  const middle = { x: last / 2 + RAIL - COORD_W / 2, y: 0, w: COORD_W, h: COORD_H };
  const off = coordAt
    ? { x: coordAt.x - middle.x, y: coordAt.y }
    : free(middle, [
        ...heads.map((head) => head.rect),
        ...Object.values(cards),
        ...Object.values(subs).flat(),
        ...Object.values(sites).flat(),
      ]);
  const coord = { ...middle, x: middle.x + off.x, y: off.y };
  // In the middle of its side, but never so low that they stand in the way of the lines below.
  const tall = checkerNodes.length * (SUB_H + SUB_GAP) - SUB_GAP;
  const top = coord.y + Math.min((COORD_H - tall) / 2, COORD_H + 4 - tall);
  const checkers = Object.fromEntries(
    checkerNodes.map((node, row) => [
      node,
      {
        x: coord.x + COORD_W + CHECKER_X,
        y: top + row * (SUB_H + SUB_GAP),
        w: CHECKER_W,
        h: SUB_H,
      },
    ]),
  );
  return withBox({ coord, heads, cards, subs, sites, checkers });
}

/** The plan with one box in the hand, and with all that hangs on it. The others stay. */
export function inHand(plan: Plan, kind: "card" | "head" | "coord", id: string, to: Point): Plan {
  const head = kind === "head" ? plan.heads.find((other) => other.id === id) : undefined;
  const from = head?.rect ?? rectOf(plan, id);
  if (!from) return plan;
  const shift = (rect: Rect): Rect => ({
    ...rect,
    x: rect.x + to.x - from.x,
    y: rect.y + to.y - from.y,
  });
  if (kind === "coord") {
    return withBox({
      ...plan,
      coord: shift(plan.coord),
      checkers: Object.fromEntries(
        Object.entries(plan.checkers).map(([node, rect]) => [node, shift(rect)]),
      ),
    });
  }
  const along = head?.cards ?? [id];
  const rows = (all: Plan["subs"]) => ({
    ...all,
    ...Object.fromEntries(along.map((card) => [card, (all[card] ?? []).map(shift)])),
  });
  return withBox({
    ...plan,
    heads: plan.heads.map((other) =>
      other === head ? { ...head, rect: shift(head.rect) } : other,
    ),
    cards: {
      ...plan.cards,
      ...Object.fromEntries(along.map((card) => [card, shift(plan.cards[card]!)])),
    },
    subs: rows(plan.subs),
    sites: rows(plan.sites),
  });
}

/** The plan at part `t` of the way from one plan to the next. */
export function mix(from: Plan, to: Plan, t: number): Plan {
  const between = (a: Rect | undefined, b: Rect): Rect =>
    a ? { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, w: b.w, h: b.h } : b;
  const rows = (a: Plan["subs"], b: Plan["subs"]) =>
    Object.fromEntries(
      Object.entries(b).map(([id, list]) => [
        id,
        list.map((rect, index) => between(a[id]?.[index], rect)),
      ]),
    );
  return {
    coord: between(from.coord, to.coord),
    heads: to.heads.map((head) => ({
      ...head,
      rect: between(from.heads.find((other) => other.id === head.id)?.rect, head.rect),
    })),
    cards: Object.fromEntries(
      Object.entries(to.cards).map(([id, rect]) => [id, between(from.cards[id], rect)]),
    ),
    subs: rows(from.subs, to.subs),
    sites: rows(from.sites, to.sites),
    checkers: Object.fromEntries(
      Object.entries(to.checkers).map(([node, rect]) => [node, between(from.checkers[node], rect)]),
    ),
    box: to.box,
  };
}

/** How far a dropped block must move, by the shortest way, so that it lies on no other box. */
export function free(block: Rect, others: ReadonlyArray<Rect>, gap = 20): Point {
  let { x, y } = block;
  // After four rounds it only goes right and down. So two neighbours cannot throw it back and
  // forth, and each box is passed once at most.
  for (let round = 0; round < 4 + others.length; round++) {
    const hit = others.find(
      (other) =>
        x < other.x + other.w + gap &&
        x + block.w + gap > other.x &&
        y < other.y + other.h + gap &&
        y + block.h + gap > other.y,
    );
    if (!hit) break;
    const right = { x: hit.x + hit.w + gap, y };
    const down = { x, y: hit.y + hit.h + gap };
    const left = { x: hit.x - gap - block.w, y };
    const up = { x, y: hit.y - gap - block.h };
    const far = (to: Point) => Math.hypot(to.x - x, to.y - y);
    const [nearest] = (round < 4 ? [left, right, up, down] : [right, down]).sort(
      (a, b) => far(a) - far(b),
    );
    ({ x, y } = nearest!);
  }
  return { x: x - block.x, y: y - block.y };
}

/** A thin line that shows what a box in the hand is in line with. */
export type Guide = Rect;

interface Fit {
  readonly at: number;
  /** Without it the box only takes the usual space, so there is no guide to show. */
  readonly to?: Rect;
  /** Where the shared edge is, measured from the box in the hand. */
  readonly edge?: number;
}

const laneStep = (count: number) => Math.min(14, 56 / Math.max(1, count - 1));
/** Where the line of project `index` of `count` leaves the coordinator, measured from its middle. */
const laneExit = (index: number, count: number) => (index - (count - 1) / 2) * laneStep(count);

function closest(fits: ReadonlyArray<Fit>, value: number, near: number): Fit | null {
  let found: Fit | null = null;
  for (const fit of fits) {
    const off = Math.abs(fit.at - value);
    if (off < near && (!found || off < Math.abs(found.at - value) - 0.5)) found = fit;
  }
  return found;
}

/**
 * A box in the hand jumps the last few pixels, so it stands in line with the others or its line to
 * the coordinator is straight. `raw` is where the hand holds it, `near` how close is close enough.
 */
export function snap(
  plan: Plan,
  kind: "card" | "head" | "coord",
  id: string,
  raw: Point,
  near: number,
): Point & { readonly guides: ReadonlyArray<Guide> } {
  const { coord, heads } = plan;
  const xs: Fit[] = [];
  const ys: Fit[] = [];
  let size: Pick<Rect, "w" | "h">;
  if (kind === "head") {
    size = { w: CHIP_W, h: HEAD_H };
    const others = heads.filter((head) => head.id !== id);
    for (let index = 0; index <= others.length; index++) {
      const x = coord.x + coord.w / 2 + laneExit(index, others.length + 1) - RAIL;
      // The place in the row must stay the one that this line belongs to.
      if (raw.y > coord.y + coord.h && others.filter((head) => head.rect.x < x).length === index) {
        xs.push({ at: x, to: coord, edge: RAIL });
      }
    }
    for (const { rect } of others) {
      xs.push(
        { at: rect.x, to: rect, edge: RAIL },
        { at: rect.x + COLUMN_W + COLUMN_GAP },
        { at: rect.x - COLUMN_W - COLUMN_GAP },
      );
      ys.push({ at: rect.y, to: rect, edge: HEAD_H / 2 });
    }
  } else if (kind === "card") {
    size = plan.cards[id] ?? { w: CARD_W, h: CARD_H };
    const tall = plan.cards[id] ? blockOf(plan, id).h : size.h;
    for (const head of heads) xs.push({ at: head.rect.x + INDENT, to: head.rect, edge: 0 });
    for (const [other, rect] of Object.entries(plan.cards)) {
      if (other === id) continue;
      xs.push({ at: rect.x, to: rect, edge: 0 });
      ys.push(
        { at: rect.y, to: rect, edge: 0 },
        { at: rect.y + (rect.h - size.h) / 2, to: rect, edge: size.h / 2 },
      );
      // The usual space above and below, if it stands in the same column.
      if (Math.abs(rect.x - raw.x) < CARD_W / 2) {
        const block = blockOf(plan, other);
        ys.push({ at: block.y + block.h + GAP }, { at: rect.y - GAP - tall });
      }
    }
  } else {
    size = coord;
    const row = [...heads].sort((a, b) => a.rect.x - b.rect.x);
    for (const [index, { rect }] of row.entries()) {
      const edge = COORD_W / 2 + laneExit(index, row.length);
      xs.push({ at: rect.x + RAIL - edge, to: rect, edge });
      ys.push({ at: rect.y - TRUNK - COORD_H });
    }
    if (row.length > 1) {
      const all = union(row.map((head) => ({ ...head.rect, w: RAIL * 2 })));
      xs.push({ at: all.x + all.w / 2 - COORD_W / 2, to: all, edge: COORD_W / 2 });
    }
  }
  const fitX = closest(xs, raw.x, near);
  const fitY = closest(ys, raw.y, near);
  const at = { x: fitX?.at ?? raw.x, y: fitY?.at ?? raw.y, w: size.w, h: size.h };
  const guides: Guide[] = [];
  if (fitX?.to) {
    const span = union([at, fitX.to]);
    guides.push({ x: at.x + (fitX.edge ?? 0), y: span.y, w: 0, h: span.h });
  }
  if (fitY?.to) {
    const span = union([at, fitY.to]);
    guides.push({ x: span.x, y: at.y + (fitY.edge ?? 0), w: span.w, h: 0 });
  }
  return { x: at.x, y: at.y, guides };
}

type Dot = readonly [number, number];
type Way = ReadonlyArray<Dot>;
const tenth = (value: number) => Math.round(value * 10) / 10;
/** Every line meets its box in the middle of the side. */
export const port = (height: number) => height / 2;
const FAN = 28;
const BEND = 20;
const NEAR = 22;
const CLEAR = 18;

/** Straight pieces with round corners: real quarter circles. */
function draw(way: Way, radius: number | ReadonlyArray<number> = 16): string {
  const length = (index: number) =>
    Math.hypot(way[index + 1]![0] - way[index]![0], way[index + 1]![1] - way[index]![1]);
  let line = `M${tenth(way[0]![0])} ${tenth(way[0]![1])}`;
  for (let i = 1; i < way.length - 1; i++) {
    const [x, y] = way[i]!;
    const before = way[i - 1]!;
    const after = way[i + 1]!;
    const lengthIn = length(i - 1);
    const lengthOut = length(i);
    const r = Math.min(
      typeof radius === "number" ? radius : (radius[i - 1] ?? BEND),
      i === 1 ? lengthIn : lengthIn / 2,
      i === way.length - 2 ? lengthOut : lengthOut / 2,
    );
    if (r < 0.5) {
      line += `L${tenth(x)} ${tenth(y)}`;
      continue;
    }
    const inX = (x - before[0]) / lengthIn;
    const inY = (y - before[1]) / lengthIn;
    const outX = (after[0] - x) / lengthOut;
    const outY = (after[1] - y) / lengthOut;
    const sweep = inX * outY - inY * outX > 0 ? 1 : 0;
    line += `L${tenth(x - inX * r)} ${tenth(y - inY * r)}`;
    line += `A${tenth(r)} ${tenth(r)} 0 0 ${sweep} ${tenth(x + outX * r)} ${tenth(y + outY * r)}`;
  }
  const end = way.at(-1)!;
  return `${line}L${tenth(end[0])} ${tenth(end[1])}`;
}

/** How many boxes a way runs behind. */
function cuts(way: Way, boxes: ReadonlyArray<Rect>, air = 5): number {
  let count = 0;
  for (const box of boxes) {
    for (let index = 1; index < way.length; index++) {
      const [fromX, fromY] = way[index - 1]!;
      const [x, y] = way[index]!;
      if (
        Math.max(fromX, x) > box.x - air &&
        Math.min(fromX, x) < box.x + box.w + air &&
        Math.max(fromY, y) > box.y - air &&
        Math.min(fromY, y) < box.y + box.h + air
      ) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

interface Rail {
  readonly project: string;
  readonly x: number;
  readonly from: number;
  readonly to: number;
}

/** Pieces that run down along the line of another project. They would look like one line. */
const twins = (way: Way, rails: ReadonlyArray<Rail>) =>
  rails.filter((rail) =>
    way.slice(1).some(([x, y], index) => {
      const [fromX, fromY] = way[index]!;
      const shared =
        Math.min(rail.to, Math.max(y, fromY)) - Math.max(rail.from, Math.min(y, fromY));
      return x === fromX && Math.abs(x - rail.x) < 14 && shared > 16;
    }),
  ).length;

/** The column of its project that a card stands in, or -1. */
function columnOf(head: Head, card: Rect, near: number): number {
  const off = card.x - head.rect.x - INDENT;
  const column = Math.round(off / COLUMN_W);
  return Math.abs(off - column * COLUMN_W) < near ? column : -1;
}

const allRails = new WeakMap<Plan, ReadonlyArray<Rail>>();

/** The lines down each column of the other projects. */
function railsOf(plan: Plan, exceptProject: string): ReadonlyArray<Rail> {
  let rails = allRails.get(plan);
  if (!rails) allRails.set(plan, (rails = plan.heads.flatMap((head) => findRails(plan, head))));
  return rails.filter((rail) => rail.project !== exceptProject);
}

function findRails(plan: Plan, head: Head): Rail[] {
  const x = head.rect.x + RAIL;
  const end = head.rect.y + head.rect.h;
  const low = plan.coord.y + plan.coord.h + FAN + 40;
  const ends = new Map([[0, end]]);
  for (const id of head.cards) {
    const card = plan.cards[id]!;
    const column = card.y > end ? columnOf(head, card, 40) : -1;
    if (column >= 0) {
      ends.set(column, Math.max(ends.get(column) ?? end, card.y + port(card.h)));
    }
  }
  // Its own line comes straight down to it, unless something stands above it.
  const above: Way = [
    [x, low],
    [x, head.rect.y],
  ];
  const own = new Set(head.cards);
  const others = [
    ...plan.heads.filter((other) => other !== head).map(chipOf),
    ...Object.entries(plan.cards).flatMap(([id, card]) => (own.has(id) ? [] : [card])),
  ];
  const top = head.rect.y > low && cuts(above, others) === 0 ? low : head.rect.y;
  return [...ends].map(([column, to]) => ({
    project: head.id,
    x: x + column * COLUMN_W,
    from: column === 0 ? top : end,
    to,
  }));
}

/** The length of a way, where each corner costs as much as 24 units. */
const costOfLength = (way: Way) =>
  way
    .slice(1)
    .reduce(
      (sum, [x, y], index) => sum + Math.abs(x - way[index]![0]) + Math.abs(y - way[index]![1]),
      way.length * 24,
    );

interface Search {
  readonly others: ReadonlyArray<Rect>;
  readonly rails: ReadonlyArray<Rail>;
  readonly from: Rect;
  readonly to: Rect;
  /** Where a line of this kind normally meets its box. */
  readonly entry: "top" | "side";
}

/**
 * The way behind the fewest boxes wins, then the one with air around it and the usual entry, then
 * the shortest. A session stays on the rail of its project as long as it can. A way never runs
 * through the boxes at its own two ends.
 */
function best(ways: ReadonlyArray<Way>, { others, rails, from, to, entry }: Search) {
  let found: { way: Way; hidden: number; cost: number } | null = null;
  const isBeaten = (cost: number) => found !== null && cost >= found.cost;
  for (const way of ways) {
    const fromTop = way.at(-1)![0] === way.at(-2)![0];
    const entryCost = fromTop === (entry === "top") ? 0 : fromTop ? 40 : 80;
    // The map asks for this many times a frame while a box moves, so the cheap part comes first.
    let cost =
      entryCost + costOfLength(way) - (entry === "side" ? (way[1]![1] - way[0]![1]) * 0.5 : 0);
    if (isBeaten(cost)) continue;
    const hidden = cuts(way, others) + cuts(way.slice(1), [from]) + cuts(way.slice(0, -1), [to]);
    cost += hidden * 1e5;
    if (isBeaten(cost)) continue;
    cost += twins(way, rails) * 4000 + cuts(way, others, CLEAR) * 300;
    if (!isBeaten(cost)) found = { way, hidden, cost };
  }
  return found!;
}

const chipOf = (head: Head): Rect => ({ ...head.rect, w: CHIP_W });

const trunks = new WeakMap<Plan, Map<string, string>>();

/**
 * Coordinator to project. Each project has its own lane: the lines run side by side, bend around
 * one centre and never cross.
 */
export function trunk(plan: Plan, project: string): string {
  let known = trunks.get(plan);
  if (!known) trunks.set(plan, (known = new Map()));
  let line = known.get(project);
  if (line === undefined) known.set(project, (line = findTrunk(plan, project)));
  return line;
}

function findTrunk(plan: Plan, project: string): string {
  const { coord } = plan;
  const low = coord.y + coord.h;
  const center = coord.x + coord.w / 2;
  const row = [...plan.heads].sort((a, b) => a.rect.x - b.rect.x);
  const index = row.findIndex((head) => head.id === project);
  const chip = chipOf(row[index]!);
  // One line that is almost straight becomes straight, and its neighbours keep their distance.
  const lean = row
    .map((head, i) => head.rect.x + RAIL - center - laneExit(i, row.length))
    .reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
  const x0 = center + laneExit(index, row.length) + (Math.abs(lean) <= 8 ? lean : 0);
  const x1 = chip.x + RAIL;
  const others = [
    ...plan.heads.filter((head) => head.id !== project).map(chipOf),
    ...Object.keys(plan.cards).map((id) => blockOf(plan, id)),
    ...Object.values(plan.checkers),
  ];
  const rails = railsOf(plan, project);
  const isClear = (way: Way) => cuts(way, others, CLEAR) + twins(way, rails) === 0;
  if (Math.abs(x1 - x0) < 1 && chip.y > low) {
    const straight: Way = [
      [x1, low],
      [x1, chip.y],
    ];
    if (isClear(straight)) return draw(straight);
  }
  const step = laneStep(row.length);
  const inner = x1 < x0 ? index : row.length - 1 - index;
  const bends = [BEND - 6 + inner * step];
  const under = low + FAN + inner * step;
  const over = coord.y - FAN - inner * step;
  const side = chip.x - NEAR;
  const mid = chip.y + port(chip.h);
  const turn = Math.min(under, chip.y - 12);
  const usual: Way = [
    [x0, low],
    [x0, turn],
    [x1, turn],
    [x1, chip.y],
  ];
  const hasRoom = chip.y - low >= 24;
  if (hasRoom && isClear(usual)) return draw(usual, bends);

  // Moved by hand to a hard place: over or under the coordinator, then into the top or the side
  // of the project.
  const ways: Way[] = hasRoom ? [usual] : [];
  if (chip.y - low >= 12 && x1 > coord.x + 20 && x1 < coord.x + coord.w - 20) {
    ways.push([
      [x1, low],
      [x1, chip.y],
    ]);
  }
  const top = chip.y - 26;
  const besides = others.flatMap((box) => [box.x - 30, box.x + box.w + 30]);
  const starts = [
    [low, under],
    [coord.y, over],
  ] as const;
  for (const [y, lane] of starts) {
    const out: Way = [
      [x0, y],
      [x0, lane],
    ];
    if (chip.y - lane > 12) ways.push([...out, [x1, lane], [x1, chip.y]]);
    if (Math.abs(mid - lane) > 12) ways.push([...out, [side, lane], [side, mid], [chip.x, mid]]);
    // Past a box that is in the way: beside it, then on to the project.
    for (const beside of besides) {
      if (Math.abs(top - lane) > 34 && Math.abs(beside - x1) > 24) {
        ways.push([...out, [beside, lane], [beside, top], [x1, top], [x1, chip.y]]);
      }
      if (beside < side && Math.abs(mid - lane) > 40) {
        ways.push([...out, [beside, lane], [beside, mid], [chip.x, mid]]);
      }
    }
  }
  const search: Search = { others, rails, from: coord, to: chip, entry: "top" };
  let found = best(ways, search);
  // Still behind something: also try the gaps between the boxes, one row further.
  if (found.hidden > 0) {
    const more: Way[] = [];
    const between = others.flatMap((box) => [box.y - 22, box.y + box.h + 22]);
    for (const [y, lane] of starts) {
      for (const gap of between) {
        for (const beside of besides) {
          if (Math.abs(gap - lane) < 34 || Math.abs(beside - x0) < 24) continue;
          const out: Way = [
            [x0, y],
            [x0, lane],
            [beside, lane],
            [beside, gap],
          ];
          if (chip.y - gap > 24 && Math.abs(beside - x1) > 24) {
            more.push([...out, [x1, gap], [x1, chip.y]]);
          }
          if (Math.abs(mid - gap) > 24 && Math.abs(beside - side) > 24) {
            more.push([...out, [side, gap], [side, mid], [chip.x, mid]]);
          }
        }
      }
    }
    if (more.length > 0) {
      const next = best(more, search);
      if (next.cost < found.cost) found = next;
    }
  }
  return draw(found.way, bends);
}

/**
 * Project to session: down the rail and into the side of the card. A card that was dragged away
 * gets the way behind the fewest boxes.
 */
export function branch(plan: Plan, head: Head, id: string): string {
  const card = plan.cards[id]!;
  const own = blockOf(plan, id);
  const x = head.rect.x + RAIL;
  const y = head.rect.y + head.rect.h;
  const mid = card.y + port(card.h);
  const right = card.x + card.w;
  const others = [
    topOf(plan),
    ...plan.heads.filter((other) => other.id !== head.id).map(chipOf),
    ...Object.keys(plan.cards)
      .filter((other) => other !== id)
      .map((other) => blockOf(plan, other)),
  ];
  const rails = railsOf(plan, head.id);
  const ways: Way[] = [];
  if (columnOf(head, card, 0.5) > 0 && mid - y > FIRST) {
    // A later column: over the first cards, then down on a rail of its own.
    const over = y + FIRST / 2;
    const rail = card.x - INDENT + RAIL;
    const across: Way = [
      [x, y],
      [x, over],
      [rail, over],
      [rail, mid],
      [card.x, mid],
    ];
    if (cuts(across, others) + twins(across, rails) === 0) return draw(across);
  }
  if (mid - y >= 14) {
    const down: Way = [
      [x, y],
      [x, mid],
    ];
    if (card.x - x >= 14) ways.push([...down, [card.x, mid]]);
    else if (x - right >= 14) ways.push([...down, [right, mid]]);
    else if (x > card.x + 12 && x < right - 12) {
      ways.push([
        [x, y],
        [x, card.y],
      ]);
    }
    const [usual] = ways;
    if (usual && cuts(usual, others, CLEAR) + twins(usual, rails) === 0) return draw(usual);
  }
  const lanes = [
    y + 14,
    y + 40,
    card.y - 22,
    own.y + own.h + 18,
    ...others.flatMap((box) => [box.y - 22, box.y + box.h + 22]),
  ];
  for (const lane of lanes) {
    if (lane < y + 10) continue;
    const out: Way = [
      [x, y],
      [x, lane],
    ];
    if (Math.abs(mid - lane) > 20) {
      ways.push([...out, [card.x - NEAR, lane], [card.x - NEAR, mid], [card.x, mid]]);
      ways.push([...out, [right + NEAR, lane], [right + NEAR, mid], [right, mid]]);
    }
    if (card.y - lane > 14) {
      ways.push([...out, [card.x + 34, lane], [card.x + 34, card.y]]);
      ways.push([...out, [right - 34, lane], [right - 34, card.y]]);
    }
  }
  return draw(best(ways, { others, rails, from: chipOf(head), to: own, entry: "side" }).way);
}

/** Session to one of its sub-agents or sites. */
export function twig(card: Rect, pill: Rect): string {
  const x = card.x + 18;
  const y = pill.y + pill.h / 2;
  return draw(
    [
      [x, card.y + card.h],
      [x, y],
      [pill.x, y],
    ],
    12,
  );
}

/** Coordinator to one of its checkers: out of its side, then a fork. */
export function arm(plan: Plan, node: string): string {
  const { coord } = plan;
  const pill = plan.checkers[node]!;
  const x = coord.x + coord.w;
  const y = coord.y + port(coord.h);
  const to = pill.y + port(pill.h);
  const fork = x + CHECKER_X / 2;
  const straight = Math.abs(to - y) < 1;
  return draw(
    straight
      ? [
          [x, y],
          [pill.x, y],
        ]
      : [
          [x, y],
          [fork, y],
          [fork, to],
          [pill.x, to],
        ],
    12,
  );
}

/** The way from the coordinator to a session, in one piece. Behind the project it goes through the icon. */
export function way(plan: Plan, head: Head, id: string): string {
  const { rect } = head;
  const x = tenth(rect.x + RAIL);
  const onward = branch(plan, head, id).replace(/^M[-\d.]+ [-\d.]+/, "");
  return `${trunk(plan, head.id)}L${x} ${tenth(rect.y + port(rect.h))}V${tenth(rect.y + rect.h)}${onward}`;
}

/**
 * The line above a node, from its upper end to its lower end. A node is a session, a checker, or
 * `${session}/${index}` for a sub-agent. One that is folded away shares the line of the "more" pill.
 */
export function wire(plan: Plan, node: string): string | null {
  if (plan.checkers[node]) return arm(plan, node);
  if (plan.cards[node]) {
    const head = plan.heads.find((other) => other.cards.includes(node));
    return head ? way(plan, head, node) : null;
  }
  const cut = node.lastIndexOf("/");
  const id = node.slice(0, cut);
  const card = plan.cards[id];
  const pills = plan.subs[id] ?? [];
  const pill = pills[Math.min(Number(node.slice(cut + 1)), pills.length - 1)];
  return card && pill ? twig(card, pill) : null;
}

export interface Focus {
  readonly cam: View;
  readonly side: "right" | "left" | "below";
  /** How far below the top of its card the bubble starts, in pixels. */
  readonly dy: number;
  /** The most height that the bubble can have, in pixels. */
  readonly max: number;
}
const TOP = 66;
const EDGE = 24;
const RIGHT_TOOLS = 60;
export const GAP_R = 20;
export const GAP_L = 16;

/** The view that shows the whole map in a window of `width` × `height`. */
export function whole(plan: Plan, width: number, height: number): View {
  const { box } = plan;
  const z = Math.min(1, (width - 2 * EDGE - RIGHT_TOOLS) / box.w, (height - TOP - EDGE) / box.h);
  return { z, x: (width - box.w * z) / 2 - box.x * z, y: TOP - box.y * z };
}

/** The branch up to the coordinator and the bubble must both fit. The biggest size that does wins. */
export function focus(
  plan: Plan,
  id: string,
  width: number,
  height: number,
  bubbleW: number,
  bubbleH: number,
): Focus {
  const { coord } = plan;
  const bottom = bubbleW ? 18 : 24;
  if (id === "@coord") {
    const z = 0.8;
    const y = TOP - coord.y * z;
    return {
      cam: { z, x: width / 2 - (coord.x + coord.w / 2) * z, y },
      side: "below",
      dy: 0,
      max: height - TOP - coord.h * z - 14 - bottom,
    };
  }
  const card = plan.cards[id]!;
  const head = plan.heads.find((other) => other.cards.includes(id))!.rect;
  const block = blockOf(plan, id);
  const top = Math.min(coord.y, head.y, card.y);
  const end = block.y + block.h;
  const fit = (side: "right" | "left", z: number) => {
    let left = Math.min(coord.x, head.x, card.x) * z;
    let right = Math.max(coord.x + coord.w, card.x + card.w) * z;
    if (side === "right") right = Math.max(right, (card.x + card.w) * z + GAP_R + bubbleW);
    else left = Math.min(left, Math.min(head.x, card.x) * z - GAP_L - bubbleW);
    return {
      left,
      right,
      ok: right - left <= width - EDGE - RIGHT_TOOLS && (end - top) * z <= height - TOP - bottom,
    };
  };
  const biggest = (side: "right" | "left") => {
    for (let z = 0.92; z > 0.45; z -= 0.02) if (fit(side, z).ok) return z;
    return 0;
  };
  const zRight = biggest("right");
  const zLeft = biggest("left");
  const side = zRight >= 0.72 || zRight >= zLeft ? "right" : "left";
  let z = side === "right" ? zRight : zLeft;
  let x: number;
  let y: number;
  if (z === 0) {
    // Dragged too far away to show it all: the card and its bubble win.
    z = 0.85;
    if (card.w * z + GAP_R + bubbleW > width) {
      return {
        cam: { z, x: width / 2 - (card.x + card.w / 2) * z, y: TOP - card.y * z },
        side: "below",
        dy: 0,
        max: height - TOP - card.h * z - 14 - bottom,
      };
    }
    x = (width - card.w * z - GAP_R - bubbleW) / 2 - card.x * z;
    y = Math.max(TOP + 40, (height - bubbleH) / 2) - card.y * z;
  } else {
    const { left, right } = fit(side, z);
    x = EDGE + (width - EDGE - RIGHT_TOOLS - (right - left)) / 2 - left;
    y = TOP - top * z;
  }
  const cardY = card.y * z + y;
  const inColumn = head.y > coord.y + coord.h && card.y > head.y;
  const highest = inColumn ? Math.max(TOP, head.y * z + y) : TOP;
  const max = height - highest - bottom;
  const at = Math.max(highest, Math.min(cardY - 8, height - bottom - Math.min(bubbleH, max)));
  return { cam: { x, y, z }, side, dy: at - cardY, max };
}
