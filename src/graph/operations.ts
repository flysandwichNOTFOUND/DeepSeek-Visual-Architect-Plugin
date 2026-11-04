import { addEdge, type XYPosition } from '@xyflow/react';
import type { FlowEdge, FlowGraph, FlowNode, FlowNodeData, NodeKind } from './types';

/** Vertical gap between a new node and the lowest existing node. */
const NEW_NODE_GAP = 150;

/** Pure graph edits. Each returns new arrays and never mutates its input. */

export function createNode(nodes: FlowNode[], label: string, kind: NodeKind): FlowNode {
  const lowest = nodes.reduce<FlowNode | undefined>(
    (low, node) => (!low || node.position.y > low.position.y ? node : low),
    undefined,
  );
  const position = lowest
    ? { x: lowest.position.x, y: lowest.position.y + NEW_NODE_GAP }
    : { x: 0, y: 0 };

  return { id: crypto.randomUUID(), position, data: { label, kind } };
}

/** Replaces a node's data (name, kind, category). */
export function setNodeData(nodes: FlowNode[], id: string, data: FlowNodeData): FlowNode[] {
  return nodes.map((node) => (node.id === id ? { ...node, data } : node));
}

export function moveNode(nodes: FlowNode[], id: string, position: XYPosition): FlowNode[] {
  return nodes.map((node) => (node.id === id ? { ...node, position } : node));
}

/** Removes the given nodes plus every edge touching them, and the given edges. */
export function removeElements(
  graph: FlowGraph,
  nodeIds: ReadonlySet<string>,
  edgeIds: ReadonlySet<string> = new Set(),
): FlowGraph {
  return {
    nodes: graph.nodes.filter((node) => !nodeIds.has(node.id)),
    edges: graph.edges.filter(
      (edge) => !edgeIds.has(edge.id) && !nodeIds.has(edge.source) && !nodeIds.has(edge.target),
    ),
  };
}

/** Adds an edge source → target. Skips self-loops and duplicates. */
export function connectNodes(
  edges: FlowEdge[],
  source: string,
  target: string,
  handles: { sourceHandle?: string | null; targetHandle?: string | null } = {},
): FlowEdge[] {
  if (source === target) return edges;
  return addEdge(
    { source, target, sourceHandle: handles.sourceHandle ?? null, targetHandle: handles.targetHandle ?? null },
    edges,
  );
}
