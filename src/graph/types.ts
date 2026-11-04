import type { Edge, Node } from '@xyflow/react';

/** Data carried by every flowchart node. Add fields here as node logic grows. */
export type FlowNodeData = {
  label: string;
};

export type FlowNode = Node<FlowNodeData>;
export type FlowEdge = Edge;

export type FlowGraph = {
  nodes: FlowNode[];
  edges: FlowEdge[];
};
