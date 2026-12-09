import { describe, expect, it } from 'vitest';
import { makeProposal, parseReply } from '../../dsh-plugin/lib/flowchart.js';
import { applyBatch, parseAiOutput, type GraphDocument } from '../graph/index';

// The DSH plugin (dsh-plugin/) builds proposals in plain JavaScript. These
// checks run its output through the app's own contract and patch engine.

const FIRST = `{"summary": "Order flow", "nodes": [
  {"id": "order", "type": "input", "label": "Order placed"},
  {"id": "In Stock", "type": "decision", "label": "In stock?"},
  {"id": "ship", "type": "process", "label": "Ship it"},
  {"id": "restock", "type": "process", "label": "Restock"},
  {"id": "done", "type": "output", "label": "Delivered"},
  {"id": "risk", "type": "note", "label": "Supplier delays"}],
 "edges": [
  {"source": "order", "target": "In Stock"},
  {"source": "in-stock", "target": "ship", "label": "Yes"},
  {"source": "in-stock", "target": "restock", "label": "No"},
  {"source": "restock", "target": "in-stock"},
  {"source": "ship", "target": "done"},
  {"source": "restock", "target": "risk"}]}`;

const SECOND = `{"summary": "Add payment", "operations": [
  {"op": "add_node", "id": "pay", "type": "decision", "label": "Paid?"},
  {"op": "add_edge", "source": "order", "target": "pay"},
  {"op": "add_edge", "source": "pay", "target": "in-stock", "label": "Yes"},
  {"op": "update_node", "id": "done", "description": "Customer confirms receipt"},
  {"op": "delete_node", "id": "risk"}]}`;

describe('DSH plugin proposals', () => {
  it('produce a document and a batch the app accepts', () => {
    const first = makeProposal(parseReply(FIRST), null, 'session-1234abcd', ['m1']);
    const doc = parseAiOutput(first.proposal);
    expect(doc.ok ? [] : doc.issues).toEqual([]);
    if (!doc.ok || doc.value.kind !== 'document') throw new Error('expected a document');

    const second = makeProposal(parseReply(SECOND), first.graph, 'session-1234abcd', ['m2']);
    const batch = parseAiOutput(second.proposal);
    expect(batch.ok ? [] : batch.issues).toEqual([]);
    if (!batch.ok || batch.value.kind !== 'batch') throw new Error('expected a batch');

    const applied = applyBatch(doc.value.document, batch.value.batch, { actor: 'ai' });
    expect(applied.ok ? [] : applied.issues).toEqual([]);
    if (!applied.ok) return;
    // What the plugin remembers matches what the app ends up with.
    const remembered = second.graph as GraphDocument;
    expect(applied.value.revision).toBe(remembered.revision);
    expect(applied.value.nodes.map((n) => n.id).sort()).toEqual(remembered.nodes.map((n) => n.id).sort());
    expect(applied.value.edges.map((e) => e.id).sort()).toEqual(remembered.edges.map((e) => e.id).sort());
  });

  it("leave the user's own and locked items alone, and still apply to the user's graph", () => {
    const first = makeProposal(parseReply(FIRST), null, 'session-1234abcd', ['m1']);
    const parsed = parseAiOutput(first.proposal);
    if (!parsed.ok || parsed.value.kind !== 'document') throw new Error('expected a document');
    let doc = parsed.value.document;

    // The user edits the graph in the app: renames an AI step, locks one,
    // adds their own step and joins it from the output (any dot to any dot).
    const user = applyBatch(
      doc,
      {
        id: 'b-user',
        baseRevision: doc.revision,
        operations: [
          { type: 'update_node', id: 'ship', patch: { label: 'Ship by courier' } },
          { type: 'update_node', id: 'restock', patch: { locked: true } },
          {
            type: 'add_node',
            node: { id: 'survey', type: 'process', label: 'Send survey', position: { x: 0, y: 900 }, origin: 'user', locked: false, sourceMessageIds: [] },
          },
          {
            type: 'add_edge',
            edge: { id: 'e-u', source: 'done', target: 'survey', sourceHandle: 'top', targetHandle: 'top', origin: 'user', locked: false, sourceMessageIds: [] },
          },
        ],
      },
      { actor: 'user' },
    );
    if (!user.ok) throw new Error(JSON.stringify(user.issues));
    doc = user.value;

    // The model tries to change both protected items and adds a step after the user's.
    const reply = parseReply(`{"operations": [
      {"op": "update_node", "id": "survey", "label": "AI rename"},
      {"op": "delete_node", "id": "restock"},
      {"op": "add_node", "id": "thanks", "type": "output", "label": "Say thanks"},
      {"op": "add_edge", "source": "survey", "target": "thanks"}]}`);
    const next = makeProposal(reply, doc, 'session-1234abcd', ['m3']);
    expect(next.skipped).toHaveLength(2);
    const batch = parseAiOutput(next.proposal);
    if (!batch.ok || batch.value.kind !== 'batch') throw new Error('expected a batch');
    expect(batch.value.sessionId).toBe('session-1234abcd');

    const applied = applyBatch(doc, batch.value.batch, { actor: 'ai' });
    expect(applied.ok ? [] : applied.issues).toEqual([]);
    if (!applied.ok) return;
    const byId = new Map(applied.value.nodes.map((n) => [n.id, n]));
    expect(byId.get('survey')?.label).toBe('Send survey');
    expect(byId.get('ship')?.label).toBe('Ship by courier');
    expect(byId.has('restock')).toBe(true);
    expect(byId.has('thanks')).toBe(true);
    expect(applied.value.edges.some((e) => e.id === 'e-u')).toBe(true);
  });
});
