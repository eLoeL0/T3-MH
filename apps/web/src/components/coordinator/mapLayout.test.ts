import type { CoordinatorMapPlace } from "@t3tools/contracts/coordinatorMap";
import { describe, expect, it } from "vite-plus/test";

import {
  blockOf,
  branch,
  CARD_W,
  checkerNode,
  inHand,
  focus,
  free,
  layout,
  MOST,
  RAIL,
  snap,
  trunk,
  union,
  way,
  whole,
  wire,
  type LayoutSession,
  type Plan,
  type Rect,
} from "./mapLayout";

const session = (id: string, project = "one", subs = 0, sites = 0): LayoutSession => ({
  id,
  project,
  subs,
  sites,
});

const plan = (
  sessions: ReadonlyArray<LayoutSession>,
  places: Record<string, CoordinatorMapPlace> = {},
  checkers: ReadonlyArray<string> = [],
) => layout(sessions, {}, places, {}, checkers);

/** 30 sessions stand in five projects, with sub-agents and sites under some of them. */
const crowd = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    session(`s${index}`, `p${index % 5}`, index % 3 === 0 ? 6 : index % 3, index % 4 === 0 ? 1 : 0),
  );

/** The corners of a line: each piece ends where its command ends. */
function corners(line: string): Array<readonly [number, number]> {
  let x = 0;
  let y = 0;
  return [...line.matchAll(/([MLAV])([^MLAV]*)/g)].map(([, command, body]) => {
    const values = body!.trim().split(/\s+/).map(Number);
    if (command === "V") y = values[0]!;
    else [x, y] = values.slice(-2) as [number, number];
    return [x, y] as const;
  });
}

function runsBehind(line: string, box: Rect): boolean {
  const points = corners(line);
  return points.slice(1).some(([x, y], index) => {
    const [fromX, fromY] = points[index]!;
    return (
      Math.max(fromX, x) > box.x + 1 &&
      Math.min(fromX, x) < box.x + box.w - 1 &&
      Math.max(fromY, y) > box.y + 1 &&
      Math.min(fromY, y) < box.y + box.h - 1
    );
  });
}

const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

const isStraight = (line: string) => new Set(corners(line).map(([x]) => x)).size === 1;

