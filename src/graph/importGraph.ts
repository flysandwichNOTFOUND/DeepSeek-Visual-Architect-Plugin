import { z } from 'zod';
import { CURRENT_SCHEMA_VERSION, type GraphDocument } from './graph.schema';
import type { GraphEdge } from './edge.schema';
import type { GraphNode, NodeType, Position } from './node.schema';
import { validateGraph, type Result } from './validateGraph';

/**
 * Reads a graph file for "Import document". Accepts:
 * - the current format (a GraphDocument, see graph.schema.ts), and
 * - the old format exported by earlier versions of the app:
 *   { nodes: [{ id, label, kind: start|end|decision, category?, position? }], edges: [...] }
 *   which is converted: start → input, end → output, decision → decision,
 *   category → description ("Category: …"), missing positions laid out in rows.
 *
 * Pure: no I/O. The result is always fully validated.
 */
export function importGraphFile(
  data: unknown,
  options: { id?: string } = {},
): Result<{ document: GraphDocument; convertedFromOldFormat: boolean }> {
  const legacy = legacyFileSchema.safeParse(data);
  if (legacy.success) {
    const result = validateGraph(convertLegacy(legacy.data, options.id ?? 'imported'));
    return result.ok ? { ok: true, value: { document: result.value, convertedFromOldFormat: true } } : result;
  }

  const result = validateGraph(data);
  return result.ok ? { ok: true, value: { document: result.value, convertedFromOldFormat: false } } : result;
}

// ---------------------------------------------------------------------------
// Old format (before the graph document model)
// ---------------------------------------------------------------------------

const legacyFileSchema = z.strictObject({
  nodes: z.array(
    z.strictObject({
      id: z.string().min(1),
      label: z.string(),
      kind: z.enum(['start', 'end', 'decision']),
      category: z.enum(['component', 'storage', 'external', 'user']).optional(),
      position: z.strictObject({ x: z.number(), y: z.number() }).optional(),
    }),
  ),
  edges: z
    .array(
      z.strictObject({
        id: z.string().min(1).optional(),
        source: z.string().min(1),
        target: z.string().min(1),
        sourceHandle: z.string().optional(),
        targetHandle: z.string().optional(),
      }),
    )
    .default([]),
});

type LegacyFile = z.infer<typeof legacyFileSchema>;

const KIND_TO_TYPE: Record<LegacyFile['nodes'][number]['kind'], NodeType> = {
  start: 'input',
  end: 'output',
  decision: 'decision',
};

const CATEGORY_NAMES = { component: 'Component', storage: 'Storage', external: 'External tool', user: 'User' };

const ROW_GAP = 150;
const COLUMN_GAP = 220;

function convertLegacy(file: LegacyFile, id: string): GraphDocument {
  const layout = rowLayout(file);
  const meta = () => ({ origin: 'user' as const, locked: false, sourceMessageIds: [] as string[] });

  const nodes: GraphNode[] = file.nodes.map((node) => ({
    id: node.id,
    type: KIND_TO_TYPE[node.kind],
    label: node.label.trim() ? node.label : '(unnamed)',
    ...(node.category ? { description: `Category: ${CATEGORY_NAMES[node.category]}` } : {}),
    position: node.position ?? layout.get(node.id)!,
    ...meta(),
  }));

  const edges: GraphEdge[] = file.edges.map((edge, i) => ({
    id: edge.id ?? `e${i}-${edge.source}-${edge.target}`,
    source: edge.source,
    target: edge.target,
    ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
    ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
    ...meta(),
  }));

  return { schemaVersion: CURRENT_SCHEMA_VERSION, id, revision: 0, nodes, edges };
}

/** Positions for old files that left them out: one row per step from the start, centred. */
function rowLayout(file: LegacyFile): Map<string, Position> {
  const parents = new Map<string, string[]>(file.nodes.map((n) => [n.id, []]));
  for (const edge of file.edges) parents.get(edge.target)?.push(edge.source);

  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // a loop: stop here
    visiting.add(id);
    const ps = parents.get(id) ?? [];
    const d = ps.length ? Math.max(...ps.map(depthOf)) + 1 : 0;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };

  const rows = new Map<number, string[]>();
  for (const node of file.nodes) {
    const d = depthOf(node.id);
    rows.set(d, [...(rows.get(d) ?? []), node.id]);
  }

  const positions = new Map<string, Position>();
  for (const [d, ids] of rows) {
    ids.forEach((nodeId, i) => positions.set(nodeId, { x: (i - (ids.length - 1) / 2) * COLUMN_GAP, y: d * ROW_GAP }));
  }
  return positions;
}
