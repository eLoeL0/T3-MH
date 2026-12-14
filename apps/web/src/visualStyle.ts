import { VisualStyle } from "@t3tools/contracts/settings";
import { isElectron } from "./env";
import { startGlassWallpaper } from "./glassWallpaper";
import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";
import { setForcedTheme } from "./hooks/useTheme";
import { isMacPlatform } from "./lib/utils";

// Only the macOS desktop window is see-through, so only it can show the glass style.
export const HAS_GLASS_WINDOW = isElectron && isMacPlatform(navigator.platform);

// Client settings load asynchronously; this copy lets launch paint the chosen style at once.
const VISUAL_STYLE_STORAGE_KEY = "t3code:visual-style";

let appliedStyle: VisualStyle | null = null;
let stopGlassWallpaper: (() => void) | null = null;

export function readStoredVisualStyle(): VisualStyle {
  return readLocalStorageValue(VISUAL_STYLE_STORAGE_KEY, "official", VisualStyle);
}

/** Turns the glass shell (index.css) and its wallpaper layer on or off. */
export function applyVisualStyle(style: VisualStyle): void {
  if (!HAS_GLASS_WINDOW) return;
  const next = style;
  if (next === appliedStyle) return;
  appliedStyle = next;
  writeLocalStorageValue(VISUAL_STYLE_STORAGE_KEY, next, "official", VisualStyle);
  setForcedTheme(next === "glass" ? "system" : null);
  const root = document.documentElement;
  if (next === "glass") {
    root.dataset.glassShell = "";
    if (window.desktopBridge && stopGlassWallpaper === null) {
      stopGlassWallpaper = startGlassWallpaper(window.desktopBridge);
    }
    return;
  }
  delete root.dataset.glassShell;
  stopGlassWallpaper?.();
  stopGlassWallpaper = null;
}
