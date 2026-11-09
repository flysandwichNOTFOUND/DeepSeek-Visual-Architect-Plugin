import { describe, expect, it } from 'vitest';
import {
  applyBatch,
  applyOperation,
  type GraphDocument,
  type GraphEdge,
  type GraphNode,
  type PatchError,
  type PatchResult,
} from './index';

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const node = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  type: 'process',
  label: id.toUpperCase(),
  position: { x: 0, y: 0 },
  origin: 'user',
  locked: false,
  sourceMessageIds: [],
  ...extra,
});

const edge = (id: string, source: string, target: string, extra: Partial<GraphEdge> = {}): GraphEdge => ({
  id,
  source,
  target,
  origin: 'user',
  locked: false,
  sourceMessageIds: [],
  ...extra,
});

/** a → b → c, plus a feedback edge c → a. `b` has a description and message ids. */
function makeGraph(): GraphDocument {
  return {
    schemaVersion: 1,
    id: 'g',
    revision: 4,
    nodes: [
      node('a', { type: 'input' }),
      node('b', { type: 'decision', description: 'Checks stock', sourceMessageIds: ['m1'], position: { x: 10, y: 150 } }),
      node('c', { type: 'output' }),
    ],
    edges: [edge('ab', 'a', 'b'), edge('bc', 'b', 'c', { label: 'Yes' }), edge('ca', 'c', 'a')],
  };
}

const batch = (operations: unknown[], baseRevision = 4) => ({ id: 'batch-1', baseRevision, operations });

