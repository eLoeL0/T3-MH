import type { Point, Rect, View } from "./mapLayout";

const Z_MIN = 0.35;
const Z_MAX = 1.5;
/** How fast the map comes to its goal. */
const SPRING = 9.5;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where the middle of the window is on the map, and how big the map is drawn. */
export interface CameraPose {
  readonly z: number;
  readonly cx: number;
  readonly cy: number;
}

/**
 * Moves the map without React. Each move starts from where the map is now, with the speed that it
 * has now.
 */
export class Camera {
  w = 1;
  h = 1;
  z = 1;
  cx = 0;
  cy = 0;
  bounds: Rect = { x: 0, y: 0, w: 1, h: 1 };
  /** The user moved the map with their own hand. */
  touched = false;
  private readonly world: HTMLElement;
  private readonly paint: (view: View) => void;
  private speed = { x: 0, y: 0, z: 0 };
  private goal: { readonly x: number; readonly y: number; readonly z: number } | null = null;
  private frame = 0;
  private last = 0;
  private rest = 0;

  constructor(world: HTMLElement, paint: (view: View) => void) {
    this.world = world;
    this.paint = paint;
  }

  get view(): View {
    return {
      z: this.z,
      x: this.w / 2 - this.cx * this.z,
      y: this.h / 2 - this.cy * this.z,
    };
  }
  /** 1 at the biggest size, -1 at the smallest. */
  get end() {
    return this.z >= Z_MAX - 0.01 ? 1 : this.z <= Z_MIN + 0.01 ? -1 : 0;
  }

  size(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.draw();
  }

  stand({ z, cx, cy }: CameraPose) {
    this.z = z;
    this.cx = cx;
    this.cy = cy;
    this.draw();
  }

  jump(view: View) {
    this.stop();
    this.set(view);
    this.draw();
  }

  fly(view: View) {
    if (prefersReducedMotion()) return this.jump(view);
    this.goal = {
      z: Math.log(view.z),
      x: (this.w / 2 - view.x) / view.z,
      y: (this.h / 2 - view.y) / view.z,
    };
    this.run();
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.goal = null;
    this.speed = { x: 0, y: 0, z: 0 };
  }

  /** Follows the hand one to one. Past the edge of the map it follows less and less. */
  pan(dx: number, dy: number, soft = true) {
    this.goal = null;
    this.touched = true;
    const pull = (to: number, from: number, inside: number) => {
      if (!soft) return inside;
      const isLeaving = to !== inside && Math.abs(to - inside) > Math.abs(from - inside);
      return isLeaving ? from + (to - from) * 0.35 : to;
    };
    const x = this.cx - dx / this.z;
    const y = this.cy - dy / this.z;
    this.cx = pull(x, this.cx, this.insideX(x));
    this.cy = pull(y, this.cy, this.insideY(y));
    this.draw();
  }

  throwAt(speedX: number, speedY: number) {
    if (prefersReducedMotion()) {
      this.cx = this.insideX(this.cx);
      this.cy = this.insideY(this.cy);
      return this.draw();
    }
    this.speed = { x: -speedX / this.z, y: -speedY / this.z, z: 0 };
    this.run();
  }

  zoom(factor: number, x: number, y: number) {
    this.stop();
    this.touched = true;
    const view = this.view;
    const z = clamp(this.z * factor, Z_MIN, Z_MAX);
    const grown = z / view.z;
    this.set({ z, x: x - (x - view.x) * grown, y: y - (y - view.y) * grown });
    this.cx = this.insideX(this.cx);
    this.cy = this.insideY(this.cy);
    this.draw();
  }

  zoomTo(factor: number) {
    this.touched = true;
    const z = clamp((this.goal ? Math.exp(this.goal.z) : this.z) * factor, Z_MIN, Z_MAX);
    this.fly({ z, x: this.w / 2 - this.cx * z, y: this.h / 2 - this.cy * z });
  }

  /** Moves only as far as it must to show a box. */
  reveal(box: Rect, top = 66, side = 24, bottom = 24) {
    const { x, y, z } = this.view;
    const left = box.x * z + x;
    const high = box.y * z + y;
    const right = left + box.w * z;
    const low = high + box.h * z;
    const dx = left < side ? side - left : Math.min(0, this.w - side - right);
    const dy = high < top ? top - high : Math.min(0, this.h - bottom - low);
    // The keyboard counts as a hand: nothing may pull the map back from the box that has the focus.
    this.touched = true;
    if (dx || dy) this.fly({ z, x: x + dx, y: y + dy });
  }

  toWorld(x: number, y: number): Point {
    const view = this.view;
    return { x: (x - view.x) / view.z, y: (y - view.y) / view.z };
  }

  /** will-change only while it moves: at rest the browser draws the text sharp again. */
  draw() {
    this.world.style.willChange = "transform";
    window.clearTimeout(this.rest);
    this.rest = window.setTimeout(() => {
      this.world.style.willChange = "";
    }, 140);
    this.paint(this.view);
  }

  destroy() {
    this.stop();
    window.clearTimeout(this.rest);
  }

  private set(view: View) {
    this.z = view.z;
    this.cx = (this.w / 2 - view.x) / view.z;
    this.cy = (this.h / 2 - view.y) / view.z;
  }
  private insideX(x: number) {
    return clamp(x, this.bounds.x, this.bounds.x + this.bounds.w);
  }
  private insideY(y: number) {
    return clamp(y, this.bounds.y, this.bounds.y + this.bounds.h);
  }

  private run() {
    if (this.frame) return;
    this.last = performance.now();
    const tick = (now: number) => {
      const seconds = clamp((now - this.last) / 1000, 0, 0.032);
      this.last = now;
      const arrived = this.goal ? this.pull(this.goal, seconds) : this.slide(seconds);
      if (arrived) this.stop();
      else this.frame = requestAnimationFrame(tick);
      this.draw();
    };
    this.frame = requestAnimationFrame(tick);
  }

  private pull(goal: { x: number; y: number; z: number }, seconds: number) {
    const { speed } = this;
    const step = (at: number, velocity: number, to: number): [number, number] => {
      const next = velocity + (-SPRING * SPRING * (at - to) - 2 * SPRING * velocity) * seconds;
      return [at + next * seconds, next];
    };
    let logZ = Math.log(this.z);
    [this.cx, speed.x] = step(this.cx, speed.x, goal.x);
    [this.cy, speed.y] = step(this.cy, speed.y, goal.y);
    [logZ, speed.z] = step(logZ, speed.z, goal.z);
    this.z = Math.exp(logZ);
    const arrived =
      Math.hypot(this.cx - goal.x, this.cy - goal.y) * this.z < 0.3 &&
      Math.abs(logZ - goal.z) < 0.0006 &&
      Math.hypot(speed.x, speed.y) * this.z < 6;
    if (arrived) {
      this.cx = goal.x;
      this.cy = goal.y;
      this.z = Math.exp(goal.z);
    }
    return arrived;
  }

  private slide(seconds: number) {
    const { speed } = this;
    this.cx += speed.x * seconds;
    this.cy += speed.y * seconds;
    const slower = Math.exp(-4.6 * seconds);
    speed.x *= slower;
    speed.y *= slower;
    const x = this.insideX(this.cx);
    const y = this.insideY(this.cy);
    if (Math.hypot(this.cx - x, this.cy - y) * this.z > 1) {
      this.goal = { x, y, z: Math.log(this.z) };
      return false;
    }
    return Math.hypot(speed.x, speed.y) * this.z < 12;
  }
}
