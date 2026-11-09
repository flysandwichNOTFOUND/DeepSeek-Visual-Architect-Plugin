import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import {
  applyBatch,
  edgePatchSchema,
  formatIssues,
  graphDocumentSchema,
  graphEdgeSchema,
  graphNodeSchema,
  graphOperationSchema,
  nodePatchSchema,
  operationBatchSchema,
  validateGraph,
  type EdgePatch,
  type GraphDocument,
  type GraphDocumentInput,
  type GraphEdge,
  type GraphNode,
  type GraphOperation,
  type NodePatch,
  type OperationBatch,
} from './index';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A small decision diagram with a feedback loop. Metadata left out to test defaults. */
const decisionDiagram: GraphDocumentInput = {
  schemaVersion: 1,
  id: 'order-flow',
  revision: 0,
  nodes: [
    { id: 'order', type: 'input', label: 'Order received', position: { x: 0, y: 0 } },
    { id: 'stock', type: 'decision', label: 'In stock?', position: { x: 0, y: 150 } },
    { id: 'ship', type: 'process', label: 'Ship order', position: { x: 0, y: 300 } },
    { id: 'done', type: 'output', label: 'Confirmation sent', position: { x: 0, y: 450 } },
    {
      id: 'why',
      type: 'note',
      label: 'Restock check',
      description: 'Retries once a day until stock arrives.',
      position: { x: 250, y: 150 },
      origin: 'ai',
      sourceMessageIds: ['msg-12'],
    },
  ],
  edges: [
    { id: 'e1', source: 'order', target: 'stock' },
    { id: 'e2', source: 'stock', target: 'ship', label: 'Yes' },
    { id: 'e3', source: 'stock', target: 'stock', label: 'No' }, // feedback loop
    { id: 'e4', source: 'ship', target: 'done' },
  ],
};

/** The diagram as a validated document, with one locked node and one locked edge. */
function lockedGraph(): GraphDocument {
  const result = validateGraph(decisionDiagram);
  if (!result.ok) throw new Error(formatIssues(result.issues).join('\n'));
  const graph = result.value;
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (n.id === 'ship' ? { ...n, locked: true } : n)),
    edges: graph.edges.map((e) => (e.id === 'e4' ? { ...e, locked: true } : e)),
  };
}

const batch = (operations: unknown[], baseRevision = 0) => ({ id: 'batch-1', baseRevision, operations });

// ---------------------------------------------------------------------------
// The five focused examples
// ---------------------------------------------------------------------------

