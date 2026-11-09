import { Position, type XYPosition } from '@xyflow/react';

/**
 * Routes edges like traces on a circuit board (PCB):
 *
 * 1. Traces run only horizontally or vertically. No curves.
 * 2. No 90° corners: every bend is chamfered at 45°.
 * 3. A trace leaves and enters a pad straight, through a short stub.
 * 4. Clearance: traces never cross nodes. They detour around them.
 * 5. Detouring traces get separate lanes so parallel traces don't overlap.
 * 6. Traces avoid crossing the traces they are told to avoid (e.g. the return
 *    edge of an A → B → A loop), so a round trip forms a loop, not a figure 8.
 *
 * How: build a handful of candidate routes (L, Z and detours around every
 * side), score each one, keep the cheapest. Trace width and colour live in
 * styles.css.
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

/** Scoring: anything illegal costs far more than any legal route. */
const COST = {
  doublesBack: 1e7,
  crossesNode: 1e6,
  crossesTrace: 1e4,
  bend: 25,
} as const;

export type Rect = { x: number; y: number; width: number; height: number };

export type Pad = { point: XYPosition; side: Position };

export type RouteOptions = {
  /** Nodes the trace must not cross (everything except its own two nodes). */
  obstacles?: Rect[];
  /** The trace's own two nodes. Only the stubs may touch these. */
  ends?: Rect[];
  /** Lane number, so detouring traces sit side by side instead of overlapping. */
  lane?: number;
  /** Already-routed traces this one should not cross. */
  avoid?: XYPosition[][];
};

/** Returns the best trace as a list of points, already chamfered at 45°. */
export function routeTrace(from: Pad, to: Pad, options: RouteOptions = {}): XYPosition[] {
  const { obstacles = [], ends = [], avoid = [] } = options;
  const start = from.point;
  const end = to.point;
  const startStub = stubPoint(from);
  const endStub = stubPoint(to);

  let best: XYPosition[] = [];
  let bestCost = Infinity;

  for (const middle of candidateMiddles(startStub, endStub, options)) {
    const raw = [start, startStub, ...middle, endStub, end];
    const route = chamfer(simplify(raw));

    let cost = traceLength(route) + (simplify(raw).length - 2) * COST.bend;
    if (doublesBack(raw)) cost += COST.doublesBack;
    cost += countHits(raw, obstacles) * COST.crossesNode;
    cost += countHits([startStub, ...middle, endStub], ends) * COST.crossesNode;
    cost += countTraceCrossings(route, avoid) * COST.crossesTrace;

    if (cost < bestCost) {
      bestCost = cost;
      best = route;
    }
  }
  return best;
}

/** Builds an SVG path string from trace points. */
export function toSvgPath(points: XYPosition[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
}

/** The point a given fraction (0–1) of the way along a trace. */
export function pointAlong(points: XYPosition[], fraction: number): XYPosition {
  let remaining = traceLength(points) * fraction;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const step = distance(a, b);
    if (remaining <= step) return moveToward(a, b, remaining);
    remaining -= step;
  }
  return points[points.length - 1] ?? { x: 0, y: 0 };
}

/** Total length of a trace, in canvas pixels. */
export function traceLength(points: XYPosition[]): number {
  return points.reduce((sum, p, i) => (i === 0 ? 0 : sum + distance(points[i - 1]!, p)), 0);
}

// ---------------------------------------------------------------------------
// Candidate routes between the two stub points
// ---------------------------------------------------------------------------

