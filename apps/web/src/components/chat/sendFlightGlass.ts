import {
  insetBox,
  type Corners,
  type RoundBox,
  type SendGooFrame,
  type SkinPoint,
} from "./sendFlightGoo";
import { mix, smooth } from "./sendFlightMotion";

const SVG = "http://www.w3.org/2000/svg";
/** How deep the opening for the goo cuts into the composer: its border and the light line below. */
const BORDER_DEPTH = 2.5;

/** The composer's glass and border as the theme draws them. */
export interface ComposerGlass {
  readonly color: string;
  readonly filter: string;
  readonly blurPx: number;
  readonly line: string;
}

type Point = readonly [x: number, y: number];

const fixed = (value: number) => value.toFixed(2);
const pathOf = (points: readonly Point[]) =>
  `M${points.map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join("L")}`;
/** The outline runs through the middle of the border. `by` moves it out to the edge, or in. */
const grown = (points: readonly SkinPoint[], by: number): Point[] =>
  points.map((point) => [point.x + by * point.nx, point.y + by * point.ny]);
const moved = (points: readonly Point[], x: number, y: number): Point[] =>
  points.map((point) => [point[0] - x, point[1] - y]);

function boxPath({ l, t, r, b, radii: [tl, tr, br, bl] }: RoundBox) {
  const arc = (radius: number, x: number, y: number) =>
    `A${radius} ${radius} 0 0 1 ${fixed(x)} ${fixed(y)}`;
  return [
    `M${fixed(l + tl)} ${fixed(t)}H${fixed(r - tr)}${arc(tr, r, t + tr)}`,
    `V${fixed(b - br)}${arc(br, r - br, b)}H${fixed(l + bl)}${arc(bl, l, b - bl)}`,
    `V${fixed(t + tl)}${arc(tl, l + tl, t)}Z`,
  ].join("");
}

let maskCount = 0;

/**
 * Paints the goo as glass. Two sheets of glass on top of each other would show, so the composer,
 * the goo and the message are one sheet that stands in for the composer's own glass. When the
 * bridge breaks, the message gets a sheet of its own, which turns into the solid bubble.
 */