describe("layout", () => {
  it.each([1, 6, 30, 60])("runs no way behind a card with %i sessions", (count) => {
    const result = plan(crowd(count));
    const hidden = result.heads.flatMap((head) =>
      head.cards.flatMap((id) => {
        const line = way(result, head, id);
        return Object.keys(result.cards)
          .filter((other) => other !== id && runsBehind(line, blockOf(result, other)))
          .map((other) => `${id} behind ${other}`);
      }),
    );
    expect(Object.keys(result.cards)).toHaveLength(count);
    expect(hidden).toEqual([]);
  });

  it("orders the projects by their first card", () => {
    const result = plan([session("a", "late"), session("b", "early"), session("c", "late")]);
    expect(result.heads.map((head) => [head.id, head.cards])).toEqual([
      ["late", ["a", "c"]],
      ["early", ["b"]],
    ]);
  });

  it("starts a new column after seven cards, and the next project makes room", () => {
    const nine = Array.from({ length: 9 }, (_, index) => session(`s${index}`));
    const { cards, heads } = plan([...nine, session("b", "two")]);
    expect(cards["s6"]).toMatchObject({ x: cards["s0"]!.x });
    expect(cards["s7"]).toEqual({ ...cards["s0"]!, x: cards["s0"]!.x + 328 });
    expect(cards["s8"]).toEqual({ ...cards["s1"]!, x: cards["s0"]!.x + 328 });
    expect(heads.map((head) => head.rect.x)).toEqual([0, 2 * 328 + 64]);
  });

  it("leads every card of a second column over the first card", () => {
    const map = plan(Array.from({ length: 14 }, (_, index) => session(`s${index}`, "one", 2)));
    const across = ["s7", "s10", "s13"].map((id) => corners(branch(map, map.heads[0]!, id))[2]![1]);
    expect(new Set(across).size).toBe(1);
    expect(across[0]).toBeLessThan(map.cards["s0"]!.y);
  });

  it.each([
    ["a new project", ["one", "two", "three"], 1, { x: 2 * 392, y: 156 }],
    ["a second column", ["one", "two"], 9, { x: 392, y: 156 }],
    ["a long column", ["one", "two"], 6, { x: 10, y: 700 }],
    ["a column that is full", ["one", "two"], 9, { x: 10, y: 700 }],
  ])("%s goes around a project that the user moved", (_, projects, count, place) => {
    const { cards, heads } = plan(
      projects.flatMap((project) =>
        Array.from({ length: project === "one" ? count : 2 }, (__, index) =>
          session(`${project}${index}`, project),
        ),
      ),
      { "project:two": place },
    );
    expect(heads[1]!.rect).toMatchObject(place);
    const boxes = [...heads.map((head) => head.rect), ...Object.values(cards)];
    const hits = boxes.flatMap((a, index) => boxes.slice(index + 1).filter((b) => overlap(a, b)));
    expect(hits).toEqual([]);
  });

  it("puts a new project beside a card that was dropped on its place", () => {
    const loose = { a2: { x: 420, y: 240, loose: true as const } };
    const { cards, heads } = plan([session("a"), session("a2"), session("b", "two")], loose);
    expect(heads[1]!.rect.x).toBe(2 * 392);
    expect(overlap(cards["b"]!, cards["a2"]!)).toBe(false);
  });

  it.each<[string, Record<string, CoordinatorMapPlace>, LayoutSession[], string, string]>([
    [
      "a new card goes below one that was dropped from the list",
      { b: { x: 48, y: 352, loose: true } },
      [session("a"), session("b"), session("c")],
      "b",
      "c",
    ],
    [
      "a card goes below a moved one when the card above it grows",
      { c: { x: 48, y: 480 } },
      [session("a", "one", 2), session("b"), session("c")],
      "c",
      "b",
    ],
  ])("%s", (_, places, sessions, upper, lower) => {
    const map = plan(sessions, places);
    expect(map.cards[lower]).toMatchObject({ x: 48, y: map.cards[upper]!.y + 88 + 44 });
  });

  it("moves no other box when a card goes only a little to the side or down", () => {
    const all = [session("a"), session("b"), session("c", "two"), session("d", "three")];
    const home = plan(all);
    const { a, b } = home.cards as { a: Rect; b: Rect };
    for (const place of [{ a: { x: a.x + 85, y: a.y } }, { b: { x: b.x, y: b.y - 24 } }]) {
      const [[id, to]] = Object.entries(place) as [[string, CoordinatorMapPlace]];
      const { heads, cards } = plan(all, place);
      expect(heads).toEqual(home.heads);
      expect(cards).toEqual({ ...home.cards, [id]: { ...home.cards[id]!, ...to } });
    }
  });

  it("keeps the coordinator and the other boxes apart", () => {
    const two = [session("a"), session("b", "two")];
    const beside = plan(two, { "@coord": { x: 400, y: 150 } });
    const under = plan(two, { a: { x: 100, y: 10 } });
    for (const { coord, heads, cards } of [beside, under]) {
      const boxes = [...heads.map((head) => head.rect), ...Object.values(cards)];
      expect(boxes.filter((box) => overlap(box, coord))).toEqual([]);
    }
  });

  it("moves only the box in the hand, and lets the others stand under it", () => {
    const all = [session("a", "one", 1), session("b", "two", 0, 1), session("c", "three")];
    const home = plan(all, { "project:two": { x: 784, y: 156 }, b: { x: 900, y: 500 } });
    const to = { x: 1176, y: 160 };
    const { heads, cards, sites, coord } = inHand(home, "head", "two", to);
    expect(heads[1]!.rect).toMatchObject(to);
    expect(cards["b"]).toMatchObject({ x: 900 + 392, y: 504 });
    expect(sites["b"]![0]!.x).toBe(home.sites["b"]![0]!.x + 392);
    expect([heads[0], heads[2], cards["c"], coord]).toEqual([
      home.heads[0],
      home.heads[2],
      home.cards["c"],
      home.coord,
    ]);
    expect(inHand(home, "card", "a", { x: 5, y: 6 }).cards["a"]).toMatchObject({ x: 5, y: 6 });
    expect(inHand(home, "coord", "@coord", { x: 5, y: 6 }).coord).toMatchObject({ x: 5, y: 6 });
  });

  it("keeps the gap of a moved card, and leaves none for a loose card or one that left", () => {
    const all = [session("a"), session("b"), session("c")];
    const home = plan(all);
    const place = { x: 900, y: 900 };
    expect(plan(all, { b: place }).cards["c"]).toEqual(home.cards["c"]);
    expect(plan(all, { b: { ...place, loose: true } }).cards["c"]).toEqual(home.cards["b"]);
    expect(plan([all[0]!, all[2]!]).cards["c"]).toEqual(home.cards["b"]);
  });

  it("puts the project and the coordinator where they were left", () => {
    const result = plan([session("a")], {
      "project:one": { x: 500, y: 300 },
      "@coord": { x: -40, y: -20 },
    });
    expect(result.heads[0]!.rect).toMatchObject({ x: 500, y: 300 });
    expect(result.coord).toMatchObject({ x: -40, y: -20 });
    expect(result.cards["a"]!.x).toBeGreaterThan(500);
  });

  it("folds sub-agents above the most, and unfolds them on request", () => {
    const many = [session("a", "one", MOST + 3, 1)];
    expect(plan(many).subs["a"]).toHaveLength(MOST);
    expect(plan(many).sites["a"]).toHaveLength(1);
    expect(layout(many, {}, {}, { a: true }, []).subs["a"]).toHaveLength(MOST + 4);
  });

  it("stands with no session at all", () => {
    const empty = plan([]);
    expect(empty.box).toEqual(empty.coord);
  });
});

