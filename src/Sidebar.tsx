import { useEffect, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react';
import { AiPanel } from './AiPanel';
import type { AiInbox } from './ai/useAiInbox';
import type { DshBridge, DshMessage } from './ai/useDshBridge';
import { NODE_TYPE_LABELS, type FlowEdge, type FlowNode } from './graph/flowAdapter';
import {
  formatIssues,
  NODE_TYPES,
  importGraphFile,
  type EdgePatch,
  type GraphDocument,
  type GraphEdge,
  type GraphNode,
  type NodePatch,
  type NodeType,
  type Origin,
} from './graph/index';
import type { Feedback, useGraphDocument } from './graph/useGraphDocument';
import type { VersionHistory } from './graph/useVersionHistory';
import { usePalette } from './ui/usePalette';
import { VersionsPanel } from './VersionsPanel';

type Actions = ReturnType<typeof useGraphDocument>['actions'] & {
  saveVersion: (message: string) => void;
  checkoutVersion: (id: string) => void;
};

type Props = {
  doc: GraphDocument;
  nodes: FlowNode[];
  edges: FlowEdge[];
  feedback: Feedback;
  actions: Actions;
  inbox: AiInbox;
  dsh: DshBridge;
  history: VersionHistory;
};

/** Left panel: edit the graph by hand, or load / apply JSON files. */
export function Sidebar({ doc, nodes, edges, feedback, actions, inbox, dsh, history }: Props) {
  const selectedNodes = nodes.filter((n) => n.selected);
  const selectedEdges = edges.filter((e) => e.selected);
  const node = selectedNodes.length === 1 && selectedEdges.length === 0 ? selectedNodes[0]!.data.node : undefined;
  const edge = selectedEdges.length === 1 && selectedNodes.length === 0 ? selectedEdges[0]!.data?.edge : undefined;

  return (
    <aside className="sidebar" aria-label="Graph editor">
      <header className="sidebar__header">
        <div>
          <h1>Graph editor</h1>
          <span className="sidebar__revision" title="Goes up by one for every committed change">
            revision {doc.revision}
          </span>
        </div>
        <PaletteSwitch />
      </header>

      <FeedbackBox feedback={feedback} onDismiss={actions.dismissFeedback} />

      <AiPanel inbox={inbox} doc={doc} dsh={dsh} onUnlink={actions.unlinkSession} />

      <AddNodeForm onAdd={actions.addNode} />

      <section>
        <h2>Selected</h2>
        {node && <NodeEditor key={node.id} node={node} actions={actions} sources={dsh.messages} />}
        {edge && <EdgeEditor key={edge.id} edge={edge} nodes={nodes} actions={actions} sources={dsh.messages} />}
        {!node && !edge && (
          <p className="hint">
            {selectedNodes.length + selectedEdges.length > 1
              ? `${selectedNodes.length} nodes and ${selectedEdges.length} edges selected.`
              : 'Click a node or an edge to edit it. Drag nodes to move them.'}
          </p>
        )}
        <button
          type="button"
          className="danger"
          disabled={selectedNodes.length === 0 && selectedEdges.length === 0}
          onClick={actions.deleteSelected}
        >
          Delete selected
        </button>
      </section>

      <ConnectForm nodes={nodes} onConnect={actions.connect} />

      <VersionsPanel doc={doc} history={history} onSave={actions.saveVersion} onCheckout={actions.checkoutVersion} />

      <JsonSection doc={doc} actions={actions} />
    </aside>
  );
}

/** Switches the whole UI to black, white and grays. */
function PaletteSwitch() {
  const { palette, setPalette } = usePalette();
  const mono = palette === 'mono';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={mono}
      className="switch"
      title="Use only black, white and gray"
      onClick={() => setPalette(mono ? 'color' : 'mono')}
    >
      <span className="switch__track" aria-hidden="true">
        <span className="switch__thumb" />
      </span>
      Black &amp; white
    </button>
  );
}

// ---------------------------------------------------------------------------
// Editors
// ---------------------------------------------------------------------------

type Sources = Record<string, DshMessage>;

const SOURCE_LABELS: Record<DshMessage['role'], string> = { user: 'You', assistant: 'Assistant', subagent: 'Sub-agent report' };

