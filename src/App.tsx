import { Background, ConnectionMode, Controls, ReactFlow } from '@xyflow/react';
import { sampleGraph } from './graph/sampleGraph';
import { useFlowGraph } from './graph/useFlowGraph';
import { FlowNodeView } from './FlowNodeView';
import { PcbConnectionLine, PcbEdge } from './PcbEdge';
import { Sidebar } from './Sidebar';

/** Every edge without an explicit type is drawn as a PCB trace. */
const edgeTypes = { default: PcbEdge };
/** Every node without an explicit type uses our start / end / decision node. */
const nodeTypes = { default: FlowNodeView };

export function App() {
  const { nodes, edges, actions, flow, loadCount } = useFlowGraph(sampleGraph);

  return (
    <div className="app">
      <Sidebar nodes={nodes} edges={edges} actions={actions} />
      <main className="canvas" aria-label="Flowchart sandbox">
        <ReactFlow
          // A new key after each import re-mounts the canvas so fitView frames the new chart.
          key={loadCount}
          {...flow}
          colorMode="system"
          fitView
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionLineComponent={PcbConnectionLine}
          // Any dot can connect to any other dot (not just bottom → top),
          // by dragging or by clicking one dot and then another.
          connectionMode={ConnectionMode.Loose}
          connectOnClick
          // Snap to a dot when the line ends within this many pixels of it.
          connectionRadius={40}
        >
          <Background />
          <Controls />
        </ReactFlow>
      </main>
    </div>
  );
}
