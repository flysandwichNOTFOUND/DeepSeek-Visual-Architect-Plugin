import {
  BaseEdge,
  useNodes,
  useStore,
  type ConnectionLineComponentProps,
  type EdgeProps,
  type Node,
} from '@xyflow/react';
import { routeTrace, toSvgPath, traceLength, type Rect } from './graph/pcbRouting';

/** Detouring traces cycle through this many side-by-side lanes. */
const LANE_COUNT = 4;

/** Flow particles: one per this many pixels of trace, moving at this speed. */
const PARTICLE_SPACING = 70;
const PARTICLE_SPEED = 60; // px per second
const MAX_PARTICLES = 8;

/** Fallback size for nodes React Flow hasn't measured yet (its default node size). */
const DEFAULT_SIZE = { width: 150, height: 40 };

/** An edge drawn as a PCB trace. Routing rules live in graph/pcbRouting.ts. */
export function PcbEdge(props: EdgeProps) {
  const { id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition } = props;
  const nodes = useNodes();
  const edgeIndex = useStore((state) => state.edges.findIndex((edge) => edge.id === id));

  const isEnd = (node: Node) => node.id === source || node.id === target;
  const points = routeTrace(
    { point: { x: sourceX, y: sourceY }, side: sourcePosition },
    { point: { x: targetX, y: targetY }, side: targetPosition },
    {
      obstacles: nodes.filter((node) => !isEnd(node)).map(toRect),
      ends: nodes.filter(isEnd).map(toRect),
      lane: Math.max(edgeIndex, 0) % LANE_COUNT,
    },
  );

  const path = toSvgPath(points);

  return (
    <>
      <BaseEdge id={id} path={path} className="pcb-trace" />
      <FlowParticles path={path} length={traceLength(points)} />
    </>
  );
}

/**
 * Dots that travel along the trace from source to target, showing which way
 * the workflow runs. Evenly spaced and all moving at the same speed, so long
 * and short traces look alike.
 */
function FlowParticles({ path, length }: { path: string; length: number }) {
  if (length === 0) return null;
  const count = Math.min(MAX_PARTICLES, Math.max(1, Math.round(length / PARTICLE_SPACING)));
  const duration = length / PARTICLE_SPEED;

  return (
    <g className="pcb-particles" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <circle key={i} className="pcb-particle" r={3}>
          <animateMotion
            dur={`${duration}s`}
            // A negative start time spreads the dots evenly along the trace.
            begin={`${(-i * duration) / count}s`}
            repeatCount="indefinite"
            path={path}
          />
        </circle>
      ))}
    </g>
  );
}

/** The trace preview shown while dragging a new connection. */
export function PcbConnectionLine(props: ConnectionLineComponentProps) {
  const points = routeTrace(
    { point: { x: props.fromX, y: props.fromY }, side: props.fromPosition },
    { point: { x: props.toX, y: props.toY }, side: props.toPosition },
  );

  return (
    <g>
      <path className="pcb-trace pcb-trace--preview" fill="none" d={toSvgPath(points)} />
    </g>
  );
}

function toRect(node: Node): Rect {
  return {
    x: node.position.x,
    y: node.position.y,
    width: node.measured?.width ?? DEFAULT_SIZE.width,
    height: node.measured?.height ?? DEFAULT_SIZE.height,
  };
}
