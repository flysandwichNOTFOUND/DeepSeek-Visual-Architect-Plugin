import { useState, type ChangeEvent, type FormEvent } from 'react';
import { parseGraphJson, toGraphJson } from './graph/graphJson';
import {
  CATEGORY_LABELS,
  KIND_LABELS,
  NODE_CATEGORIES,
  NODE_KINDS,
  type FlowEdge,
  type FlowNode,
  type FlowNodeData,
  type NodeCategory,
  type NodeKind,
} from './graph/types';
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
                onChange={(e) => actions.updateNode(selected.id, { ...selected.data, label: e.target.value })}
              />
            </label>
            <div className="row">
              <label>
                Type
                <KindSelect
                  value={selected.data.kind}
                  onChange={(kind) => actions.updateNode(selected.id, { ...selected.data, kind })}
                />
              </label>
              <label>
                Category
                <select
                  value={selected.data.category ?? ''}
                  onChange={(e) =>
                    actions.updateNode(selected.id, withCategory(selected.data, e.target.value as NodeCategory | ''))
                  }
                >
                  <option value="">None</option>
                  {NODE_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {CATEGORY_LABELS[category]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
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

      <JsonSection nodes={nodes} edges={edges} onLoad={actions.loadGraph} />
    </aside>
  );
}

/** Sets or clears (with '') a node's category. */
function withCategory(data: FlowNodeData, category: NodeCategory | ''): FlowNodeData {
  const { category: _old, ...rest } = data;
  return category ? { ...rest, category } : rest;
}

function KindSelect(props: { value: NodeKind; onChange: (kind: NodeKind) => void }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value as NodeKind)}>
      {NODE_KINDS.map((kind) => (
        <option key={kind} value={kind}>
          {KIND_LABELS[kind]}
        </option>
      ))}
    </select>
  );
}

function AddNodeForm({ onAdd }: { onAdd: (label: string, kind: NodeKind) => void }) {
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<NodeKind>('decision');

  function submit(event: FormEvent) {
    event.preventDefault();
    onAdd(label.trim() || KIND_LABELS[kind], kind);
    setLabel('');
  }

  return (
    <form onSubmit={submit}>
      <h2>Add node</h2>
      <input placeholder="Node name" value={label} onChange={(e) => setLabel(e.target.value)} />
      <KindSelect value={kind} onChange={setKind} />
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

type ImportStatus = { kind: 'idle' } | { kind: 'ok'; message: string } | { kind: 'error'; errors: string[] };

/** Load a flowchart from a JSON file (validated with Zod), or save the current one. */
function JsonSection(props: {
  nodes: FlowNode[];
  edges: FlowEdge[];
  onLoad: ReturnType<typeof useFlowGraph>['actions']['loadGraph'];
}) {
  const [status, setStatus] = useState<ImportStatus>({ kind: 'idle' });

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ''; // allow picking the same file again
    if (!file) return;

    const result = parseGraphJson(await file.text());
    if (!result.ok) {
      setStatus({ kind: 'error', errors: result.errors });
      return;
    }
    props.onLoad(result.graph);
    setStatus({
      kind: 'ok',
      message: `Loaded ${file.name}: ${result.graph.nodes.length} nodes, ${result.graph.edges.length} edges.`,
    });
  }

  function exportFile() {
    const json = toGraphJson({ nodes: props.nodes, edges: props.edges });
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'flowchart.json';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section>
      <h2>JSON file</h2>
      <label className="file-button">
        Import JSON…
        <input type="file" accept=".json,application/json" onChange={importFile} />
      </label>
      <button type="button" onClick={exportFile}>
        Export JSON
      </button>
      {status.kind === 'ok' && <p className="hint status-ok">{status.message}</p>}
      {status.kind === 'error' && (
        <div className="status-error" role="alert">
          <strong>File not loaded. Fix these and try again:</strong>
          <ul>
            {status.errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="hint">Importing replaces the current chart. Nodes without a position are laid out automatically.</p>
    </section>
  );
}
