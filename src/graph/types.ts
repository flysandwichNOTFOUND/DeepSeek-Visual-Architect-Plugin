import type { Edge, Node } from '@xyflow/react';

/** What a node does in the workflow. Sets its shape and which pins it has. */
export const NODE_KINDS = ['start', 'end', 'decision'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

/** What a node represents. Shown as a coloured tag under the name. */
export const NODE_CATEGORIES = ['component', 'storage', 'external', 'user'] as const;
export type NodeCategory = (typeof NODE_CATEGORIES)[number];

export const KIND_LABELS: Record<NodeKind, string> = {
  start: 'Start',
  end: 'End',
  decision: 'Decision',
};

export const CATEGORY_LABELS: Record<NodeCategory, string> = {
  component: 'Component',
  storage: 'Storage',
  external: 'External tool',
  user: 'User',
};

/** Pin ids each kind has (where edges attach). Used by the node view and JSON validation. */
export const NODE_PINS: Record<NodeKind, readonly string[]> = {
  start: ['bottom'],
  end: ['top'],
  decision: ['top', 'bottom', 'left', 'right'],
};

/** Data carried by every flowchart node. */
export type FlowNodeData = {
  label: string;
  kind: NodeKind;
  category?: NodeCategory;
};

export type FlowNode = Node<FlowNodeData>;
export type FlowEdge = Edge;

export type FlowGraph = {
  nodes: FlowNode[];
  edges: FlowEdge[];
};
