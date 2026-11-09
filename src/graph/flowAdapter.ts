import type { Edge, Node } from '@xyflow/react';
import type { GraphDocument, GraphEdge, GraphNode, NodeType } from './index';

/**
 * Bridges the graph document (the source of truth) and React Flow (the view).
 * Canvas nodes and edges carry the document element in `data` (wrapped, since
 * React Flow wants plain object types there), plus view-only state such as
 * selection and measured size, which is kept across updates.
 */
export type FlowNode = Node<{ node: GraphNode }>;
export type FlowEdge = Edge<{ edge: GraphEdge }>;

/** Connection pins per node type (where edges attach). */
export const NODE_PINS: Record<NodeType, { id: string; type: 'source' | 'target'; side: 'top' | 'bottom' | 'left' | 'right' }[]> = {
  input: [{ id: 'bottom', type: 'source', side: 'bottom' }],
  output: [{ id: 'top', type: 'target', side: 'top' }],
  process: [
    { id: 'top', type: 'target', side: 'top' },
    { id: 'bottom', type: 'source', side: 'bottom' },
  ],
  decision: [
    { id: 'top', type: 'target', side: 'top' },
    { id: 'bottom', type: 'source', side: 'bottom' },
    { id: 'left', type: 'source', side: 'left' },
    { id: 'right', type: 'source', side: 'right' },
  ],
  note: [
    { id: 'top', type: 'target', side: 'top' },
    { id: 'bottom', type: 'source', side: 'bottom' },
  ],
};

export const NODE_TYPE_LABELS: Record<NodeType, string> = {
  process: 'Process',
  decision: 'Decision',
  input: 'Input',
  output: 'Output',
  note: 'Note',
};

/** Canvas nodes for a document, keeping selection and measurements from `previous`. */
export function toFlowNodes(doc: GraphDocument, previous: FlowNode[] = []): FlowNode[] {
  const before = new Map(previous.map((node) => [node.id, node]));
  return doc.nodes.map((node) => ({
    ...before.get(node.id),
    id: node.id,
    position: node.position,
    data: { node },
  }));
}

/** Canvas edges for a document, keeping selection from `previous`. */
export function toFlowEdges(doc: GraphDocument, previous: FlowEdge[] = []): FlowEdge[] {
  const before = new Map(previous.map((edge) => [edge.id, edge]));
  return doc.edges.map((edge) => ({
    ...before.get(edge.id),
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? null,
    targetHandle: edge.targetHandle ?? null,
    data: { edge },
  }));
}

/** A short, readable, unique id such as `process-3f9a1c2e`. */
export function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}
