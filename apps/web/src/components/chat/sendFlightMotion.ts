/** How long a sent message takes from the composer to its place in the list. */
export const SEND_FLIGHT_MS = 600;
/** How far the message runs past its place before it settles, in px. */
export const SEND_FLIGHT_BOUNCE_PX = 4;

/** The parts of the way that are left, 1 at the composer and 0 at the bubble. */
export interface SendFlightStep {
  readonly x: number;
  /** Below zero while the message is past its place. */
  readonly y: number;
  /** The same without the bounce, for everything that must stop at its place. */
  readonly calm: number;
  readonly scale: number;
}

export interface SendFlightTravel {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), high);
export const mix = (from: number, to: number, part: number) => from + (to - from) * part;
export const smooth = (part: number) => (1 - Math.cos(Math.PI * clamp(part, 0, 1))) / 2;

const TURN = 2 * Math.PI;
/** What is left for a critically damped spring at `w`, its time in units of response / 2π. */
const springLeft = (w: number) => (1 + w) * Math.exp(-w);
/** What the spring has left at `end` is spread over the way, so that it arrives without a step. */
const settled = (left: number, end: number) => (left - end) / (1 - end);

// Fitted to a 60 fps recording of a native iMessage-style chat: up a 0.27 s spring, sideways a
// 0.11 s one, and the bubble shrinks by about 13 pt at 130 ms and is back at 340 ms.
const UP_RESPONSE = 0.27;
const SIDEWAYS_RESPONSE = 0.11;
const SPRING_END = 1.42 * TURN;
const DIP_LOW = (0.13 / UP_RESPONSE) * TURN;
const DIP_BACK = (0.34 / UP_RESPONSE) * TURN;

/**
 * The spring that lifts the message, with just enough less damping to run `past` of the way over
 * its place. The bounce is the speed that is left, not a second movement.
 */
function liftingSpring(past: number) {
  const depth = -Math.log(past);
  const damping = depth / Math.hypot(Math.PI, depth);
  const swing = Math.sqrt(1 - damping * damping);
  const fastest = Math.acos(damping) / swing;
  const fade = Math.exp(-damping * fastest);
  return {
    left: (w: number) =>
      Math.exp(-damping * w) * (Math.cos(swing * w) + (damping / swing) * Math.sin(swing * w)),
    /** Where it moves fastest: the time, the way behind it, and the speed. */
    fastest,
    way: 1 - 2 * damping * fade,
    speed: fade,
    arrives: (Math.PI - Math.acos(damping)) / swing,
    /** When a swing of `px` is down to half a pixel. */
    restsAt: (px: number) => Math.log(Math.max(2, (2 * px) / swing)) / damping,
  };
}

/** The time at which the spring without a bounce has the same way left. */
function calmTimeOf(left: number) {
  if (left >= 1) return 0;
  let low = 0;
  let high = 20;
  for (let round = 0; round < 30; round += 1) {
    const middle = (low + high) / 2;
    if (springLeft(middle) > left) low = middle;
    else high = middle;
  }
  return low;
}

const bezier = (first: number, second: number) => (k: number) =>
  3 * (1 - k) ** 2 * k * first + 3 * (1 - k) * k * k * second + k ** 3;
// in-out-circ, cubic-bezier(.785, .135, .15, .86), and the point where it is fastest.
const circTime = bezier(0.785, 0.15);
const circWay = bezier(0.135, 0.86);
const CIRC_FASTEST = 0.48986;
/** Its speed there, with the time and the way up to that point as 1. */
const CIRC_SPEED = 4.624;
const START_STEPS = 240;

/**
 * Starts like in-out-circ and lands like the spring. Both have one fastest point, where nothing
 * pushes, and they are joined there with the same speed. Changes the speed, never the path.
 */
function planClock(spring: ReturnType<typeof liftingSpring>, end: number) {
  const startLength = (CIRC_SPEED * spring.way) / spring.speed;
  const times = [0];
  let k = 0;
  for (let step = 1; step <= START_STEPS; step += 1) {
    const w = (step / START_STEPS) * spring.fastest;
    const way = ((1 - spring.left(w)) / spring.way) * circWay(CIRC_FASTEST);
    let high = CIRC_FASTEST;
    for (let round = 0; round < 24; round += 1) {
      const middle = (k + high) / 2;
      if (circWay(middle) < way) k = middle;
      else high = middle;
    }
    times.push((startLength * circTime(k)) / circTime(CIRC_FASTEST));
  }
  const unitMs = SEND_FLIGHT_MS / (startLength + end - spring.fastest);
  const springTimeAt = (ms: number) => {
    const time = ms / unitMs;
    if (time >= startLength) return spring.fastest + time - startLength;
    let low = 0;
    let high = START_STEPS;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (times[middle]! <= time) low = middle;
      else high = middle;
    }
    const part = (time - times[low]!) / (times[high]! - times[low]!);
    return ((low + part) / START_STEPS) * spring.fastest;
  };
  return { unitMs, springTimeAt };
}

/** Both springs get slower with the distance, because a desktop chat is wider than a phone. */
export function planSendFlight(travel: SendFlightTravel) {
  const sideways = SIDEWAYS_RESPONSE * clamp(Math.sqrt(travel.x / 190), 1, 2);
  const up = UP_RESPONSE + 0.09 * clamp((travel.y - 70) / 630, 0, 1);
  const depth = Math.min(0.14, 13 / Math.max(travel.width, travel.height * 1.5));
  const spring = liftingSpring(
    SEND_FLIGHT_BOUNCE_PX / Math.max(travel.y, SEND_FLIGHT_BOUNCE_PX * 3),
  );
  const end = Math.max(SPRING_END, spring.restsAt(travel.y));
  const { unitMs, springTimeAt } = planClock(spring, end);
  const at = (ms: number): SendFlightStep => {
    if (ms >= SEND_FLIGHT_MS) return { x: 0, y: 0, calm: 0, scale: 1 };
    const w = springTimeAt(Math.max(0, ms));
    const y = settled(spring.left(w), spring.left(end));
    if (w >= spring.arrives) return { x: 0, y, calm: 0, scale: 1 };
    // Until it arrives, the message keeps the path that it has without a bounce.
    const calm = calmTimeOf(spring.left(w));
    const dip =
      calm < DIP_LOW ? smooth(calm / DIP_LOW) : 1 - smooth((calm - DIP_LOW) / (DIP_BACK - DIP_LOW));
    const x = springLeft((calm * up) / sideways);
    return {
      x: Math.max(0, settled(x, springLeft((SPRING_END * up) / sideways))),
      y,
      calm: Math.max(0, y),
      scale: 1 - depth * dip,
    };
  };
  return {
    at,
    /** 8 ms at the recording's own speed: how far the foot of the bridge is behind the card. */
    lagMs: (0.008 * TURN * unitMs) / up,
  };
}
