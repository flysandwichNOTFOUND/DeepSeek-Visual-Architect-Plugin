import type { GraphDocument, GraphOperation } from '../graph/index';

/**
 * Plain-English lines for a batch, e.g. `Add decision "In stock?"` or
 * `Connect "A" → "B" (Yes)`, so the user can see what a proposal does before
 * applying it. Nodes added earlier in the batch are named too.
 */
export function describeOperations(operations: GraphOperation[], doc: GraphDocument): string[] {
  const labels = new Map(doc.nodes.map((n) => [n.id, n.label]));
  const edges = new Map(doc.edges.map((e) => [e.id, e]));
  const name = (id: string) => `"${labels.get(id) ?? id}"`;

  return operations.map((op) => {
    switch (op.type) {
      case 'add_node':
        labels.set(op.node.id, op.node.label);
        return `Add ${op.node.type} "${op.node.label}"`;
      case 'update_node':
        return `Change ${name(op.id)}: ${Object.keys(op.patch).join(', ')}`;
      case 'delete_node':
        return `Delete ${name(op.id)} and its connections`;
      case 'add_edge': {
        edges.set(op.edge.id, op.edge);
        const label = op.edge.label ? ` (${op.edge.label})` : '';
        return `Connect ${name(op.edge.source)} → ${name(op.edge.target)}${label}`;
      }
      case 'update_edge': {
        const edge = edges.get(op.id);
        const which = edge ? `${name(edge.source)} → ${name(edge.target)}` : `edge "${op.id}"`;
        return `Change connection ${which}: ${Object.keys(op.patch).join(', ')}`;
      }
      case 'delete_edge': {
        const edge = edges.get(op.id);
        return edge ? `Remove connection ${name(edge.source)} → ${name(edge.target)}` : `Remove edge "${op.id}"`;
      }
    }
  });
}