function NodeEditor({ node, actions, sources }: { node: GraphNode; actions: Actions; sources: Sources }) {
  const update = (patch: NodePatch) => actions.updateNode(node.id, patch);

  return (
    <>
      <label>
        Label
        <CommitText value={node.label} onCommit={(label) => update({ label })} />
      </label>
      <label>
        Type
        <TypeSelect value={node.type} onChange={(type) => update({ type })} />
      </label>
      <label>
        Description
        <CommitText
          multiline
          value={node.description ?? ''}
          placeholder="Shown when inspecting the node"
          onCommit={(text) => update({ description: text.trim() ? text : null })}
        />
      </label>
      <div className="row">
        <PositionInput axis="x" value={node.position.x} onCommit={(x) => update({ position: { ...node.position, x } })} />
        <PositionInput axis="y" value={node.position.y} onCommit={(y) => update({ position: { ...node.position, y } })} />
      </div>
      <LockToggle locked={node.locked} onChange={(locked) => update({ locked })} />
      <Provenance origin={node.origin} messages={node.sourceMessageIds} id={node.id} sources={sources} />
    </>
  );
}

function EdgeEditor(props: { edge: GraphEdge; nodes: FlowNode[]; actions: Actions; sources: Sources }) {
  const { edge, nodes, actions, sources } = props;
  const name = (id: string) => nodes.find((n) => n.id === id)?.data.node.label ?? id;
  const update = (patch: EdgePatch) => actions.updateEdge(edge.id, patch);

  return (
    <>
      <p className="hint">
        Edge: <strong>{name(edge.source)}</strong> → <strong>{name(edge.target)}</strong>
      </p>
      <label>
        Label
        <CommitText
          value={edge.label ?? ''}
          placeholder='e.g. "Yes" or "Failure"'
          onCommit={(text) => update({ label: text.trim() ? text : null })}
        />
      </label>
      <LockToggle locked={edge.locked} onChange={(locked) => update({ locked })} />
      <Provenance origin={edge.origin} messages={edge.sourceMessageIds} id={edge.id} sources={sources} />
    </>
  );
}

function LockToggle({ locked, onChange }: { locked: boolean; onChange: (locked: boolean) => void }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={locked} onChange={(e) => onChange(e.target.checked)} />
      Locked (AI can't change it)
    </label>
  );
}

