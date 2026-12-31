import { describe, expect, it } from "vite-plus/test";

import { averageColor } from "./iconTint";

const pixels = (...list: ReadonlyArray<readonly [number, number, number, number]>) =>
  Uint8ClampedArray.from(list.flat());

describe("averageColor", () => {
  it.each([
    { name: "one colour", rgba: pixels([200, 40, 40, 255]), color: "rgb(200 40 40)" },
    {
      name: "a white background does not wash it out",
      rgba: pixels([255, 255, 255, 255], [255, 255, 255, 255], [0, 100, 200, 255]),
      color: "rgb(0 100 200)",
    },
    {
      name: "a see-through pixel does not count",
      rgba: pixels([0, 255, 0, 0], [0, 0, 240, 255]),
      color: "rgb(0 0 240)",
    },
    {
      name: "two colours meet in the middle",
      rgba: pixels([200, 0, 0, 255], [0, 0, 200, 255]),
      color: "rgb(100 0 100)",
    },
    { name: "a grey icon has none", rgba: pixels([30, 30, 32, 255], [240, 240, 240, 255]) },
    { name: "an empty picture has none", rgba: pixels([0, 0, 0, 0]) },
  ])("$name", ({ rgba, color }) => {
    expect(averageColor(rgba)).toBe(color ?? null);
  });
});