describe("checkers", () => {
  const nodes = ["a", "b", "c"].map(checkerNode);

  it.each([1, 2, 3])("stand beside the coordinator with an arm each, %i of them", (count) => {
    const ids = nodes.slice(0, count);
    const map = plan([session("a"), session("b", "two")], {}, ids);
    const { coord, checkers, box } = map;
    const pills = ids.map((id) => checkers[id]!);
    const right = coord.x + coord.w;
    const mid = coord.y + coord.h / 2;
    expect(ids.map((id) => corners(wire(map, id)!)).map((way) => [way[0], way.at(-1)])).toEqual(
      pills.map((pill) => [
        [right, mid],
        [pill.x, pill.y + pill.h / 2],
      ]),
    );
    expect(union([box, ...pills])).toEqual(box);
    const boxes = [coord, ...pills, ...map.heads.map((head) => head.rect)];
    const hits = boxes.flatMap((a, index) => boxes.slice(index + 1).filter((b) => overlap(a, b)));
    expect(hits).toEqual([]);
  });

  it("move with the coordinator in the hand, and move no other box when they come", () => {
    const all = [session("a"), session("b", "two")];
    const { box: _, checkers, ...others } = plan(all, {}, nodes.slice(0, 1));
    expect(plan(all)).toMatchObject(others);
    const pill = checkers[nodes[0]!]!;
    const home = plan(all, {}, nodes.slice(0, 1));
    const to = { x: home.coord.x + 30, y: home.coord.y - 40 };
    expect(inHand(home, "coord", "@coord", to).checkers[nodes[0]!]).toEqual({
      ...pill,
      x: pill.x + 30,
      y: pill.y - 40,
    });
  });
});

describe("snap", () => {
  const near = 8;
  const home = plan([session("a"), session("b", "two"), session("c", "three")]);

  it("makes the line to a project straight, from either end", () => {
    const straight = snap(home, "head", "two", { x: home.coord.x + 114, y: 200 }, near);
    const moved = plan([session("a"), session("b", "two"), session("c", "three")], {
      "project:two": straight,
    });
    expect(isStraight(trunk(moved, "two"))).toBe(true);
    expect(straight.guides).toHaveLength(1);

    const single = plan([session("a")], { "project:one": { x: 300, y: 200 } });
    const coord = snap(single, "coord", "@coord", { x: 300 + RAIL - 132 + 5, y: 0 }, near);
    const under = plan([session("a")], {
      "project:one": { x: 300, y: 200 },
      "@coord": coord,
    });
    expect(isStraight(trunk(under, "one"))).toBe(true);
  });

  it("puts a card in line with another one, and leaves it alone when nothing is near", () => {
    const target = home.cards["c"]!;
    expect(snap(home, "card", "a", { x: target.x + 6, y: target.y - 7 }, near)).toMatchObject({
      x: target.x,
      y: target.y,
    });
    const far = { x: target.x + 141, y: target.y + 977 };
    expect(snap(home, "card", "a", far, near)).toEqual({ ...far, guides: [] });
  });
});

describe("free", () => {
  it("never leaves two boxes on each other", () => {
    const wall = Array.from({ length: 60 }, (_, index) => ({
      x: (index % 10) * 290,
      y: Math.floor(index / 10) * 100,
      w: CARD_W,
      h: 88,
    }));
    const settled = plan(crowd(30));
    const blocks = Object.keys(settled.cards).map((id) => blockOf(settled, id));
    for (const others of [wall, blocks]) {
      for (const under of others) {
        const block = { x: under.x + 31, y: under.y + 17, w: CARD_W, h: 160 };
        const by = free(block, others);
        const moved = { ...block, x: block.x + by.x, y: block.y + by.y };
        expect(others.filter((other) => overlap(moved, other))).toEqual([]);
      }
    }
  });

  it("does not move a box that touches nothing", () => {
    expect(free({ x: 0, y: 0, w: 10, h: 10 }, [{ x: 500, y: 0, w: 10, h: 10 }])).toEqual({
      x: 0,
      y: 0,
    });
  });
});

