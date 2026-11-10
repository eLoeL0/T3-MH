import type {
  DesktopBridge,
  DesktopGlassWallpaperEvent,
  DesktopScreenRect,
} from "@t3tools/contracts";

const BLUR_PX = 25;
const SATURATION = 2.15;
// The blur hides any detail a full-resolution canvas would keep.
const RENDER_SCALE = 0.5;
const OVERSCAN_PX = 3 * BLUR_PX;

type GlassWallpaperBridge = Pick<DesktopBridge, "watchGlassWallpaper" | "getWindowZoomFactor">;
type GlassGeometry = Extract<DesktopGlassWallpaperEvent, { type: "geometry" }>;

/** Where the display-sized wallpaper sits inside the window viewport, in CSS px. */
export function glassWallpaperPlacement(
  display: DesktopScreenRect,
  window: DesktopScreenRect,
  zoomFactor: number,
): DesktopScreenRect {
  return {
    x: (display.x - window.x) / zoomFactor,
    y: (display.y - window.y) / zoomFactor,
    width: display.width / zoomFactor,
    height: display.height / zoomFactor,
  };
}

function drawCover(
  context: OffscreenCanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const drawnWidth = image.naturalWidth * scale;
  const drawnHeight = image.naturalHeight * scale;
  context.drawImage(
    image,
    x + (width - drawnWidth) / 2,
    y + (height - drawnHeight) / 2,
    drawnWidth,
    drawnHeight,
  );
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

async function renderBlurredWallpaper(
  image: HTMLImageElement,
  displayWidth: number,
  displayHeight: number,
): Promise<string> {
  const margin = Math.ceil(OVERSCAN_PX * RENDER_SCALE);
  const width = Math.ceil(displayWidth * RENDER_SCALE);
  const height = Math.ceil(displayHeight * RENDER_SCALE);
  const padded = new OffscreenCanvas(width + 2 * margin, height + 2 * margin);
  const paddedContext = padded.getContext("2d");
  const output = new OffscreenCanvas(width, height);
  const outputContext = output.getContext("2d");
  if (!paddedContext || !outputContext) throw new Error("2D canvas unavailable");
  // A cover-fit backdrop fills the overscan so the blur does not fade the display edges.
  drawCover(paddedContext, image, 0, 0, padded.width, padded.height);
  drawCover(paddedContext, image, margin, margin, width, height);
  outputContext.filter = `blur(${BLUR_PX * RENDER_SCALE}px) saturate(${SATURATION})`;
  outputContext.drawImage(padded, -margin, -margin);
  const blob = await output.convertToBlob({ type: "image/jpeg", quality: 0.92 });
  return URL.createObjectURL(blob);
}

function makeLayerPart(part: string): HTMLDivElement {
  const element = document.createElement("div");
  element.dataset.glassWallpaperPart = part;
  return element;
}

/**
 * Paints the desktop wallpaper under the window, blurred once per wallpaper and display size.
 * Window moves only change a compositor transform. Until a wallpaper is ready, or after the
 * desktop withdraws it, index.css keeps the native vibrancy look.
 */
export function startGlassWallpaper(bridge: GlassWallpaperBridge): void {
  const root = document.documentElement;
  const layer = document.createElement("div");
  layer.dataset.glassWallpaperLayer = "";
  layer.setAttribute("aria-hidden", "true");
  const picture = makeLayerPart("image");
  // The unblurred wallpaper under a top fade, so the window top meets the menu bar seamlessly.
  const sharp = makeLayerPart("sharp");
  const sharpPicture = document.createElement("div");
  sharp.append(sharpPicture);
  layer.append(
    picture,
    sharp,
    makeLayerPart("tint"),
    makeLayerPart("grain"),
    makeLayerPart("rim"),
    makeLayerPart("menu-bar-shade"),
  );
  document.body.prepend(layer);

  let geometry: GlassGeometry | null = null;
  let source: HTMLImageElement | null = null;
  let sourceVersion = 0;
  let renderedKey: string | null = null;
  let renderToken = 0;
  let blobUrl: string | null = null;
  let placeFrame = 0;

  const place = () => {
    placeFrame = 0;
    if (geometry === null) return;
    const placement = glassWallpaperPlacement(
      geometry.display,
      geometry.window,
      bridge.getWindowZoomFactor(),
    );
    picture.style.width = `${placement.width}px`;
    picture.style.height = `${placement.height}px`;
    picture.style.transform = `translate3d(${placement.x}px, ${placement.y}px, 0)`;
    sharpPicture.style.width = picture.style.width;
    sharpPicture.style.height = picture.style.height;
    sharpPicture.style.transform = picture.style.transform;
    if (geometry.underMenuBar) layer.dataset.underMenuBar = "";
    else delete layer.dataset.underMenuBar;
  };
  const schedulePlace = () => {
    if (placeFrame === 0) placeFrame = requestAnimationFrame(place);
  };

  const withdraw = () => {
    renderToken += 1;
    renderedKey = null;
    delete root.dataset.glassWallpaper;
    picture.style.backgroundImage = "";
    sharpPicture.style.backgroundImage = "";
    if (blobUrl !== null) URL.revokeObjectURL(blobUrl);
    blobUrl = null;
  };

  const render = async () => {
    const image = source;
    if (image === null || geometry === null) return;
    const { width, height } = geometry.display;
    const key = `${sourceVersion}:${width}x${height}`;
    if (key === renderedKey) return;
    renderedKey = key;
    const token = ++renderToken;
    const url = await renderBlurredWallpaper(image, width, height);
    // Decode before swapping so the layer never shows an empty frame.
    await loadImage(url);
    if (token !== renderToken) {
      URL.revokeObjectURL(url);
      return;
    }
    picture.style.backgroundImage = `url("${url}")`;
    sharpPicture.style.backgroundImage = `url("${image.src}")`;
    if (blobUrl !== null) URL.revokeObjectURL(blobUrl);
    blobUrl = url;
    root.dataset.glassWallpaper = "ready";
  };
  const renderOrWithdraw = () => {
    render().catch((error: unknown) => {
      console.warn("Glass wallpaper could not render; keeping native vibrancy.", error);
      withdraw();
    });
  };

  const receiveWallpaper = async (dataUrl: string) => {
    const version = ++sourceVersion;
    const image = await loadImage(dataUrl);
    if (version !== sourceVersion) return;
    source = image;
    renderOrWithdraw();
  };

  bridge.watchGlassWallpaper((event) => {
    if (event.type === "geometry") {
      const displaySizeChanged =
        geometry === null ||
        geometry.display.width !== event.display.width ||
        geometry.display.height !== event.display.height;
      geometry = event;
      schedulePlace();
      if (displaySizeChanged) renderOrWithdraw();
      return;
    }
    if (event.dataUrl === null) {
      sourceVersion += 1;
      source = null;
      withdraw();
      return;
    }
    receiveWallpaper(event.dataUrl).catch((error: unknown) => {
      console.warn("Glass wallpaper could not decode; keeping native vibrancy.", error);
      withdraw();
    });
  });
  window.addEventListener("resize", schedulePlace);
}
