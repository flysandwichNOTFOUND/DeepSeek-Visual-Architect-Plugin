import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyEdgeChanges,
  applyNodeChanges,
  type OnBeforeDelete,
  type OnConnect,
  type OnEdgesChange,
  type OnNodeDrag,
  type OnNodesChange,
} from '@xyflow/react';
import { newId, toFlowEdges, toFlowNodes, type FlowEdge, type FlowNode } from './flowAdapter';
import {
  applyBatch,
  type EdgePatch,
  type GraphDocument,
  type GraphOperation,
  type NodePatch,
  type NodeType,
  type Origin,
  type ValidationIssue,
} from './index';
import { saveGraph } from './savedGraph';

/** Gap below the lowest node where a new node is placed. */
const NEW_NODE_GAP = 150;

export type Feedback =
  | { kind: 'none' }
  | { kind: 'ok'; message: string }
  | { kind: 'error'; title: string; issues: ValidationIssue[] };

/**
 * Owns the graph document, the single source of truth. Every change, from the
 * sidebar, the canvas or an AI batch, goes through `applyBatch`, so all edits
 * follow the same rules (validation, locks, one revision per batch).
 *
 * The canvas keeps only view state (selection, in-progress drags) and is
 * rebuilt from the document after each committed change.
 *
 * The document is saved in this browser after every change, together with the
 * DSH session it follows (`linkedSessionId`): applying a proposal from a DSH
 * session links the graph to it; importing a file unlinks it.
 */
