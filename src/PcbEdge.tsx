import {
  BaseEdge,
  useNodes,
  useStore,
  type ConnectionLineComponentProps,
  type EdgeProps,
  type Node,
} from '@xyflow/react';
import { routeTrace, toSvgPath, type Rect } from './graph/pcbRouting';

/** Detouring traces cycle through this many side-by-side lanes. */
const LANE_COUNT = 4;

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

  return <BaseEdge id={id} path={toSvgPath(points)} className="pcb-trace" />;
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