/** Freezes an object and everything inside it, so any mutation throws. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function ok(result: PatchResult): GraphDocument {
  if (!result.ok) throw new Error(JSON.stringify(result.issues, null, 2));
  return result.value;
}

function errors(result: PatchResult): PatchError[] {
  if (result.ok) throw new Error('Expected the patch to fail');
  return result.issues;
}

const ids = (items: { id: string }[]) => items.map((i) => i.id);

// ---------------------------------------------------------------------------
// The five operations (plus update_edge, which the contracts also define)
// ---------------------------------------------------------------------------

describe('add_node', () => {
  it('adds the node and keeps its supplied id', () => {
    const graph = ok(applyBatch(makeGraph(), batch([{ type: 'add_node', node: node('d') }]), { actor: 'user' }));
    expect(ids(graph.nodes)).toEqual(['a', 'b', 'c', 'd']);
    expect(graph.nodes[3]).toEqual(node('d'));
  });

  it('fills schema defaults for metadata the operation leaves out', () => {
    const minimal = { id: 'd', type: 'note', label: 'Hi', position: { x: 1, y: 2 } };
    const graph = ok(applyOperation(makeGraph(), { type: 'add_node', node: minimal }, { actor: 'user' }));
    expect(graph.nodes[3]).toEqual({ ...minimal, origin: 'user', locked: false, sourceMessageIds: [] });
  });

  it('rejects an id that is already used', () => {
    const [error] = errors(applyBatch(makeGraph(), batch([{ type: 'add_node', node: node('b') }]), { actor: 'user' }));
    expect(error).toMatchObject({ code: 'duplicate_id', elementId: 'b', operationIndex: 0 });
  });

  it('rejects a node that fails the schema', () => {
    const bad = { ...node('d'), position: { x: Number.NaN, y: 0 } };
    const [error] = errors(applyOperation(makeGraph(), { type: 'add_node', node: bad }, { actor: 'user' }));
    expect(error).toMatchObject({ code: 'invalid_operation', path: ['node', 'position', 'x'] });
  });
});

describe('update_node', () => {
  it('changes only the patched fields and keeps the rest', () => {
    const graph = ok(
      applyBatch(makeGraph(), batch([{ type: 'update_node', id: 'b', patch: { label: 'In stock?' } }]), { actor: 'user' }),
    );
    expect(graph.nodes[1]).toEqual({ ...makeGraph().nodes[1], label: 'In stock?' });
  });

  it('replaces position as a whole, and removes optional fields set to null', () => {
    const graph = ok(
      applyBatch(
        makeGraph(),
        batch([{ type: 'update_node', id: 'b', patch: { position: { x: 99, y: 7 }, description: null } }]),
        { actor: 'user' },
      ),
    );
    expect(graph.nodes[1]!.position).toEqual({ x: 99, y: 7 });
    expect(graph.nodes[1]).not.toHaveProperty('description');
    expect(graph.nodes[1]!.sourceMessageIds).toEqual(['m1']);
  });

  it('rejects a partial position (both coordinates are required)', () => {
    const [error] = errors(
      applyOperation(makeGraph(), { type: 'update_node', id: 'b', patch: { position: { x: 5 } } }, { actor: 'user' }),
    );
    expect(error!.code).toBe('invalid_operation');
  });

  it.each([
    ['an empty patch', {}],
    ['an id change', { id: 'z' }],
    ['an origin change', { origin: 'ai' }],
    ['an unknown field', { colour: 'red' }],
  ])('rejects %s', (_name, patch) => {
    const result = applyBatch(makeGraph(), batch([{ type: 'update_node', id: 'b', patch }]), { actor: 'user' });
    expect(errors(result)[0]).toMatchObject({ code: 'invalid_operation', operationIndex: 0 });
  });

  it('requires an existing node', () => {
    const [error] = errors(
      applyBatch(makeGraph(), batch([{ type: 'update_node', id: 'ghost', patch: { label: 'x' } }]), { actor: 'user' }),
    );
    expect(error).toMatchObject({ code: 'node_not_found', elementId: 'ghost', operationIndex: 0 });
  });
});

describe('delete_node', () => {
  it('removes the node and every connected edge', () => {
    const graph = ok(applyBatch(makeGraph(), batch([{ type: 'delete_node', id: 'a' }]), { actor: 'user' }));
    expect(ids(graph.nodes)).toEqual(['b', 'c']);
    expect(ids(graph.edges)).toEqual(['bc']); // ab (outgoing) and ca (incoming) are gone
  });

  it('requires an existing node', () => {
    const [error] = errors(applyBatch(makeGraph(), batch([{ type: 'delete_node', id: 'ghost' }]), { actor: 'user' }));
    expect(error).toMatchObject({ code: 'node_not_found', elementId: 'ghost' });
  });
});

describe('add_edge', () => {
  it('adds the edge, allowing cycles', () => {
    const graph = ok(applyBatch(makeGraph(), batch([{ type: 'add_edge', edge: edge('cb', 'c', 'b') }]), { actor: 'user' }));
    expect(ids(graph.edges)).toEqual(['ab', 'bc', 'ca', 'cb']);
  });

  it('rejects a duplicate edge id', () => {
    const [error] = errors(applyBatch(makeGraph(), batch([{ type: 'add_edge', edge: edge('ab', 'b', 'c') }]), { actor: 'user' }));
    expect(error).toMatchObject({ code: 'duplicate_id', elementId: 'ab' });
  });

  it('requires both endpoints to exist', () => {
    const [error] = errors(applyBatch(makeGraph(), batch([{ type: 'add_edge', edge: edge('ax', 'a', 'x') }]), { actor: 'user' }));
    expect(error).toMatchObject({ code: 'missing_endpoint', elementId: 'ax', path: ['operations', 0, 'edge', 'target'] });
  });

  it('can connect a node added earlier in the same batch', () => {
    const graph = ok(
      applyBatch(
        makeGraph(),
        batch([
          { type: 'add_node', node: node('d') },
          { type: 'add_edge', edge: edge('cd', 'c', 'd') },
        ]),
        { actor: 'user' },
      ),
    );
    expect(ids(graph.edges)).toContain('cd');
  });

  it('does not see a node added later in the batch', () => {
    const [error] = errors(
      applyBatch(
        makeGraph(),
        batch([
          { type: 'add_edge', edge: edge('cd', 'c', 'd') },
          { type: 'add_node', node: node('d') },
        ]),
        { actor: 'user' },
      ),
    );
    expect(error).toMatchObject({ code: 'missing_endpoint', operationIndex: 0 });
  });
});

describe('update_edge', () => {
  it('keeps unpatched fields and re-checks endpoints', () => {
    const graph = ok(applyBatch(makeGraph(), batch([{ type: 'update_edge', id: 'bc', patch: { target: 'a' } }]), { actor: 'user' }));
    expect(graph.edges[1]).toEqual({ ...makeGraph().edges[1], target: 'a' });

    const [error] = errors(applyBatch(makeGraph(), batch([{ type: 'update_edge', id: 'bc', patch: { target: 'x' } }]), { actor: 'user' }));
    expect(error!.code).toBe('missing_endpoint');
  });
});

describe('delete_edge', () => {
  it('removes only that edge', () => {
    const graph = ok(applyBatch(makeGraph(), batch([{ type: 'delete_edge', id: 'bc' }]), { actor: 'user' }));
    expect(ids(graph.edges)).toEqual(['ab', 'ca']);
    expect(ids(graph.nodes)).toEqual(['a', 'b', 'c']);
  });

  it('requires an existing edge', () => {
    const [error] = errors(applyBatch(makeGraph(), batch([{ type: 'delete_edge', id: 'zz' }]), { actor: 'user' }));
    expect(error).toMatchObject({ code: 'edge_not_found', elementId: 'zz' });
  });
});

// ---------------------------------------------------------------------------
// Consistency
// ---------------------------------------------------------------------------

describe('batches', () => {
  it('are atomic: a later failure commits nothing and reports only that operation', () => {
    const graph = makeGraph();
    const result = applyBatch(
      graph,
      batch([
        { type: 'update_node', id: 'a', patch: { label: 'Changed' } },
        { type: 'delete_edge', id: 'ab' },
        { type: 'delete_node', id: 'ghost' },
      ]),
      { actor: 'user' },
    );
    expect(errors(result)).toEqual([
      {
        code: 'node_not_found',
        elementId: 'ghost',
        operationIndex: 2,
        path: ['operations', 2, 'id'],
        message: 'Cannot delete node "ghost": it does not exist',
      },
    ]);
    expect(graph).toEqual(makeGraph()); // first two operations were not committed
  });

  it('increment the revision exactly once, however many operations they hold', () => {
    const graph = ok(
      applyBatch(
        makeGraph(),
        batch([
          { type: 'add_node', node: node('d') },
          { type: 'add_edge', edge: edge('cd', 'c', 'd') },
          { type: 'update_node', id: 'a', patch: { label: 'Start' } },
        ]),
        { actor: 'user' },
      ),
    );
    expect(graph.revision).toBe(5);
  });

  it('are a no-op when empty', () => {
    const graph = makeGraph();
    expect(ok(applyBatch(graph, batch([]), { actor: 'ai' }))).toBe(graph);
  });

  it('reject a mismatched baseRevision', () => {
    const [error] = errors(applyBatch(makeGraph(), batch([{ type: 'delete_edge', id: 'ab' }], 3), { actor: 'user' }));
    expect(error).toMatchObject({ code: 'revision_conflict', path: ['baseRevision'] });
  });

  it('reject a malformed envelope', () => {
    const [error] = errors(applyBatch(makeGraph(), { id: 'b', operations: [] }, { actor: 'user' }));
    expect(error).toMatchObject({ code: 'invalid_batch', path: ['baseRevision'] });
  });

  it('applyOperation does not change the revision', () => {
    const graph = ok(applyOperation(makeGraph(), { type: 'delete_edge', id: 'ab' }, { actor: 'user' }));
    expect(graph.revision).toBe(4);
  });

  it('are deterministic', () => {
    const operations = batch([
      { type: 'add_node', node: node('d') },
      { type: 'add_edge', edge: edge('cd', 'c', 'd') },
    ]);
    expect(applyBatch(makeGraph(), operations, { actor: 'ai' })).toEqual(applyBatch(makeGraph(), operations, { actor: 'ai' }));
  });
});

describe('immutability', () => {
  it('never mutates the graph or the operations, including nested objects', () => {
    const graph = deepFreeze(makeGraph());
    const operations = deepFreeze(
      batch([
        { type: 'add_node', node: node('d', { position: { x: 1, y: 1 }, sourceMessageIds: ['m9'] }) },
        { type: 'update_node', id: 'b', patch: { position: { x: 50, y: 60 }, sourceMessageIds: ['m2'] } },
        { type: 'add_edge', edge: edge('cd', 'c', 'd') },
        { type: 'update_edge', id: 'bc', patch: { label: null } },
        { type: 'delete_node', id: 'a' },
      ]),
    );
    const graphBefore = structuredClone(graph);
    const operationsBefore = structuredClone(operations);

    const result = ok(applyBatch(graph, operations, { actor: 'user' })); // frozen inputs: any mutation throws

    expect(graph).toEqual(graphBefore);
    expect(operations).toEqual(operationsBefore);
    // The result does not share nested objects with the caller's operations.
    const ops = operations.operations as { node?: GraphNode; patch?: { position?: object } }[];
    expect(result.nodes.find((n) => n.id === 'd')!.position).not.toBe(ops[0]!.node!.position);
    expect(result.nodes.find((n) => n.id === 'b')!.position).not.toBe(ops[1]!.patch!.position);
  });
});

// ---------------------------------------------------------------------------
// AI lock protection
// ---------------------------------------------------------------------------

describe('AI actor', () => {
  /** `b` and edge `ca` are locked. */
  const lockedGraph = (): GraphDocument => {
    const graph = makeGraph();
    return {
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === 'b' ? { ...n, locked: true } : n)),
      edges: graph.edges.map((e) => (e.id === 'ca' ? { ...e, locked: true } : e)),
    };
  };

  it.each([
    ['update a locked node', { type: 'update_node', id: 'b', patch: { label: 'x' } }, 'b'],
    ['delete a locked node', { type: 'delete_node', id: 'b' }, 'b'],
    ['delete a locked edge', { type: 'delete_edge', id: 'ca' }, 'ca'],
    ['update a locked edge', { type: 'update_edge', id: 'ca', patch: { label: 'x' } }, 'ca'],
    ['indirectly delete a locked edge by deleting its node', { type: 'delete_node', id: 'c' }, 'ca'],
  ])('cannot %s', (_name, operation, elementId) => {
    const [error] = errors(applyBatch(lockedGraph(), batch([operation]), { actor: 'ai' }));
    expect(error).toMatchObject({ code: 'locked', elementId, operationIndex: 0 });
    // The same operation is fine for the user.
    expect(applyBatch(lockedGraph(), batch([operation]), { actor: 'user' }).ok).toBe(true);
  });

  it.each([
    ['unlock a locked node', { type: 'update_node', id: 'b', patch: { locked: false } }, 'locked'],
    ['lock an unlocked node', { type: 'update_node', id: 'a', patch: { locked: true } }, 'lock_change_forbidden'],
    ['lock an unlocked edge', { type: 'update_edge', id: 'ab', patch: { locked: true } }, 'lock_change_forbidden'],
    ['add a locked node', { type: 'add_node', node: node('d', { locked: true }) }, 'lock_change_forbidden'],
    ['add a locked edge', { type: 'add_edge', edge: edge('ac', 'a', 'c', { locked: true }) }, 'lock_change_forbidden'],
  ])('cannot %s', (_name, operation, code) => {
    expect(errors(applyBatch(lockedGraph(), batch([operation]), { actor: 'ai' }))[0]!.code).toBe(code);
  });

  it('cannot claim to be the user: added elements are recorded as AI-made', () => {
    const graph = ok(
      applyBatch(
        makeGraph(),
        batch([
          { type: 'add_node', node: node('d', { origin: 'user' }) },
          { type: 'add_edge', edge: edge('cd', 'c', 'd', { origin: 'user' }) },
        ]),
        { actor: 'ai' },
      ),
    );
    expect(graph.nodes.at(-1)!.origin).toBe('ai');
    expect(graph.edges.at(-1)!.origin).toBe('ai');
  });

  it('cannot smuggle an actor into the batch JSON', () => {
    const [error] = errors(applyBatch(makeGraph(), { ...batch([]), actor: 'user' }, { actor: 'ai' }));
    expect(error!.code).toBe('invalid_batch');
  });

  it('can still edit unlocked elements', () => {
    const graph = ok(applyBatch(lockedGraph(), batch([{ type: 'update_node', id: 'a', patch: { label: 'Start' } }]), { actor: 'ai' }));
    expect(graph.nodes[0]!.label).toBe('Start');
  });
});