describe("wire", () => {
  // A key can hold a slash, so only the last part is the number of the sub-agent.
  const key = "env:thread/7";
  const result = plan([session(key, "one", MOST + 3)]);

  it("finds the line of a session, a sub-agent and a folded sub-agent", () => {
    expect(wire(result, key)).toBe(way(result, result.heads[0]!, key));
    expect(wire(result, `${key}/0`)).not.toBeNull();
    expect(wire(result, `${key}/6`)).toBe(wire(result, `${key}/${MOST - 1}`));
    expect(wire(result, `${key}/0`)).not.toBe(wire(result, `${key}/6`));
  });

  it("has no line for a box that is gone", () => {
    expect(wire(result, "env:gone")).toBeNull();
    expect(wire(result, "env:gone/0")).toBeNull();
    expect(wire(plan([session("a")]), "a/0")).toBeNull();
  });
});

describe("where to look", () => {
  const width = 1200;
  const height = 800;
  const inWindow = (map: Plan, id: string, bubble: { w: number; h: number }, width = 1200) => {
    const { cam, side, dy, max } = focus(map, id, width, height, bubble.w, bubble.h);
    const card = map.cards[id]!;
    const top = (side === "below" ? card.y + card.h : card.y) * cam.z + cam.y + dy;
    const left = {
      right: (card.x + card.w) * cam.z + cam.x + 20,
      left: card.x * cam.z + cam.x - 16 - bubble.w,
      below: (card.x + card.w / 2) * cam.z + cam.x - bubble.w / 2,
    }[side];
    return (
      left >= 0 &&
      left + bubble.w <= width &&
      top >= 0 &&
      top + Math.min(bubble.h, max) <= height &&
      card.x * cam.z + cam.x >= 0
    );
  };

  it("shows a card and its bubble whole, also when the card stands far away", () => {
    const bubble = { w: 440, h: 420 };
    const map = plan(crowd(6));
    const shown = Object.keys(map.cards).filter((id) => inWindow(map, id, bubble));
    expect(shown).toEqual(Object.keys(map.cards));
    expect(inWindow(plan([session("a")], { a: { x: 9000, y: 6000 } }), "a", bubble)).toBe(true);
  });

  it("puts the bubble under its card when a narrow window has no room beside it", () => {
    const map = plan(crowd(6));
    const shown = Object.keys(map.cards).filter((id) => inWindow(map, id, { w: 366, h: 420 }, 390));
    expect(shown).toEqual(Object.keys(map.cards));
  });

  it("shows the whole map with its room below, and never bigger than its real size", () => {
    const big = plan(crowd(30));
    const cam = whole(big, width, height);
    expect((big.box.y + big.box.h) * cam.z + cam.y).toBeLessThanOrEqual(height - 24 + 0.001);
    expect(whole(plan([session("a")]), width, height).z).toBe(1);
  });
});

describe("branch", () => {
  it("leaves the lines of a project alone when another one stands below it", () => {
    const all = [
      ...Array.from({ length: 9 }, (_, index) => session(`s${index}`)),
      session("b", "b"),
    ];
    const home = plan(all);
    const under = plan(all, { "project:b": { x: 0, y: 1300 } });
    const lines = (map: Plan) => map.heads[0]!.cards.map((id) => branch(map, map.heads[0]!, id));
    expect(lines(under)).toEqual(lines(home));

    // Its own line comes past both columns, not along one of their rails.
    const points = corners(trunk(under, "b"));
    const down = points.slice(1).filter(([x, y], index) => {
      const [fromX, fromY] = points[index]!;
      return x === fromX && Math.abs(y - fromY) > 16 && Math.min(y, fromY) < 1200;
    });
    expect(down.length).toBeGreaterThan(0);
    const rails = [RAIL, RAIL + 328];
    expect(down.filter(([x]) => rails.some((rail) => Math.abs(x - rail) < 14))).toEqual([]);
  });

  it("goes around a card that was put between a project and its session", () => {
    const map = plan([session("a"), session("wall", "two")], {
      a: { x: 700, y: 500 },
      wall: { x: 300, y: 480 },
    });
    const line = branch(map, map.heads[0]!, "a");
    expect(runsBehind(line, map.cards["wall"]!)).toBe(false);
    expect(union([map.box, map.cards["a"]!])).toEqual(map.box);
  });
});
