import { Background, ConnectionMode, Controls, ReactFlow } from '@xyflow/react';
import { useAiInbox } from './ai/useAiInbox';
import { FlowNodeView } from './FlowNodeView';
import { sampleGraph } from './graph/sampleGraph';
import { useGraphDocument } from './graph/useGraphDocument';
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

export function App() {
  const { doc, nodes, edges, feedback, actions, flow, loadCount } = useGraphDocument(sampleGraph);
  const inbox = useAiInbox(doc, actions);

  return (
    <div className="app">
      <Sidebar doc={doc} nodes={nodes} edges={edges} feedback={feedback} actions={actions} inbox={inbox} />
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
