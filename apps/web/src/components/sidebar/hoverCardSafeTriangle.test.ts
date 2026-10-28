import { describe, expect, it } from "vite-plus/test";

import { isPointInSafeTriangle } from "./hoverCardSafeTriangle";

// A 36px slim row at x 0..240 whose 200px tall card opens to its right, top-aligned.
const row = { left: 0, right: 240, top: 100, bottom: 136 };
const card = { left: 244, right: 564, top: 100, bottom: 300 };
const rowBottomLeft = { x: 8, y: row.bottom };

describe("isPointInSafeTriangle", () => {
  it("keeps a path from the row's bottom-left to the card's bottom-left inside", () => {
    for (const t of [0.1, 0.25, 0.5, 0.75, 0.95]) {
      const point = {
        x: rowBottomLeft.x + (card.left - rowBottomLeft.x) * t,
        y: rowBottomLeft.y + (card.bottom - rowBottomLeft.y) * t,
      };
      expect(isPointInSafeTriangle(point, rowBottomLeft, card, 8)).toBe(true);
    }
  });

  it("follows the cursor when the apex is below the card's top", () => {
    const apex = { x: 120, y: 220 };
    expect(isPointInSafeTriangle({ x: 200, y: 270 }, apex, card, 8)).toBe(true);
    expect(isPointInSafeTriangle({ x: 200, y: 145 }, apex, card, 8)).toBe(true);
    expect(isPointInSafeTriangle({ x: 140, y: 300 }, apex, card, 8)).toBe(false);
  });

  it("counts points on the edge and inside the tolerance as inside", () => {
    expect(
      isPointInSafeTriangle({ x: card.left, y: card.bottom + 8 }, rowBottomLeft, card, 8),
    ).toBe(true);
    expect(isPointInSafeTriangle({ x: card.left, y: card.top - 8 }, rowBottomLeft, card, 8)).toBe(
      true,
    );
  });

  it("rejects moves away from the card", () => {
    expect(isPointInSafeTriangle({ x: 2, y: 140 }, rowBottomLeft, card, 8)).toBe(false);
    expect(isPointInSafeTriangle({ x: rowBottomLeft.x, y: 180 }, rowBottomLeft, card, 8)).toBe(
      false,
    );
    expect(
      isPointInSafeTriangle({ x: card.left, y: card.bottom + 20 }, rowBottomLeft, card, 8),
    ).toBe(false);
  });

  it("uses the card's right edge when the card opens to the left", () => {
    const leftCard = { left: 0, right: 200, top: 100, bottom: 300 };
    const apex = { x: 260, y: 136 };
    expect(isPointInSafeTriangle({ x: 230, y: 200 }, apex, leftCard, 8)).toBe(true);
    expect(isPointInSafeTriangle({ x: 280, y: 200 }, apex, leftCard, 8)).toBe(false);
  });
});
