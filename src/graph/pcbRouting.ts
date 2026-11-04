import { Position, type XYPosition } from '@xyflow/react';

/**
 * Routes edges like traces on a circuit board (PCB):
 *
 * 1. Traces run only horizontally or vertically. No curves.
 * 2. No 90° corners: every bend is chamfered at 45°.
 * 3. A trace leaves and enters a pad straight, through a short stub.
 * 4. Clearance: traces never cross other nodes. They detour around them.
 * 5. Detouring traces get separate lanes so parallel traces don't overlap.
 *
 * Trace width and colour (rule 6: consistent width) live in styles.css.
 */
export const PCB_RULES = {
  /** Straight run out of / into a pad before the first bend. */
  stub: 20,
  /** Length cut off each corner to make the 45° bend. */
  chamfer: 12,
  /** Minimum gap between a trace and a node it is routed around. */
  clearance: 16,
  /** Gap between parallel detouring traces. */
  laneSpacing: 10,
} as const;

export type Rect = { x: number; y: number; width: number; height: number };

export type Pad = { point: XYPosition; side: Position };

export type RouteOptions = {
  /** Nodes the trace must not cross (everything except its own two nodes). */
  obstacles?: Rect[];
  /** The trace's own two nodes. A detour must clear these as well. */
  ends?: Rect[];
  /** Lane number, so detouring traces sit side by side instead of overlapping. */
  lane?: number;
};

/** Returns the trace as a list of points, already chamfered at 45°. */
export function routeTrace(from: Pad, to: Pad, options: RouteOptions = {}): XYPosition[] {
  // The router works with pads facing up or down. Left/right pads are handled
  // by swapping x and y, routing, and swapping back.
  if (!isVertical(from.side)) {
    const swapped: RouteOptions = {
      obstacles: (options.obstacles ?? []).map(transposeRect),
      ends: (options.ends ?? []).map(transposeRect),
      lane: options.lane ?? 0,
    };
    return routeTrace(transposePad(from), transposePad(to), swapped).map(transpose);
  }

  return chamfer(simplify(orthogonalRoute(from, to, options)));
}

