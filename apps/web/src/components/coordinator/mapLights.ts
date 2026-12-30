import { prefersReducedMotion } from "./mapCamera";

/** Units of the map in a second. Slow enough to see which way it goes. */
const SPEED = 640;
/** A light is four short pieces, so it bends with the line. The first is the head. */
const PIECES = 4;
/** Asking the browser for each point is slow, so each line is measured once, at points this far apart. */
const STEP = 2;
const MOST_MEASURED = 200;

interface Measured {
  readonly length: number;
  readonly points: Float32Array;
}
const measured = new Map<string, Measured>();

function measure(line: string): Measured {
  const known = measured.get(line);
  if (known) return known;
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", line);
  const length = path.getTotalLength();
  const count = Math.ceil(length / STEP);
  const points = new Float32Array(2 * (count + 1));
  for (let index = 0; index <= count; index++) {
    const point = path.getPointAtLength(Math.min(length, index * STEP));
    points[2 * index] = point.x;
    points[2 * index + 1] = point.y;
  }
  if (measured.size > MOST_MEASURED) measured.clear();
  const result = { length, points };
  measured.set(line, result);
  return result;
}

interface Pose {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly stretch: number;
  readonly at: number;
}

/**
 * One piece from the start to the end of the line, `behind` the head. Transform keyframes run
 * without the page's main thread.
 */
function trace(line: string, size: number, behind: number, up: boolean) {
  const { length, points } = measure(line);
  const all = length + PIECES * size;
  const count = Math.ceil(all / 6);
  const last = points.length / 2 - 1;
  const pointAt = (distance: number) => {
    const inside = Math.max(0, Math.min(length, distance));
    const step = (up ? length - inside : inside) / STEP;
    const from = Math.min(last, Math.floor(step));
    const to = Math.min(last, from + 1);
    // The last step of a line can be shorter than the others.
    const part =
      to === last && length % STEP
        ? Math.min(1, ((step - from) * STEP) / (length - from * STEP || 1))
        : step - from;
    return {
      x: points[2 * from]! + (points[2 * to]! - points[2 * from]!) * part,
      y: points[2 * from + 1]! + (points[2 * to + 1]! - points[2 * from + 1]!) * part,
    };
  };
  let angle = Number.NaN;
  const raw = Array.from({ length: count + 1 }, (_, index): Pose => {
    const at = (all * index) / count - behind;
    const head = pointAt(at);
    const tail = pointAt(at - size);
    const long = Math.hypot(head.x - tail.x, head.y - tail.y);
    if (long > 0.5) {
      let next = Math.atan2(head.y - tail.y, head.x - tail.x);
      while (next - angle > Math.PI) next -= 2 * Math.PI;
      while (angle - next > Math.PI) next += 2 * Math.PI;
      angle = next;
    }
    return { x: tail.x, y: tail.y, angle, stretch: long / size, at: index / count };
  });
  const firstAngle = raw.find((pose) => !Number.isNaN(pose.angle))?.angle ?? 0;
  const poses = raw.map((pose) =>
    Number.isNaN(pose.angle) ? { ...pose, angle: firstAngle } : pose,
  );
  const bends = (a: Pose, b: Pose) =>
    Math.abs(a.angle - b.angle) > 0.004 || Math.abs(a.stretch - b.stretch) > 0.004;
  return {
    ms: (all / SPEED) * 1000,
    poses: poses.filter(
      (pose, index) =>
        index === 0 ||
        index === count ||
        bends(poses[index - 1]!, pose) ||
        bends(poses[index + 1]!, pose),
    ),
  };
}

const running = new Set<() => void>();

/** The lines moved under them, so all lights end now. Their messages count as arrived. */
export function endLights() {
  for (const end of running) end();
}

/** One light for one message. It runs once from the one who writes to the one who reads. */
export function light(
  layer: HTMLElement,
  line: string,
  options: {
    readonly up: boolean;
    readonly ask: boolean;
    /** Beside an open branch: of the same project, or of another one. */
    readonly dim: "same" | "other" | null;
    readonly pen: number;
  },
  onArrive: () => void,
) {
  if (prefersReducedMotion()) return onArrive();
  const size = 11 * Math.max(1, options.pen / 2);
  const element = document.createElement("span");
  element.dataset.light = options.up ? "up" : "down";
  if (options.ask) element.dataset.ask = "";
  if (options.dim) element.dataset.dim = options.dim;
  element.style.setProperty("--size", `${size}px`);
  element.style.setProperty("--fat", `${(options.pen * 2.1).toFixed(1)}px`);
  layer.append(element);
  const end = () => {
    if (!running.delete(end)) return;
    element.remove();
    onArrive();
  };
  running.add(end);
  for (let index = 0; index < PIECES; index++) {
    const { poses, ms } = trace(line, size, index * size, options.up);
    const animation = element.appendChild(document.createElement("i")).animate(
      poses.map((pose) => ({
        offset: pose.at,
        transform: `translate(${pose.x.toFixed(1)}px,${pose.y.toFixed(1)}px) rotate(${pose.angle.toFixed(3)}rad) scaleX(${Math.max(0.001, pose.stretch).toFixed(3)}) translateY(-50%)`,
      })),
      {
        duration: Math.min(1500, Math.max(520, ms)),
        easing: "cubic-bezier(.4,0,.45,1)",
        fill: "both",
      },
    );
    if (index === PIECES - 1) animation.onfinish = end;
  }
}

/** The box that got the message answers with its edge. */
export function ping(box: Element, ask: boolean) {
  const element = document.createElement("span");
  element.dataset.ping = "";
  if (ask) element.dataset.ask = "";
  box.append(element);
  element.animate([{ opacity: 0 }, { opacity: 1, offset: 0.18 }, { opacity: 0 }], {
    duration: 900,
    easing: "ease-out",
  }).onfinish = () => element.remove();
}
