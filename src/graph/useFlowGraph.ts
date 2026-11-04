import { useCallback, useMemo } from 'react';
import { useEdgesState, useNodesState, type OnConnect, type XYPosition } from '@xyflow/react';
import * as ops from './operations';
import type { FlowEdge, FlowGraph, FlowNode } from './types';

/**
 * Owns the graph state. Returns `flow` (props for <ReactFlow>) and `actions`
 * (manual edits used by the sidebar). Edit logic itself lives in operations.ts.
 */
export function useFlowGraph(initial: FlowGraph) {
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(initial.edges);

  const connect = useCallback(
    (source: string, target: string) => setEdges((current) => ops.connectNodes(current, source, target)),
    [setEdges],
  );

  const onConnect: OnConnect = useCallback(
    ({ source, target }) => connect(source, target),
    [connect],
  );

  const actions = useMemo(
    () => ({
      connect,

      /** Adds a node below the others and selects it. */
      addNode(label: string) {
        setNodes((current) => [
          ...current.map((node) => ({ ...node, selected: false })),
          { ...ops.createNode(current, label), selected: true },
        ]);
      },

      renameNode(id: string, label: string) {
        setNodes((current) => ops.renameNode(current, id, label));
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
    flow: { nodes, edges, onNodesChange, onEdgesChange, onConnect },
  };
}