/** Who made it, and the conversation messages it came from (text from the DSH plugin). */
function Provenance(props: { origin: Origin; messages: string[]; id: string; sources: Sources }) {
  const { origin, messages, id, sources } = props;
  const known = messages.filter((m) => sources[m]);
  const unknown = messages.length - known.length;
  return (
    <>
      <p className="hint">
        ID <code>{id}</code> · created by {origin === 'ai' ? 'AI' : 'you'}
      </p>
      {messages.length > 0 && (
        <details className="sources" open={known.length > 0 && known.length <= 4}>
          <summary>
            From {messages.length} conversation message{messages.length > 1 ? 's' : ''}
          </summary>
          <ol>
            {known.map((m) => {
              const source = sources[m]!;
              return (
                <li key={m} className={`sources__item sources__item--${source.role}`}>
                  <span className="sources__who">
                    {SOURCE_LABELS[source.role]} · turn {source.turn}
                  </span>
                  <span className="sources__text">{source.text}</span>
                </li>
              );
            })}
          </ol>
          {unknown > 0 && (
            <p className="hint">
              {unknown} message{unknown > 1 ? 's' : ''} not available here (from a DSH run this browser didn't see):{' '}
              {messages.filter((m) => !sources[m]).join(', ')}
            </p>
          )}
        </details>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Add / connect
// ---------------------------------------------------------------------------

function AddNodeForm({ onAdd }: { onAdd: (type: NodeType, label: string) => void }) {
  const [label, setLabel] = useState('');
  const [type, setType] = useState<NodeType>('process');

  function submit(event: FormEvent) {
    event.preventDefault();
    onAdd(type, label.trim() || NODE_TYPE_LABELS[type]);
    setLabel('');
  }

  return (
    <form onSubmit={submit}>
      <h2>Add node</h2>
      <input placeholder="Label" value={label} onChange={(e) => setLabel(e.target.value)} />
      <TypeSelect value={type} onChange={setType} />
      <button type="submit">Add node</button>
    </form>
  );
}

function ConnectForm(props: { nodes: FlowNode[]; onConnect: (source: string, target: string) => void }) {
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const exists = (id: string) => props.nodes.some((n) => n.id === id);
  const canConnect = exists(source) && exists(target);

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

// ---------------------------------------------------------------------------
// JSON files
// ---------------------------------------------------------------------------

function JsonSection({ doc, actions }: { doc: GraphDocument; actions: Actions }) {
  async function readJson(event: ChangeEvent<HTMLInputElement>): Promise<{ name: string; data: unknown } | undefined> {
    const file = event.target.files?.[0];
    event.target.value = ''; // allow picking the same file again
    if (!file) return undefined;
    try {
      return { name: file.name, data: JSON.parse(await file.text()) as unknown };
    } catch (error) {
      actions.showError(`${file.name} was not loaded`, [{ path: [], message: `Not valid JSON: ${(error as Error).message}` }]);
      return undefined;
    }
  }

  async function importDocument(event: ChangeEvent<HTMLInputElement>) {
    const file = await readJson(event);
    if (!file) return;
    const result = importGraphFile(file.data, { id: file.name.replace(/\.json$/i, '') });
    if (!result.ok) {
      actions.showError(`${file.name} was not loaded`, result.issues);
      return;
    }
    const { document, convertedFromOldFormat } = result.value;
    const summary = `${document.nodes.length} nodes, ${document.edges.length} edges`;
    actions.loadDocument(
      document,
      convertedFromOldFormat
        ? `Converted ${file.name} from the old format (${summary}). Export it to save it in the new format.`
        : `Loaded ${file.name}: ${summary}, revision ${document.revision}.`,
    );
  }

  async function applyBatchFile(event: ChangeEvent<HTMLInputElement>) {
    const file = await readJson(event);
    if (file) actions.applyAiBatch(file.data, file.name);
  }

  function exportDocument() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${doc.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section>
      <h2>JSON files</h2>
      <FileButton label="Import document…" onChange={importDocument} />
      <button type="button" onClick={exportDocument}>
        Export document
      </button>
      <FileButton label="Apply AI batch…" onChange={applyBatchFile} />
      <p className="hint">
        A document replaces the whole graph. An AI batch is a list of operations applied as one change: it must be based
        on the current revision and can't touch locked elements.
      </p>
    </section>
  );
}

function FileButton({ label, onChange }: { label: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void }) {
  return (
    <label className="file-button">
      {label}
      <input type="file" accept=".json,application/json" onChange={onChange} />
    </label>
  );
}

function FeedbackBox({ feedback, onDismiss }: { feedback: Feedback; onDismiss: () => void }) {
  if (feedback.kind === 'none') return null;
  if (feedback.kind === 'ok') return <p className="hint status-ok">{feedback.message}</p>;
  return (
    <div className="status-error" role="alert">
      <strong>{feedback.title}:</strong>
      <ul>
        {formatIssues(feedback.issues).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <button type="button" className="link-button" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small inputs
// ---------------------------------------------------------------------------

/**
 * A text field that commits on Enter (Ctrl+Enter in a multi-line box) or when
 * it loses focus, not on every keystroke, so one edit is one revision.
 * Escape cancels.
 */
function CommitText(props: { value: string; onCommit: (value: string) => void; multiline?: boolean; placeholder?: string }) {
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);

  const commit = () => {
    if (draft !== props.value) props.onCommit(draft);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') setDraft(props.value);
    if (event.key === 'Enter' && (!props.multiline || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      commit();
    }
  };
  const shared = {
    value: draft,
    placeholder: props.placeholder,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: commit,
    onKeyDown,
  };
  return props.multiline ? <textarea rows={3} {...shared} /> : <input {...shared} />;
}

function PositionInput(props: { axis: 'x' | 'y'; value: number; onCommit: (value: number) => void }) {
  const shown = String(Math.round(props.value));
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);

  const commit = () => {
    const value = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(value)) {
      if (value !== props.value) props.onCommit(value);
    } else {
      setDraft(shown);
    }
  };

  return (
    <label>
      {props.axis.toUpperCase()}
      <input
        type="number"
        step={10}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </label>
  );
}

function TypeSelect(props: { value: NodeType; onChange: (type: NodeType) => void }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value as NodeType)}>
      {NODE_TYPES.map((type) => (
        <option key={type} value={type}>
          {NODE_TYPE_LABELS[type]}
        </option>
      ))}
    </select>
  );
}

function NodeSelect(props: { label: string; nodes: FlowNode[]; value: string; onChange: (id: string) => void }) {
  return (
    <label>
      {props.label}
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        <option value="">Choose a node…</option>
        {props.nodes.map((n) => (
          <option key={n.id} value={n.id}>
            {n.data.node.label}
          </option>
        ))}
      </select>
    </label>
  );
}
