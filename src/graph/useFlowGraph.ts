import { useCallback, useMemo, useState } from 'react';
import { useEdgesState, useNodesState, type OnConnect, type XYPosition } from '@xyflow/react';
import * as ops from './operations';
import type { FlowEdge, FlowGraph, FlowNode, FlowNodeData, NodeKind } from './types';

/**
 * Owns the graph state. Returns `flow` (props for <ReactFlow>) and `actions`
 * (manual edits used by the sidebar). Edit logic itself lives in operations.ts.
 */
export function useFlowGraph(initial: FlowGraph) {
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(initial.edges);
  // Bumped on every whole-graph load, so the canvas can re-fit its view.
  const [loadCount, setLoadCount] = useState(0);

  const connect = useCallback(
    (source: string, target: string) => setEdges((current) => ops.connectNodes(current, source, target)),
    [setEdges],
  );

  // Canvas connections keep the exact pins used (decision nodes have several outputs).
  const onConnect: OnConnect = useCallback(
    ({ source, target, sourceHandle, targetHandle }) =>
      setEdges((current) => ops.connectNodes(current, source, target, { sourceHandle, targetHandle })),
    [setEdges],
  );

  const actions = useMemo(
    () => ({
      connect,

      /** Replaces the whole graph, e.g. from an imported JSON file. */
      loadGraph(graph: FlowGraph) {
        setNodes(graph.nodes);
        setEdges(graph.edges);
        setLoadCount((count) => count + 1);
      },

      /** Adds a node below the others and selects it. */
      addNode(label: string, kind: NodeKind) {
        setNodes((current) => [
          ...current.map((node) => ({ ...node, selected: false })),
          { ...ops.createNode(current, label, kind), selected: true },
        ]);
      },

      /** Changes a node's name, kind or category. */
      updateNode(id: string, data: FlowNodeData) {
        setNodes((current) => ops.setNodeData(current, id, data));
      },

      moveNode(id: string, position: XYPosition) {
        setNodes((current) => ops.moveNode(current, id, position));
      },

      /** Deletes selected nodes (with their edges) and selected edges. */
      deleteSelected() {
        const nodeIds = new Set(nodes.filter((node) => node.selected).map((node) => node.id));
        const edgeIds = new Set(edges.filter((edge) => edge.selected).map((edge) => edge.id));
        const next = ops.removeElements({ nodes, edges }, nodeIds, edgeIds);
        setNodes(next.nodes);
        setEdges(next.edges);
      },
    }),
    [connect, nodes, edges, setNodes, setEdges],
  );

  return {
    nodes,
    edges,
    actions,
    loadCount,
    flow: { nodes, edges, onNodesChange, onEdgesChange, onConnect },
  };
}
