import { describe, expect, it } from "vite-plus/test";

import { glassWallpaperPlacement } from "./glassWallpaper";

describe("glassWallpaperPlacement", () => {
  it.each([
    {
      name: "a window on the primary display",
      display: { x: 0, y: 0, width: 1728, height: 1117 },
      window: { x: 200, y: 120, width: 1100, height: 780 },
      zoomFactor: 1,
      placement: { x: -200, y: -120, width: 1728, height: 1117 },
    },
    {
      name: "a window on a secondary display above and right of the primary",
      display: { x: 1728, y: -1080, width: 1920, height: 1080 },
      window: { x: 1900, y: -1000, width: 1100, height: 780 },
      zoomFactor: 1,
      placement: { x: -172, y: -80, width: 1920, height: 1080 },
    },
    {
      name: "a window on a display left of the primary",
      display: { x: -2560, y: 0, width: 2560, height: 1440 },
      window: { x: -2400, y: 300, width: 1100, height: 780 },
      zoomFactor: 1,
      placement: { x: -160, y: -300, width: 2560, height: 1440 },
    },
    {
      name: "a window hanging off the display's left edge",
      display: { x: 0, y: 0, width: 1728, height: 1117 },
      window: { x: -300, y: 40, width: 1100, height: 780 },
      zoomFactor: 1,
      placement: { x: 300, y: -40, width: 1728, height: 1117 },
    },
    {
      name: "a zoomed renderer",
      display: { x: 0, y: 0, width: 1500, height: 1000 },
      window: { x: 250, y: 125, width: 1100, height: 780 },
      zoomFactor: 1.25,
      placement: { x: -200, y: -100, width: 1200, height: 800 },
    },
  ])("places the wallpaper for $name", ({ display, window, zoomFactor, placement }) => {
    expect(glassWallpaperPlacement(display, window, zoomFactor)).toEqual(placement);
  });
});
