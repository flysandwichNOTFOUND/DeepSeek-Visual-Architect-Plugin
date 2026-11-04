import { useState, type FormEvent } from 'react';
import type { FlowEdge, FlowNode } from './graph/types';
import type { useFlowGraph } from './graph/useFlowGraph';

type Props = {
  nodes: FlowNode[];
  edges: FlowEdge[];
  actions: ReturnType<typeof useFlowGraph>['actions'];
};

/** Left panel for manual graph edits: add, rename, move, connect, delete. */
export function Sidebar({ nodes, edges, actions }: Props) {
  const selectedNodes = nodes.filter((node) => node.selected);
  const selectedEdgeCount = edges.filter((edge) => edge.selected).length;
  const selected = selectedNodes.length === 1 ? selectedNodes[0] : undefined;

  return (
    <aside className="sidebar" aria-label="Graph editor">
      <h1>Graph editor</h1>
      <AddNodeForm onAdd={actions.addNode} />

      <section>
        <h2>Selected node</h2>
        {selected ? (
          <>
            <label>
              Name
              <input
                value={selected.data.label}
                onChange={(e) => actions.renameNode(selected.id, e.target.value)}
              />
            </label>
            <div className="row">
              <PositionInput
                axis="x"
                value={selected.position.x}
                onChange={(x) => actions.moveNode(selected.id, { ...selected.position, x })}
              />
              <PositionInput
                axis="y"
                value={selected.position.y}
                onChange={(y) => actions.moveNode(selected.id, { ...selected.position, y })}
              />
            </div>
          </>
        ) : (
          <p className="hint">
            {selectedNodes.length > 1
              ? `${selectedNodes.length} nodes selected.`
              : 'Click a node to rename or move it. You can also drag nodes on the canvas.'}
          </p>
        )}
        <button
          type="button"
          className="danger"
          disabled={selectedNodes.length === 0 && selectedEdgeCount === 0}
          onClick={actions.deleteSelected}
        >
          Delete selected
        </button>
      </section>

      <ConnectForm nodes={nodes} onConnect={actions.connect} />
    </aside>
  );
}

function AddNodeForm({ onAdd }: { onAdd: (label: string) => void }) {
  const [label, setLabel] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    onAdd(label.trim() || 'New node');
    setLabel('');
  }

  return (
    <form onSubmit={submit}>
      <h2>Add node</h2>
      <input placeholder="Node name" value={label} onChange={(e) => setLabel(e.target.value)} />
      <button type="submit">Add node</button>
    </form>
  );
}

function PositionInput(props: { axis: 'x' | 'y'; value: number; onChange: (value: number) => void }) {
  return (
    <label>
      {props.axis.toUpperCase()}
      <input
        type="number"
        step={10}
        value={Math.round(props.value)}
        onChange={(e) => {
          const value = e.target.valueAsNumber;
          if (Number.isFinite(value)) props.onChange(value);
        }}
      />
    </label>
  );
}

function ConnectForm(props: { nodes: FlowNode[]; onConnect: (source: string, target: string) => void }) {
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const exists = (id: string) => props.nodes.some((node) => node.id === id);
  const canConnect = exists(source) && exists(target) && source !== target;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canConnect) props.onConnect(source, target);
  }

  return (
    <form onSubmit={submit}>
      <h2>Connect nodes</h2>
      <NodeSelect label="From" nodes={props.nodes} value={source} onChange={setSource} />
      <NodeSelect label="To" nodes={props.nodes} value={target} onChange={setTarget} />
      <button type="submit" disabled={!canConnect}>
        Connect
      </button>
      <p className="hint">Or on the canvas: drag from any dot to another node's dot, or click one dot and then another.</p>
    </form>
  );
}

function NodeSelect(props: {
  label: string;
  nodes: FlowNode[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <label>
      {props.label}
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        <option value="">Choose a node…</option>
        {props.nodes.map((node) => (
          <option key={node.id} value={node.id}>
            {node.data.label || '(unnamed)'}
          </option>
        ))}
      </select>
    </label>
  );
}