export function useGraphDocument(initial: GraphDocument, initialLink: string | null = null, workspace: string | null = null) {
  const [doc, setDoc] = useState(initial);
  const [linkedSessionId, setLinkedSessionId] = useState(initialLink);
  const docRef = useRef(initial);
  const [nodes, setNodes] = useState<FlowNode[]>(() => toFlowNodes(initial));
  const [edges, setEdges] = useState<FlowEdge[]>(() => toFlowEdges(initial));
  const [feedback, setFeedback] = useState<Feedback>({ kind: 'none' });
  // Bumped when a whole document is loaded, so the canvas can re-fit its view.
  const [loadCount, setLoadCount] = useState(0);

  useEffect(() => {
    saveGraph({ document: doc, linkedSessionId }, undefined, workspace);
  }, [doc, linkedSessionId, workspace]);

  const show = useCallback((next: GraphDocument) => {
    docRef.current = next;
    setDoc(next);
    setNodes((previous) => toFlowNodes(next, previous));
    setEdges((previous) => toFlowEdges(next, previous));
  }, []);

  /** Applies a batch to the current document. Returns true if it was committed. */
  const submit = useCallback(
    (batch: unknown, actor: Origin, errorTitle: string): boolean => {
      const result = applyBatch(docRef.current, batch, { actor });
      if (!result.ok) {
        setFeedback({ kind: 'error', title: errorTitle, issues: result.issues });
        show(docRef.current); // undo any local-only canvas change, e.g. a refused drag
        return false;
      }
      show(result.value);
      return true;
    },
    [show],
  );

  /** Commits the user's own edits as one batch based on the current revision. */
  const commit = useCallback(
    (operations: GraphOperation[]): boolean => {
      if (operations.length === 0) return true;
      const ok = submit(
        { id: newId('batch'), baseRevision: docRef.current.revision, operations },
        'user',
        'Change not applied',
      );
      if (ok) setFeedback({ kind: 'none' });
      return ok;
    },
    [submit],
  );

  // --- Canvas handlers ------------------------------------------------------

  // Selection and dragging stay local; removals go through onBeforeDelete.
  const onNodesChange: OnNodesChange<FlowNode> = useCallback(
    (changes) => setNodes((current) => applyNodeChanges(changes.filter((c) => c.type !== 'remove'), current)),
    [],
  );
  const onEdgesChange: OnEdgesChange<FlowEdge> = useCallback(
    (changes) => setEdges((current) => applyEdgeChanges(changes.filter((c) => c.type !== 'remove'), current)),
    [],
  );

  /** A finished drag becomes one position update for every moved node. */
  const onNodeDragStop: OnNodeDrag<FlowNode> = useCallback(
    (_event, _node, dragged) => {
      const byId = new Map(docRef.current.nodes.map((n) => [n.id, n]));
      commit(
        dragged
          .filter((n) => {
            const before = byId.get(n.id)?.position;
            return before && (before.x !== n.position.x || before.y !== n.position.y);
          })
          .map((n) => ({ type: 'update_node', id: n.id, patch: { position: roundPosition(n.position) } })),
      );
    },
    [commit],
  );

  const onConnect: OnConnect = useCallback(
    ({ source, target, sourceHandle, targetHandle }) => {
      const exists = docRef.current.edges.some(
        (e) =>
          e.source === source &&
          e.target === target &&
          (e.sourceHandle ?? null) === (sourceHandle ?? null) &&
          (e.targetHandle ?? null) === (targetHandle ?? null),
      );
      if (exists) return;
      commit([
        {
          type: 'add_edge',
          edge: {
            id: newId('edge'),
            source,
            target,
            ...(sourceHandle ? { sourceHandle } : {}),
            ...(targetHandle ? { targetHandle } : {}),
            origin: 'user',
            locked: false,
            sourceMessageIds: [],
          },
        },
      ]);
    },
    [commit],
  );

  /** Delete key on the canvas: commit it ourselves, then tell React Flow not to. */
  const onBeforeDelete: OnBeforeDelete<FlowNode, FlowEdge> = useCallback(
    async ({ nodes: doomedNodes, edges: doomedEdges }) => {
      commit(deleteOperations(doomedNodes.map((n) => n.id), doomedEdges));
      return false;
    },
    [commit],
  );

  // --- Sidebar and file actions ----------------------------------------------

  const actions = useMemo(
    () => ({
      addNode(type: NodeType, label: string) {
        const lowest = docRef.current.nodes.reduce<{ x: number; y: number } | undefined>(
          (low, n) => (!low || n.position.y > low.y ? n.position : low),
          undefined,
        );
        const id = newId(type);
        const ok = commit([
          {
            type: 'add_node',
            node: {
              id,
              type,
              label,
              position: lowest ? { x: lowest.x, y: lowest.y + NEW_NODE_GAP } : { x: 0, y: 0 },
              origin: 'user',
              locked: false,
              sourceMessageIds: [],
            },
          },
        ]);
        if (ok) setNodes((current) => current.map((n) => ({ ...n, selected: n.id === id })));
      },

      updateNode: (id: string, patch: NodePatch) => commit([{ type: 'update_node', id, patch }]),
      updateEdge: (id: string, patch: EdgePatch) => commit([{ type: 'update_edge', id, patch }]),

      connect(source: string, target: string) {
        onConnect({ source, target, sourceHandle: null, targetHandle: null });
      },

      deleteSelected() {
        commit(
          deleteOperations(
            nodes.filter((n) => n.selected).map((n) => n.id),
            edges.filter((e) => e.selected),
          ),
        );
      },

      /** Replaces the whole document (already validated), following `sessionId` if given. */
      loadDocument(next: GraphDocument, message: string, sessionId: string | null = null) {
        setLinkedSessionId(sessionId);
        docRef.current = next;
        setDoc(next);
        setNodes(toFlowNodes(next));
        setEdges(toFlowEdges(next));
        setLoadCount((count) => count + 1);
        setFeedback({ kind: 'ok', message });
      },

      /** Applies a proposed batch as the AI would: locks and revision checks apply. */
      applyAiBatch(batch: unknown, name: string, sessionId?: string): boolean {
        const before = docRef.current.revision;
        const ok = submit(batch, 'ai', `${name} was not applied`);
        if (ok && sessionId) setLinkedSessionId(sessionId);
        if (ok) setFeedback({ kind: 'ok', message: `Applied ${name}: revision ${before} → ${docRef.current.revision}.` });
        return ok;
      },

      showError(title: string, issues: ValidationIssue[]) {
        setFeedback({ kind: 'error', title, issues });
      },

      dismissFeedback: () => setFeedback({ kind: 'none' }),

      /** Stop following a DSH session: its next proposal will be a whole new graph. */
      unlinkSession: () => setLinkedSessionId(null),
    }),
    [commit, submit, onConnect, nodes, edges],
  );

  /** The document as of now, also between renders (for version snapshots). */
  const getDoc = useCallback(() => docRef.current, []);

  return {
    doc,
    getDoc,
    nodes,
    edges,
    feedback,
    actions,
    loadCount,
    linkedSessionId,
    flow: { nodes, edges, onNodesChange, onEdgesChange, onNodeDragStop, onConnect, onBeforeDelete },
  };
}

/** Delete operations for nodes and edges. Edges of deleted nodes go with them. */
function deleteOperations(nodeIds: string[], doomedEdges: FlowEdge[]): GraphOperation[] {
  const goingNodes = new Set(nodeIds);
  return [
    ...doomedEdges
      .filter((e) => !goingNodes.has(e.source) && !goingNodes.has(e.target))
      .map((e): GraphOperation => ({ type: 'delete_edge', id: e.id })),
    ...nodeIds.map((id): GraphOperation => ({ type: 'delete_node', id })),
  ];
}

const roundPosition = (p: { x: number; y: number }) => ({ x: Math.round(p.x), y: Math.round(p.y) });
