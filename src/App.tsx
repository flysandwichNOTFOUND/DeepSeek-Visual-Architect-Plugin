import { Background, ConnectionMode, Controls, ReactFlow } from '@xyflow/react';
import { useMemo, useState } from 'react';
import { useAiInbox } from './ai/useAiInbox';
import { useDshBridge } from './ai/useDshBridge';
import { useWorkspaces, type Workspaces } from './ai/useWorkspaces';
import { AI_OUTPUT_URL } from './ai/readAiOutput';
import { FlowNodeView } from './FlowNodeView';
import { sampleGraph } from './graph/sampleGraph';
import { loadWorkspaceGraph } from './graph/savedGraph';
import { useGraphDocument } from './graph/useGraphDocument';
import { useVersionHistory } from './graph/useVersionHistory';
import type { GraphDocument } from './graph/index';
import { PcbConnectionLine, PcbEdge } from './PcbEdge';
import { Sidebar } from './Sidebar';

/** Every edge without an explicit type is drawn as a PCB trace. */
const edgeTypes = { default: PcbEdge };
/** Every node without an explicit type uses our graph node view. */
const nodeTypes = { default: FlowNodeView };
/** A node's position is its top-centre, so nodes of different widths line up. */
const NODE_ORIGIN: [number, number] = [0.5, 0];
/** Keys that delete the selected nodes and edges. */
const DELETE_KEYS = ['Delete', 'Backspace'];

/**
 * One flowchart per DSH workspace. Choosing another workspace shows that
 * workspace's own flowchart, proposals and sessions; nothing carries over.
 */
export function App() {
  const workspaces = useWorkspaces();
  // Wait for the workspace list, so the right flowchart loads from the start.
  if (!workspaces.ready) return null;
  return <WorkspaceFlowchart key={workspaces.selected ?? ''} workspaces={workspaces} />;
}

function WorkspaceFlowchart({ workspaces }: { workspaces: Workspaces }) {
  const key = workspaces.selected;
  // Read once per workspace: the graph from the last visit, if any.
  const [saved] = useState(() =>
    loadWorkspaceGraph(key ? { key, sessionIds: workspaces.workspace?.sessionIds ?? [] } : null),
  );
  const graph = useGraphDocument(saved?.document ?? sampleGraph, saved?.linkedSessionId ?? null, key);
  const { doc, getDoc, nodes, edges, feedback, flow, loadCount, linkedSessionId } = graph;
  const history = useVersionHistory(getDoc, key);

  // Every AI change and every loaded graph becomes a version (with the user's
  // own edits recorded just before it), so each step can be gone back to.
  const actions = useMemo(() => {
    const base = graph.actions;
    const { keepEdits, snapshot } = history;
    return {
      ...base,
      applyAiBatch(batch: unknown, name: string, sessionId?: string) {
        keepEdits();
        const ok = base.applyAiBatch(batch, name, sessionId);
        if (ok) snapshot(name, 'ai', sessionId);
        return ok;
      },
      loadDocument(next: GraphDocument, message: string, sessionId: string | null = null) {
        keepEdits();
        base.loadDocument(next, message, sessionId);
        snapshot(message.replace(/\.$/, ''), sessionId ? 'ai' : 'import', sessionId);
      },
      /** Records the canvas as a version. */
      saveVersion: (message: string) => snapshot(message, 'save'),
      /** Shows an older version; unsaved edits are recorded first, so nothing is lost. */
      checkoutVersion(id: string) {
        const version = history.find(id);
        if (!version) return;
        keepEdits();
        // Keep revisions going up, so a waiting AI proposal can't apply to the wrong graph.
        base.loadDocument({ ...version.document, revision: getDoc().revision + 1 }, `Went to version "${version.message}".`, linkedSessionId);
        history.markCheckedOut(id);
      },
    };
  }, [graph.actions, history, getDoc, linkedSessionId]);

  const inbox = useAiInbox(doc, actions, key ? `/ai-output/${key}/latest.json` : AI_OUTPUT_URL);
  const dsh = useDshBridge(doc, linkedSessionId, workspaces);

  return (
    <div className="app">
      <Sidebar doc={doc} nodes={nodes} edges={edges} feedback={feedback} actions={actions} inbox={inbox} dsh={dsh} history={history} />
      <main className="canvas" aria-label="Flowchart sandbox">
        <ReactFlow
          // A new key after each import re-mounts the canvas so fitView frames the new chart.
          key={loadCount}
          {...flow}
          colorMode="system"
          fitView
          // Allow zooming far enough out to see large charts whole.
          minZoom={0.1}
          nodeOrigin={NODE_ORIGIN}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionLineComponent={PcbConnectionLine}
          // Any dot can connect to any other dot (not just bottom → top),
          // by dragging or by clicking one dot and then another.
          connectionMode={ConnectionMode.Loose}
          connectOnClick
          // Snap to a dot when the line ends within this many pixels of it.
          connectionRadius={40}
          // React Flow only listens for Backspace by default.
          deleteKeyCode={DELETE_KEYS}
        >
          <Background bgColor="var(--canvas)" color="var(--grid-dot)" />
          <Controls />
        </ReactFlow>
      </main>
    </div>
  );
}