/** Builds an SVG path string from trace points. */
export function toSvgPath(points: XYPosition[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
}

// ---------------------------------------------------------------------------
// Routing (pads facing up/down)
// ---------------------------------------------------------------------------

function orthogonalRoute(from: Pad, to: Pad, options: RouteOptions): XYPosition[] {
  const { obstacles = [], ends = [], lane = 0 } = options;
  const start = from.point;
  const end = to.point;
  const startStub = stubPoint(from);
  const endStub = stubPoint(to);

  // Mixed pads (e.g. bottom → left): one bend between the two stubs. Try both
  // corners and keep the first that doesn't cut through any node, including
  // the trace's own two nodes (that would mean doubling back over itself).
  if (!isVertical(to.side)) {
    const blockers = [...obstacles, ...ends];
    const corners = [
      { x: startStub.x, y: endStub.y },
      { x: endStub.x, y: startStub.y },
    ];
    for (const corner of corners) {
      const middle = [startStub, corner, endStub];
      if (!middle.some((p, i) => i > 0 && blockers.some((r) => crosses(middle[i - 1]!, p, r)))) {
        return [start, ...middle, end];
      }
    }
    return [start, startStub, corners[0]!, endStub, end];
  }

  // Preferred route is a "Z": down, across, down. The horizontal run must sit
  // past both stubs, so work out which heights are allowed.
  const minY = Math.max(
    from.side === Position.Bottom ? startStub.y : -Infinity,
    to.side === Position.Bottom ? endStub.y : -Infinity,
  );
  const maxY = Math.min(
    from.side === Position.Top ? startStub.y : Infinity,
    to.side === Position.Top ? endStub.y : Infinity,
  );

  const isClear = (route: XYPosition[]) =>
    !route.some((p, i) => i > 0 && obstacles.some((r) => crosses(route[i - 1]!, p, r)));

  if (minY <= maxY) {
    // Try the horizontal run halfway, then hugging either end. First clear one wins.
    const heights = [(start.y + end.y) / 2, startStub.y, endStub.y].map((y) => clamp(y, minY, maxY));
    for (const runY of heights) {
      const zRoute = [start, { x: start.x, y: runY }, { x: end.x, y: runY }, end];
      if (isClear(zRoute)) return zRoute;
    }
  }

  // Otherwise detour around everything in the way, on whichever side is shorter.
  const top = Math.min(startStub.y, endStub.y);
  const bottom = Math.max(startStub.y, endStub.y);
  const inTheWay = [...ends, ...obstacles].filter((r) => r.y < bottom && r.y + r.height > top);
  const gap = PCB_RULES.clearance + lane * PCB_RULES.laneSpacing;
  const detour = (laneX: number) => [
    start,
    startStub,
    { x: laneX, y: startStub.y },
    { x: laneX, y: endStub.y },
    endStub,
    end,
  ];
  const right = detour(Math.max(start.x, end.x, ...inTheWay.map((r) => r.x + r.width)) + gap);
  const left = detour(Math.min(start.x, end.x, ...inTheWay.map((r) => r.x)) - gap);

  return length(left) < length(right) ? left : right;
}

/** Total length of a trace, in canvas pixels. */
export function traceLength(points: XYPosition[]): number {
  return length(points);
}

function length(points: XYPosition[]): number {
  return points.reduce((sum, p, i) => (i === 0 ? 0 : sum + distance(points[i - 1]!, p)), 0);
}

function stubPoint({ point, side }: Pad): XYPosition {
  const offset = PCB_RULES.stub;
  switch (side) {
    case Position.Top:
      return { x: point.x, y: point.y - offset };
    case Position.Bottom:
      return { x: point.x, y: point.y + offset };
    case Position.Left:
      return { x: point.x - offset, y: point.y };
    case Position.Right:
      return { x: point.x + offset, y: point.y };
  }
}

/** True if an axis-aligned segment passes through a node plus its clearance. */
function crosses(a: XYPosition, b: XYPosition, rect: Rect): boolean {
  const c = PCB_RULES.clearance;
  const left = rect.x - c;
  const right = rect.x + rect.width + c;
  const top = rect.y - c;
  const bottom = rect.y + rect.height + c;
  const overlaps = (a1: number, a2: number, lo: number, hi: number) =>
    Math.max(Math.min(a1, a2), lo) < Math.min(Math.max(a1, a2), hi);

  return a.x === b.x
    ? a.x > left && a.x < right && overlaps(a.y, b.y, top, bottom)
    : a.y > top && a.y < bottom && overlaps(a.x, b.x, left, right);
}

// ---------------------------------------------------------------------------
// Clean-up and 45° chamfering
// ---------------------------------------------------------------------------

/** Drops repeated points and points in the middle of a straight run. */
function simplify(points: XYPosition[]): XYPosition[] {
  const unique = points.filter((p, i) => i === 0 || !samePoint(p, points[i - 1]!));
  return unique.filter((p, i) => {
    const prev = unique[i - 1];
    const next = unique[i + 1];
    if (!prev || !next) return true;
    return !((prev.x === p.x && p.x === next.x) || (prev.y === p.y && p.y === next.y));
  });
}

/**
 * Replaces each 90° corner with a 45° diagonal. Cutting the same length off
 * both sides of a right angle always gives exactly 45°.
 */
function chamfer(points: XYPosition[]): XYPosition[] {
  if (points.length < 3) return points;
  const result: XYPosition[] = [points[0]!];

  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]!;
    const corner = points[i]!;
    const next = points[i + 1]!;
    // Never cut more than half a segment, so neighbouring chamfers can't overlap.
    const cut = Math.min(PCB_RULES.chamfer, distance(prev, corner) / 2, distance(corner, next) / 2);
    result.push(moveToward(corner, prev, cut), moveToward(corner, next, cut));
  }

  result.push(points[points.length - 1]!);
  return result;
}

// ---------------------------------------------------------------------------
// Small geometry helpers
// ---------------------------------------------------------------------------

const isVertical = (side: Position) => side === Position.Top || side === Position.Bottom;
const clamp = (value: number, lo: number, hi: number) => Math.min(Math.max(value, lo), hi);
const samePoint = (a: XYPosition, b: XYPosition) => a.x === b.x && a.y === b.y;
const distance = (a: XYPosition, b: XYPosition) => Math.hypot(b.x - a.x, b.y - a.y);

function moveToward(from: XYPosition, to: XYPosition, by: number): XYPosition {
  const length = distance(from, to);
  if (length === 0) return from;
  return { x: from.x + ((to.x - from.x) / length) * by, y: from.y + ((to.y - from.y) / length) * by };
}

const transpose = (p: XYPosition): XYPosition => ({ x: p.y, y: p.x });
const transposeRect = (r: Rect): Rect => ({ x: r.y, y: r.x, width: r.height, height: r.width });

const SWAPPED_SIDE: Record<Position, Position> = {
  [Position.Top]: Position.Left,
  [Position.Left]: Position.Top,
  [Position.Bottom]: Position.Right,
  [Position.Right]: Position.Bottom,
};
const transposePad = (pad: Pad): Pad => ({ point: transpose(pad.point), side: SWAPPED_SIDE[pad.side] });