describe('contracts', () => {
  it('accepts a valid decision diagram, fills metadata defaults and allows cycles', () => {
    const result = validateGraph(decisionDiagram);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const order = result.value.nodes[0]!;
    expect(order).toMatchObject({ origin: 'user', locked: false, sourceMessageIds: [] });
    expect(order).not.toHaveProperty('description');
    expect(result.value.nodes[4]).toMatchObject({ origin: 'ai', sourceMessageIds: ['msg-12'] });
    expect(result.value.edges[2]).toMatchObject({ source: 'stock', target: 'stock' });
  });

  it('rejects a node with invalid coordinates', () => {
    for (const x of [Number.NaN, Number.POSITIVE_INFINITY, '10']) {
      const result = graphNodeSchema.safeParse({ id: 'n', type: 'process', label: 'N', position: { x, y: 0 } });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(['position', 'x']);
    }
  });

  it('rejects an edge that references a missing node', () => {
    const result = validateGraph({
      ...decisionDiagram,
      edges: [...decisionDiagram.edges, { id: 'e5', source: 'done', target: 'ghost' }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(formatIssues(result.issues)).toEqual(['edges.4.target: Edge "e5" points to missing node "ghost"']);
  });

  it('rejects an empty update patch', () => {
    const result = graphOperationSchema.safeParse({ type: 'update_node', id: 'ship', patch: {} });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Patch must change at least one field');
  });

  it('rejects an AI batch that targets a locked element, and leaves the graph unchanged', () => {
    const graph = lockedGraph();
    const proposal = batch([
      { type: 'update_node', id: 'order', patch: { label: 'Order placed' } },
      { type: 'update_node', id: 'ship', patch: { label: 'Ship today' } },
    ]);

    const result = applyBatch(graph, proposal, { actor: 'ai' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(formatIssues(result.issues)).toEqual([
      'operations.1.id: Node "ship" is locked; AI operations cannot modify it',
    ]);
    expect(graph.nodes[0]!.label).toBe('Order received'); // first operation not committed either
    expect(graph.revision).toBe(0);

    // The same change made by the user is allowed.
    expect(applyBatch(graph, proposal, { actor: 'user' }).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Schema details
// ---------------------------------------------------------------------------

describe('schemas', () => {
  it('rejects empty or blank ids and labels', () => {
    expect(graphNodeSchema.safeParse({ id: '', type: 'process', label: 'A', position: { x: 0, y: 0 } }).success).toBe(false);
    expect(graphNodeSchema.safeParse({ id: 'a', type: 'process', label: '   ', position: { x: 0, y: 0 } }).success).toBe(false);
  });

  it('rejects unsupported node types and unknown fields', () => {
    expect(graphNodeSchema.safeParse({ id: 'a', type: 'start', label: 'A', position: { x: 0, y: 0 } }).success).toBe(false);
    expect(graphNodeSchema.safeParse({ id: 'a', type: 'note', label: 'A', position: { x: 0, y: 0 }, color: 'red' }).success).toBe(false);
  });

  it('rejects edges with empty endpoints', () => {
    expect(graphEdgeSchema.safeParse({ id: 'e', source: '', target: 'b' }).success).toBe(false);
  });

  it('does not let a patch change an id or origin, or carry unknown fields', () => {
    expect(nodePatchSchema.safeParse({ id: 'other' }).success).toBe(false);
    expect(nodePatchSchema.safeParse({ origin: 'ai' }).success).toBe(false);
    expect(edgePatchSchema.safeParse({ colour: 'red' }).success).toBe(false);
    expect(nodePatchSchema.safeParse({ description: null }).success).toBe(true); // null = remove
  });

  it('rejects unknown operation types, but accepts an empty batch (a no-op)', () => {
    expect(graphOperationSchema.safeParse({ type: 'rename_node', id: 'a' }).success).toBe(false);
    expect(operationBatchSchema.safeParse(batch([])).success).toBe(true);
  });

  it('flags duplicate node and edge ids', () => {
    const result = validateGraph({
      ...decisionDiagram,
      nodes: [...decisionDiagram.nodes, { id: 'ship', type: 'process', label: 'Copy', position: { x: 0, y: 0 } }],
      edges: [...decisionDiagram.edges, { id: 'e1', source: 'order', target: 'done' }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => i.message)).toEqual(['Duplicate node ID "ship"', 'Duplicate edge ID "e1"']);
  });
});

// ---------------------------------------------------------------------------
// Batch application rules
// ---------------------------------------------------------------------------

describe('applyBatch', () => {
  it('increments the revision once for a whole batch, and applies operations in order', () => {
    const graph = lockedGraph();
    const result = applyBatch(
      graph,
      batch([
        { type: 'add_node', node: { id: 'notify', type: 'output', label: 'Email customer', position: { x: 200, y: 450 }, origin: 'ai' } },
        { type: 'add_edge', edge: { id: 'e5', source: 'ship', target: 'notify', origin: 'ai' } },
        { type: 'update_node', id: 'order', patch: { description: 'From the web shop' } },
      ]),
      { actor: 'ai' },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.revision).toBe(1);
    expect(result.value.nodes).toHaveLength(6);
    expect(result.value.nodes[0]!.description).toBe('From the web shop');
    expect(graph.nodes).toHaveLength(5); // input untouched
  });

  it('deletes connected edges along with a node', () => {
    const result = applyBatch(lockedGraph(), batch([{ type: 'delete_node', id: 'stock' }]), { actor: 'user' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.edges.map((e) => e.id)).toEqual(['e4']);
  });

  it('refuses an AI node deletion that would remove a locked edge', () => {
    const result = applyBatch(lockedGraph(), batch([{ type: 'delete_node', id: 'done' }]), { actor: 'ai' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]!.message).toBe('Deleting node "done" would also delete locked edge "e4"');
  });

  it('errors when updating or deleting a missing element', () => {
    const result = applyBatch(
      lockedGraph(),
      batch([
        { type: 'update_edge', id: 'nope', patch: { label: 'x' } },
        { type: 'delete_node', id: 'ghost' },
      ]),
      { actor: 'user' },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(formatIssues(result.issues)).toEqual([
      'operations.0.id: Cannot update edge "nope": it does not exist',
      'operations.1.id: Cannot delete node "ghost": it does not exist',
    ]);
  });

  it('does not let AI lock or unlock elements', () => {
    const result = applyBatch(lockedGraph(), batch([{ type: 'update_node', id: 'order', patch: { locked: true } }]), {
      actor: 'ai',
    });
    expect(result.ok).toBe(false);
  });

  it('refuses a batch based on an outdated revision', () => {
    const graph = { ...lockedGraph(), revision: 3 };
    const result = applyBatch(graph, batch([{ type: 'delete_edge', id: 'e1' }], 2), { actor: 'ai' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]!.path).toEqual(['baseRevision']);
  });
});

// ---------------------------------------------------------------------------
// TypeScript interfaces and Zod schemas describe the same structures.
// (Checked by the type checker: `npm run typecheck` / `npm test`.)
// ---------------------------------------------------------------------------

describe('types match schemas', () => {
  it('has identical TypeScript and Zod shapes', () => {
    expectTypeOf<z.output<typeof graphNodeSchema>>().toEqualTypeOf<GraphNode>();
    expectTypeOf<z.output<typeof graphEdgeSchema>>().toEqualTypeOf<GraphEdge>();
    expectTypeOf<z.output<typeof nodePatchSchema>>().toEqualTypeOf<NodePatch>();
    expectTypeOf<z.output<typeof edgePatchSchema>>().toEqualTypeOf<EdgePatch>();
    expectTypeOf<z.output<typeof graphOperationSchema>>().toEqualTypeOf<GraphOperation>();
    expectTypeOf<z.output<typeof operationBatchSchema>>().toEqualTypeOf<OperationBatch>();
    expectTypeOf<z.output<typeof graphDocumentSchema>>().toEqualTypeOf<GraphDocument>();
  });
});