/** Middle points of every candidate route from stub `s` to stub `e`. */
function candidateMiddles(s: XYPosition, e: XYPosition, options: RouteOptions): XYPosition[][] {
  const { obstacles = [], ends = [], lane = 0 } = options;
  const gap = PCB_RULES.clearance + lane * PCB_RULES.laneSpacing;

  // Detour lanes just outside the two end nodes, and outside every node.
  const near = bounds(ends);
  const far = bounds([...ends, ...obstacles]);
  const laneXs = [near, far].flatMap((b) => (b ? [b.x - gap, b.x + b.width + gap] : []));
  const laneYs = [near, far].flatMap((b) => (b ? [b.y - gap, b.y + b.height + gap] : []));

  const middles: XYPosition[][] = [
    ...(s.x === e.x || s.y === e.y ? [[]] : []), // straight, only when the stubs line up
    [{ x: s.x, y: e.y }], // L: vertical first
    [{ x: e.x, y: s.y }], // L: horizontal first
  ];
  // Z with a horizontal run (halfway, hugging either stub, or in a detour lane).
  for (const y of [(s.y + e.y) / 2, s.y, e.y, ...laneYs]) {
    middles.push([{ x: s.x, y }, { x: e.x, y }]);
  }
  // Z with a vertical run (halfway or in a detour lane).
  for (const x of [(s.x + e.x) / 2, ...laneXs]) {
    middles.push([{ x, y: s.y }, { x, y: e.y }]);
  }
  return middles;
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

function bounds(rects: Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined;
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// ---------------------------------------------------------------------------
// Checks used for scoring
// ---------------------------------------------------------------------------

/** True if the route turns straight back on itself (an illegal U-turn). */
function doublesBack(points: XYPosition[]): boolean {
  const steps = points
    .slice(1)
    .map((p, i) => ({ x: p.x - points[i]!.x, y: p.y - points[i]!.y }))
    .filter((d) => d.x !== 0 || d.y !== 0);
  return steps.some((d, i) => {
    const next = steps[i + 1];
    if (!next) return false;
    const opposite = d.x * next.x + d.y * next.y < 0;
    const parallel = d.x * next.y - d.y * next.x === 0;
    return opposite && parallel;
  });
}

/** How many (segment, node) pairs overlap, counting the clearance gap. */
function countHits(points: XYPosition[], rects: Rect[]): number {
  let hits = 0;
  for (let i = 1; i < points.length; i++) {
    for (const rect of rects) if (crossesRect(points[i - 1]!, points[i]!, rect)) hits++;
  }
  return hits;
}

/** True if an axis-aligned segment passes through a node plus its clearance. */
function crossesRect(a: XYPosition, b: XYPosition, rect: Rect): boolean {
  const c = PCB_RULES.clearance;
  const left = rect.x - c;
  const right = rect.x + rect.width + c;
  const top = rect.y - c;
  const bottom = rect.y + rect.height + c;
  const overlaps = (a1: number, a2: number, lo: number, hi: number) =>
    Math.max(Math.min(a1, a2), lo) < Math.min(Math.max(a1, a2), hi);

  if (a.x === b.x) return a.x > left && a.x < right && overlaps(a.y, b.y, top, bottom);
  if (a.y === b.y) return a.y > top && a.y < bottom && overlaps(a.x, b.x, left, right);
  return false;
}

/** How many times `route` crosses or runs along any of the other traces. */
function countTraceCrossings(route: XYPosition[], others: XYPosition[][]): number {
  let count = 0;
  for (const other of others) {
    for (let i = 1; i < route.length; i++) {
      for (let j = 1; j < other.length; j++) {
        if (segmentsTouch(route[i - 1]!, route[i]!, other[j - 1]!, other[j]!)) count++;
      }
    }
  }
  return count;
}

/** True if two segments cross, or lie on top of each other for some length. */
function segmentsTouch(a: XYPosition, b: XYPosition, c: XYPosition, d: XYPosition): boolean {
  const cross = (o: XYPosition, p: XYPosition, q: XYPosition) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);

  // A proper crossing: each segment's ends lie on opposite sides of the other.
  if (d1 * d2 < 0 && d3 * d4 < 0) return true;

  // Collinear: count it only if they overlap for more than a pixel.
  if (d1 === 0 && d2 === 0) {
    const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
    const [a1, a2, c1, c2] = horizontal ? [a.x, b.x, c.x, d.x] : [a.y, b.y, c.y, d.y];
    const overlap = Math.min(Math.max(a1, a2), Math.max(c1, c2)) - Math.max(Math.min(a1, a2), Math.min(c1, c2));
    return overlap > 1;
  }
  return false;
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

const samePoint = (a: XYPosition, b: XYPosition) => a.x === b.x && a.y === b.y;
const distance = (a: XYPosition, b: XYPosition) => Math.hypot(b.x - a.x, b.y - a.y);

function moveToward(from: XYPosition, to: XYPosition, by: number): XYPosition {
  const length = distance(from, to);
  if (length === 0) return from;
  return { x: from.x + ((to.x - from.x) / length) * by, y: from.y + ((to.y - from.y) / length) * by };
}
