import { describe, expect, it } from "vite-plus/test";

import { planSendFlight, SEND_FLIGHT_BOUNCE_PX, SEND_FLIGHT_MS } from "./sendFlightMotion";

describe("planSendFlight", () => {
  it.each([
    { name: "a short message in a long chat", x: 640, y: 600, width: 94, height: 46 },
    { name: "a wide message", x: 150, y: 420, width: 589, height: 92 },
    { name: "a tall message", x: 400, y: 300, width: 480, height: 360 },
    { name: "a message that lands right above", x: 500, y: 60, width: 94, height: 46 },
  ])(
    "$name leaves at rest, passes its place by the bounce and settles without a jump",
    (travel) => {
      const flight = planSendFlight(travel);
      expect(flight.at(0)).toEqual({ x: 1, y: 1, calm: 1, scale: 1 });
      expect(flight.at(SEND_FLIGHT_MS)).toEqual({ x: 0, y: 0, calm: 0, scale: 1 });

      const steps = Array.from({ length: SEND_FLIGHT_MS + 1 }, (_, ms) => flight.at(ms));
      const passedPx = -Math.min(...steps.map((step) => step.y)) * travel.y;
      expect(passedPx).toBeGreaterThan(SEND_FLIGHT_BOUNCE_PX * 0.9);
      expect(passedPx).toBeLessThan(SEND_FLIGHT_BOUNCE_PX * 1.1);

      const speeds = steps.slice(1).map((step, ms) => (steps[ms]!.y - step.y) * travel.y);
      const kicks = speeds.slice(1).map((speed, ms) => Math.abs(speed - speeds[ms]!));
      const fastest = Math.max(...speeds);
      expect(speeds[0]).toBeLessThan(fastest / 20);
      expect(Math.max(...kicks)).toBeLessThan(fastest / 10);
      for (const [ms, step] of steps.slice(1).entries()) {
        expect(step.calm).toBeLessThanOrEqual(steps[ms]!.calm);
        expect(step.x).toBeLessThanOrEqual(steps[ms]!.x);
      }
    },
  );
});
