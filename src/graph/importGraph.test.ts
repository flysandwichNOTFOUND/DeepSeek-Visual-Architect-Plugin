import { describe, expect, it } from 'vitest';
import oldFormat from '../../examples/old-format-flowchart.json';
import checkoutFlow from '../../examples/checkout-flow.json';
import { formatIssues, importGraphFile } from './index';

describe('importGraphFile', () => {
  it('converts a file saved by the old app version', () => {
    const result = importGraphFile(oldFormat, { id: 'flowchart' });
    if (!result.ok) throw new Error(formatIssues(result.issues).join('\n'));
    const { document, convertedFromOldFormat } = result.value;

    expect(convertedFromOldFormat).toBe(true);
    expect(document).toMatchObject({ schemaVersion: 1, id: 'flowchart', revision: 0 });
    expect(document.nodes).toHaveLength(9);
    expect(document.edges).toHaveLength(9);
    expect(document.nodes[0]).toEqual({
      id: 'cart',
      type: 'input',
      label: 'Customer checks out',
      description: 'Category: User',
      position: { x: 497, y: -4 },
      origin: 'user',
      locked: false,
      sourceMessageIds: [],
    });
    expect(document.nodes.map((n) => n.type)).toContain('output');
    expect(document.edges[1]).toMatchObject({ id: 'no-stock', sourceHandle: 'left' });
  });

  it('lays out old nodes that have no position, and names unnamed ones', () => {
    const result = importGraphFile({
      nodes: [
        { id: 'a', label: 'Start', kind: 'start' },
        { id: 'b', label: '', kind: 'end' },
      ],
      edges: [{ source: 'a', target: 'b' }],
    });
    if (!result.ok) throw new Error(formatIssues(result.issues).join('\n'));
    const [a, b] = result.value.document.nodes;
    expect(a!.position).toEqual({ x: 0, y: 0 });
    expect(b!.position).toEqual({ x: 0, y: 150 });
    expect(b!.label).toBe('(unnamed)');
    expect(result.value.document.edges[0]!.id).toBe('e0-a-b');
  });

  it('loads current-format documents unchanged', () => {
    const result = importGraphFile(checkoutFlow);
    expect(result.ok && result.value.convertedFromOldFormat).toBe(false);
  });

  it('still rejects broken files, reporting against the current format', () => {
    const result = importGraphFile({ nodes: [{ id: 'a', kind: 'start' }] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(formatIssues(result.issues)).toContain('schemaVersion: Invalid input: expected 1');
  });

  it('rejects an old-format file whose edges point to missing nodes', () => {
    const result = importGraphFile({ nodes: [{ id: 'a', label: 'A', kind: 'start' }], edges: [{ source: 'a', target: 'x' }] });
    expect(result.ok).toBe(false);
  });
});
