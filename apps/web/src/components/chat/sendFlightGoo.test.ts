import { describe, expect, it } from "vite-plus/test";

import { planSendGoo, type Box, type Corners } from "./sendFlightGoo";

const COMPOSER = { l: 0, r: 736, radius: 16 };
const EDGE = 600;
const DURATION_MS = 600;
const RADII: Corners = [16, 16, 16, 16];

function planOf(input: { width: number; height: number; gap: number; sticks?: boolean }) {
  const to: Box = {
    l: COMPOSER.r - input.width,
    r: COMPOSER.r,
    t: EDGE - input.gap - input.height,
    b: EDGE - input.gap,
  };
  const cardAt = (ms: number): Box => {
    const left = (1 - Math.min(1, ms / DURATION_MS)) ** 3;
    const x = -left * (to.l - 4);
    const y = left * (EDGE + input.height + 8 - to.b);
    return { l: to.l + x, r: to.r + x, t: to.t + y, b: to.b + y };
  };
  return planSendGoo({
    cardAt,
    radii: RADII,
    composer: COMPOSER,
    edgeAt: () => EDGE,
    durationMs: DURATION_MS,
    lagMs: 8,
    sticks: input.sticks ?? true,
  });
}

describe("planSendGoo", () => {
  it.each([
    { name: "short", width: 94, height: 46, gap: 420 },
    { name: "wide", width: 589, height: 92, gap: 380 },
    { name: "tall", width: 480, height: 360, gap: 120 },
    { name: "near", width: 94, height: 46, gap: 24 },
  ])("a $name message hangs on the composer until it tears, and always has a card", (size) => {
    const goo = planOf(size);
    expect(goo.outMs).toBeLessThan(goo.tearMs);
    let solid = 0;
    for (let ms = 0; ms <= goo.endMs; ms += 4) {
      const { base, card, foot, message } = goo.frameAt(ms);
      if (ms < goo.tearMs) {
        expect(message).toBeNull();
        if (base.t - card.t < 1) continue;
        expect(Math.min(...foot!.lifted.map((point) => point.y))).toBeLessThan(card.t + 1);
        continue;
      }
      expect(message!.solid).toBeGreaterThanOrEqual(solid);
      solid = message!.solid;
      for (const point of foot?.lifted ?? []) expect(point.y).toBeGreaterThan(card.b);
    }
    expect(goo.frameAt(goo.endMs)).toMatchObject({
      foot: null,
      message: { outline: null, solid: 1 },
    });
  });

  it("gives the message its own card at once when something is on the composer's edge", () => {
    const goo = planOf({ width: 94, height: 46, gap: 420, sticks: false });
    for (let ms = 0; ms <= goo.endMs; ms += 4) {
      expect(goo.frameAt(ms)).toMatchObject({ foot: null, message: { outline: null } });
    }
  });
});
