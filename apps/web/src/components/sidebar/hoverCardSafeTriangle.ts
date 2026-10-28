export interface HoverCardPoint {
  readonly x: number;
  readonly y: number;
}

export interface HoverCardRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const SAFE_TRIANGLE_TOLERANCE_PX = 8;
const TRANSIT_REST_MS = 400;

function cross(origin: HoverCardPoint, a: HoverCardPoint, b: HoverCardPoint): number {
  return (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
}

export function isPointInSafeTriangle(
  point: HoverCardPoint,
  apex: HoverCardPoint,
  cardRect: HoverCardRect,
  tolerancePx: number,
): boolean {
  const nearX = apex.x < cardRect.left ? cardRect.left : cardRect.right;
  const top = { x: nearX, y: cardRect.top - tolerancePx };
  const bottom = { x: nearX, y: cardRect.bottom + tolerancePx };
  const d1 = cross(apex, top, point);
  const d2 = cross(top, bottom, point);
  const d3 = cross(bottom, apex, point);
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNegative && hasPositive);
}

function isPointInRect(point: HoverCardPoint, rect: HoverCardRect): boolean {
  return (
    point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
  );
}

let activeTransit: { readonly ownerKey: string; readonly end: () => void } | null = null;

export function isHoverCardTransitActive(ownerKey: string): boolean {
  return activeTransit?.ownerKey === ownerKey;
}

export function startHoverCardTransit(input: {
  ownerKey: string;
  from: HoverCardPoint;
  card: HTMLElement;
  list: HTMLElement;
  onAbandon: () => void;
}): void {
  activeTransit?.end();
  const { ownerKey, card, list, onAbandon } = input;
  const doc = list.ownerDocument;
  const listeners = new AbortController();
  const previousPointerEvents = list.style.pointerEvents;
  let apex = input.from;
  let restTimer: ReturnType<typeof setTimeout> | undefined;

  const transit = {
    ownerKey,
    end() {
      if (activeTransit !== transit) return;
      activeTransit = null;
      clearTimeout(restTimer);
      listeners.abort();
      list.style.pointerEvents = previousPointerEvents;
    },
  };
  const abandon = () => {
    if (activeTransit !== transit) return;
    transit.end();
    onAbandon();
  };
  const restartRestTimer = () => {
    clearTimeout(restTimer);
    restTimer = setTimeout(abandon, TRANSIT_REST_MS);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!card.isConnected) {
      transit.end();
      return;
    }
    const point = { x: event.clientX, y: event.clientY };
    if (Math.abs(point.x - apex.x) < 1 && Math.abs(point.y - apex.y) < 1) return;
    const cardRect = card.getBoundingClientRect();
    if (isPointInRect(point, cardRect)) {
      transit.end();
      return;
    }
    if (isPointInSafeTriangle(point, apex, cardRect, SAFE_TRIANGLE_TOLERANCE_PX)) {
      apex = point;
      restartRestTimer();
      return;
    }
    abandon();
  };
  // The browser hit-tests before pointerleave runs, so the first crossed row still gets this move's mouseenter.
  const blockListMouseEnter = (event: MouseEvent) => {
    if (event.target instanceof Node && list.contains(event.target)) event.stopPropagation();
  };

  activeTransit = transit;
  list.style.pointerEvents = "none";
  const signal = listeners.signal;
  doc.addEventListener("pointermove", onPointerMove, { capture: true, passive: true, signal });
  doc.addEventListener("mouseenter", blockListMouseEnter, { capture: true, signal });
  doc.addEventListener("pointerdown", abandon, { capture: true, signal });
  doc.defaultView?.addEventListener("blur", abandon, { signal });
  restartRestTimer();
}
