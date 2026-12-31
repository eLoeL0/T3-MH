import { isProjectFaviconFallbackUrl } from "@t3tools/shared/projectFavicon";
import * as Atom from "effect/reactivity/Atom";

import { deriveProjectIdentity } from "../../projectIdentity";
import { projectFaviconUrlAtom } from "../../state/assets";
import { threadColorCss } from "../../threadColorStore";
import type { ProjectFaviconProject } from "../ProjectFavicon";

const SIDE = 16;

/** The colour of a picture as CSS. A strong pixel counts more, so white and black do not wash it
 *  out. A grey picture has none. */
export function averageColor(rgba: Uint8ClampedArray): string | null {
  let seen = 0;
  let strong = 0;
  const sum = [0, 0, 0];
  for (let at = 0; at < rgba.length; at += 4) {
    const rgb = [rgba[at]!, rgba[at + 1]!, rgba[at + 2]!];
    const alpha = rgba[at + 3]! / 255;
    const weight = (alpha * (Math.max(...rgb) - Math.min(...rgb))) / 255;
    seen += alpha;
    strong += weight;
    rgb.forEach((value, index) => (sum[index]! += value * weight));
  }
  if (seen === 0 || strong / seen < 0.03) return null;
  return `rgb(${sum.map((value) => Math.round(value / strong)).join(" ")})`;
}

/** Null until the picture is there, and for one that the browser does not let us read. */
const pictureTintAtom = Atom.family((src: string) =>
  Atom.make<string | null>((get) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.addEventListener("load", () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = SIDE;
      const context = canvas.getContext("2d");
      if (context === null) return;
      context.drawImage(image, 0, 0, SIDE, SIDE);
      get.setSelf(averageColor(context.getImageData(0, 0, SIDE, SIDE).data));
    });
    image.src = src;
    return null;
  }).pipe(Atom.keepAlive, Atom.withLabel("coordinator:picture-tint")),
);

const emojiPicture = (emoji: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIDE}" height="${SIDE}"><text y="13" font-size="14">${emoji}</text></svg>`,
  )}`;

/** The colour of the icon that `ProjectFavicon` shows for these projects, the first one first. */
export const projectTintAtom = Atom.family((projects: ReadonlyArray<ProjectFaviconProject>) =>
  Atom.make((get): string | null => {
    for (const { projectIcon, environmentId, workspaceRoot, faviconPath } of projects) {
      if (projectIcon?.kind === "emoji")
        return get(pictureTintAtom(emojiPicture(projectIcon.emoji)));
      if (projectIcon) return threadColorCss(projectIcon.color);
      const src = get(projectFaviconUrlAtom({ environmentId, cwd: workspaceRoot, faviconPath }));
      if (src && !isProjectFaviconFallbackUrl(src)) return get(pictureTintAtom(src));
    }
    const [project] = projects;
    return project ? threadColorCss(deriveProjectIdentity(project.title).color) : null;
  }).pipe(Atom.withLabel("coordinator:project-tint")),
);
