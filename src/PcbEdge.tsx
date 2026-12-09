import {
  BaseEdge,
  EdgeLabelRenderer,
  useNodes,
  useStore,
  type ConnectionLineComponentProps,
  type Edge,
  type EdgeProps,
  type Node,
} from '@xyflow/react';
import { getEdgePosition } from '@xyflow/system';
import type { FlowEdge } from './graph/flowAdapter';
import { pointAlong, routeTrace, toSvgPath, type Pad, type Rect } from './graph/pcbRouting';

/** Detouring traces cycle through this many side-by-side lanes. */
const LANE_COUNT = 4;

/**
 * Flow glow: a soft bright band every GLOW_PERIOD pixels of trace, GLOW_WIDTH
 * long, built from GLOW_LAYERS faint dashes centred on the same spot. Where
 * more of them overlap the line is brighter, so brightness rises and falls
 * smoothly along the band. Sizes are in pixels along the line and the speed
 * (in styles.css) is fixed, so every connection looks and moves the same.
 */
const GLOW_PERIOD = 140;
const GLOW_WIDTH = 100;
const GLOW_LAYERS = 8;
const GLOW_DASHES = Array.from({ length: GLOW_LAYERS }, (_, i) => {
  const dash = (GLOW_WIDTH * (i + 1)) / GLOW_LAYERS;
  const before = (GLOW_WIDTH - dash) / 2;
  return `0 ${before} ${dash} ${GLOW_PERIOD - before - dash}`;
});

/** Fallback size for nodes React Flow hasn't measured yet (its default node size). */
const DEFAULT_SIZE = { width: 150, height: 40 };

/** An edge drawn as a PCB trace. Routing rules live in graph/pcbRouting.ts. */
export function PcbEdge(props: EdgeProps<FlowEdge>) {
  const { id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition } = props;
  const nodes = useNodes();
  const edges = useStore((state) => state.edges);
  const nodeLookup = useStore((state) => state.nodeLookup);
  const connectionMode = useStore((state) => state.connectionMode);
  const edgeIndex = edges.findIndex((edge) => edge.id === id);

  // Earlier edges between the same two nodes (e.g. the way back of A → B → A).
  // Route them first and steer this trace around them, so a round trip draws
  // as one loop instead of two traces crossing in a figure 8.
  const avoid = edges
    .slice(0, Math.max(edgeIndex, 0))
    .filter((edge) => samePair(edge, source, target))
    .flatMap((edge) => {
      const position = getEdgePosition({
        id: edge.id,
        sourceNode: nodeLookup.get(edge.source)!,
        sourceHandle: edge.sourceHandle ?? null,
        targetNode: nodeLookup.get(edge.target)!,
        targetHandle: edge.targetHandle ?? null,
        connectionMode,
      });
      if (!position) return [];
      return [
        routeBetween(
          { point: { x: position.sourceX, y: position.sourceY }, side: position.sourcePosition },
          { point: { x: position.targetX, y: position.targetY }, side: position.targetPosition },
          edge,
          nodes,
          edges.indexOf(edge),
        ),
      ];
    });

  const points = routeBetween(
    { point: { x: sourceX, y: sourceY }, side: sourcePosition },
    { point: { x: targetX, y: targetY }, side: targetPosition },
    { source, target },
    nodes,
    edgeIndex,
    avoid,
  );
  const path = toSvgPath(points);

  return (
    <>
      <BaseEdge id={id} path={path} className="pcb-trace" />
      <FlowGlow path={path} />
      {props.data?.edge.label && <TraceLabel text={props.data.edge.label} at={pointAlong(points, 0.5)} />}
    </>
  );
}

/** Relationship text such as "Yes" or "Failure", centred on the trace. */
function TraceLabel({ text, at }: { text: string; at: Pad['point'] }) {
  return (
    <EdgeLabelRenderer>
      <div
        className="pcb-edge-label nodrag nopan"
        style={{ transform: `translate(-50%, -50%) translate(${at.x}px, ${at.y}px)` }}
      >
        {text}
      </div>
    </EdgeLabelRenderer>
  );
}

/** Routes one edge, treating every node except its own two as an obstacle. */
function routeBetween(
  from: Pad,
  to: Pad,
  edge: Pick<Edge, 'source' | 'target'>,
  nodes: Node[],
  edgeIndex: number,
  avoid: Pad['point'][][] = [],
) {
  const isEnd = (node: Node) => node.id === edge.source || node.id === edge.target;
  return routeTrace(from, to, {
    obstacles: nodes.filter((node) => !isEnd(node)).map(toRect),
    ends: nodes.filter(isEnd).map(toRect),
    lane: Math.max(edgeIndex, 0) % LANE_COUNT,
    avoid,
  });
}

/** True if the edge joins the same two nodes, in either direction. */
function samePair(edge: Edge, a: string, b: string): boolean {
  return (edge.source === a && edge.target === b) || (edge.source === b && edge.target === a);
}

/**
 * Brighter sections that slide along the trace from source to target,
 * showing which way the workflow runs (see GLOW_* above).
 */
function FlowGlow({ path }: { path: string }) {
  return (
    <g className="pcb-glow" aria-hidden="true">
      {GLOW_DASHES.map((dasharray) => (
        <path key={dasharray} className="pcb-glow__layer" d={path} strokeDasharray={dasharray} />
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

/** Node box on the canvas. Positions are top-centre (see NODE_ORIGIN in App.tsx). */
function toRect(node: Node): Rect {
  const width = node.measured?.width ?? DEFAULT_SIZE.width;
  const height = node.measured?.height ?? DEFAULT_SIZE.height;
  return { x: node.position.x - width / 2, y: node.position.y, width, height };
}