export function createSendGlass(input: {
  readonly layer: HTMLElement;
  readonly shell: HTMLElement;
  readonly host: HTMLElement;
  readonly glass: ComposerGlass;
  readonly composerRadius: number;
  readonly radii: Corners;
  readonly bubbleColor: string;
}) {
  const { layer, shell, host, glass, composerRadius, radii, bubbleColor } = input;
  const doc = layer.ownerDocument;
  const svg = doc.createElementNS(SVG, "svg");
  svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
  // Chromium leaves the blur uncut by `clip-path` when a parent clips with round corners.
  const createPane = (parent: HTMLElement) => {
    const element = doc.createElement("div");
    const mask = doc.createElementNS(SVG, "mask");
    const shape = doc.createElementNS(SVG, "path");
    maskCount += 1;
    mask.id = `send-flight-mask-${maskCount}`;
    mask.style.setProperty("mask-type", "alpha");
    mask.append(shape);
    svg.append(mask);
    element.setAttribute("aria-hidden", "true");
    element.style.display = "none";
    parent.prepend(element);
    const cut = `mask:url(#${mask.id});-webkit-backdrop-filter:${glass.filter};backdrop-filter:${glass.filter}`;
    return {
      element,
      draw: (path: string, css: string) => {
        shape.setAttribute("d", path);
        element.style.cssText = `position:absolute;pointer-events:none;${cut};${css}`;
      },
    };
  };
  const createLine = () => {
    const line = doc.createElementNS(SVG, "path");
    line.setAttribute("fill", "none");
    line.setAttribute("stroke-linejoin", "round");
    line.style.stroke = glass.line;
    svg.append(line);
    return line;
  };
  const sheet = createPane(shell);
  const plate = createPane(layer);
  layer.append(svg);
  const sheetLine = createLine();
  const plateLine = createLine();
  // The blur needs to know what is around the shape.
  const margin = 2 * glass.blurPx;
  let ownsComposer = true;

  const restComposer = () => {
    sheet.element.style.display = "none";
    sheetLine.setAttribute("d", "");
    if (!ownsComposer) return;
    delete shell.dataset.sendGoo;
    host.style.clipPath = "";
  };

  const drawComposer = (
    { base, foot }: Pick<SendGooFrame, "base" | "foot">,
    hostBottom: number,
    below: number,
  ) => {
    if (!foot || !ownsComposer) return restComposer();
    const { outline, lifted } = foot;
    const first = lifted[0]!;
    const last = lifted.at(-1)!;
    const left = base.l - 0.5;
    const width = base.r - base.l + 1;
    const round = composerRadius;
    sheetLine.setAttribute("d", pathOf(grown(lifted, 0)));

    // The margin grows with the goo, so the glass does not jump when it starts.
    const peak = Math.min(...lifted.map((point) => point.y));
    const around = margin * smooth((base.t - peak) / 24);
    const top = Math.floor(peak - around);
    const height = hostBottom - top;
    const corner = `A${round} ${round} 0 0 1`;
    sheet.draw(
      `${pathOf(moved(grown(outline, 0.5), left - around, top))}V${height - round}${corner} ${around + width - round} ${height}H${around + round}${corner} ${around} ${height - round}Z`,
      `height:${height}px;left:${-around}px;right:${-around}px;bottom:${below}px;background:${glass.color}`,
    );
    shell.dataset.sendGoo = "";

    // The composer's own border opens where the goo stands.
    const intoCorner = (point: SkinPoint, side: -1 | 1): Point[] => {
      const x = side < 0 ? base.l + round : base.r - round;
      const y = base.t + round;
      if ((point.x - x) * side <= 0) return [];
      const from = Math.atan2(point.y - y, (point.x - x) * side);
      return Array.from({ length: 9 }, (_, step) => {
        const angle = mix(from, -Math.PI / 2, step / 8);
        const reach = round - BORDER_DEPTH;
        return [x + side * reach * Math.cos(angle), y + reach * Math.sin(angle)];
      });
    };
    const above = base.t - 400;
    const [firstOut, lastOut] = grown([first, last], 3) as [Point, Point];
    const [firstIn, lastIn] = grown([first, last], -BORDER_DEPTH) as [Point, Point];
    const opening: Point[] = [
      [firstOut[0], above],
      firstOut,
      firstIn,
      ...intoCorner(first, -1),
      ...intoCorner(last, 1).toReversed(),
      lastIn,
      lastOut,
      [lastOut[0], above],
    ];
    const hostTop = base.t - 0.5;
    const everything = `M-99 -99H${width + 99}V${hostBottom - hostTop + 99}H-99Z`;
    host.style.clipPath = `path(evenodd, "${everything}${pathOf(moved(opening, left, hostTop))}Z")`;
  };

  const drawMessage = (frame: SendGooFrame) => {
    // A newer message can have taken the composer, and then this one needs its own card.
    const message = frame.message ?? (ownsComposer ? null : { outline: null, solid: 0 });
    if (!message) {
      plate.element.style.display = "none";
      plateLine.setAttribute("d", "");
      return;
    }
    const { outline, solid } = message;
    const card = { ...insetBox(frame.card, -0.5), radii };
    const width = card.r - card.l;
    const height = card.b - card.t;
    if (solid === 1) {
      plateLine.setAttribute("d", "");
      plate.element.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;transform:translate(${fixed(card.l)}px,${fixed(card.t)}px);border-radius:${radii.map((radius) => `${radius}px`).join(" ")};background:${bubbleColor}`;
      return;
    }
    const x = card.l - margin;
    const y = card.t - margin;
    const deepest = outline ? Math.max(...outline.map((point) => point.y)) : card.b;
    const local = { ...card, l: margin, t: margin, r: card.r - x, b: card.b - y };
    plate.draw(
      outline ? `${pathOf(moved(grown(outline, 0.5), x, y))}Z` : boxPath(local),
      `left:0;top:0;width:${Math.ceil(width + 2 * margin)}px;height:${Math.ceil(deepest - y + margin)}px;transform:translate(${fixed(x)}px,${fixed(y)}px);background:color-mix(in srgb,${bubbleColor} ${fixed(solid * 100)}%,${glass.color})`,
    );
    plateLine.setAttribute("d", outline ? `${pathOf(grown(outline, 0))}Z` : boxPath(frame.card));
    plateLine.setAttribute("stroke-opacity", (1 - solid).toFixed(3));
  };

  return {
    /** `hostBottom` is the composer's lower edge, and `below` what the shell shows under it. */
    draw: (frame: SendGooFrame, hostBottom: number, below: number) => {
      drawComposer(frame, hostBottom, below);
      drawMessage(frame);
    },
    /** Gives the composer its own glass back. The message flies on with a card of its own. */
    leaveComposer: () => {
      restComposer();
      ownsComposer = false;
    },
    remove: () => {
      restComposer();
      for (const element of [svg, sheet.element, plate.element]) element.remove();
    },
  };
}
