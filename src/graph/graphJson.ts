import { z } from 'zod';
import {
  NODE_CATEGORIES,
  NODE_KINDS,
  NODE_PINS,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
} from './types';

/**
 * The JSON file format for a flowchart, checked with Zod.
 *
 * {
 *   "nodes": [{ "id": "a", "label": "Start", "kind": "start", "category": "user",
 *               "position": { "x": 0, "y": 0 } }],            // position optional
 *   "edges": [{ "source": "a", "target": "b", "sourceHandle": "bottom" }]  // id, handles optional
 * }
 */
const positionSchema = z.object({ x: z.number().finite(), y: z.number().finite() });

const nodeSchema = z.object({
  id: z.string().min(1, 'Node id cannot be empty'),
  label: z.string(),
  kind: z.enum(NODE_KINDS),
  category: z.enum(NODE_CATEGORIES).optional(),
  position: positionSchema.optional(),
});

const edgeSchema = z.object({
  id: z.string().min(1).optional(),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().optional(),
  targetHandle: z.string().optional(),
});

export const graphFileSchema = z
  .object({
    nodes: z.array(nodeSchema),
    edges: z.array(edgeSchema).default([]),
  })
  .superRefine((graph, ctx) => {
    const kinds = new Map<string, (typeof graph.nodes)[number]['kind']>();
    graph.nodes.forEach((node, i) => {
      if (kinds.has(node.id)) {
        ctx.addIssue({ code: 'custom', path: ['nodes', i, 'id'], message: `Duplicate node id "${node.id}"` });
      }
      kinds.set(node.id, node.kind);
    });

    const edgeIds = new Set<string>();
    graph.edges.forEach((edge, i) => {
      if (edge.id) {
        if (edgeIds.has(edge.id)) {
          ctx.addIssue({ code: 'custom', path: ['edges', i, 'id'], message: `Duplicate edge id "${edge.id}"` });
        }
        edgeIds.add(edge.id);
      }
      if (edge.source === edge.target) {
        ctx.addIssue({ code: 'custom', path: ['edges', i], message: 'An edge cannot connect a node to itself' });
      }
      for (const end of ['source', 'target'] as const) {
        const kind = kinds.get(edge[end]);
        if (!kind) {
          ctx.addIssue({ code: 'custom', path: ['edges', i, end], message: `No node with id "${edge[end]}"` });
          continue;
        }
        const handle = edge[`${end}Handle`];
        if (handle !== undefined && !NODE_PINS[kind].includes(handle)) {
          ctx.addIssue({
            code: 'custom',
            path: ['edges', i, `${end}Handle`],
            message: `A ${kind} node has no "${handle}" pin (it has: ${NODE_PINS[kind].join(', ')})`,
          });
        }
      }
    });
  });

export type GraphFile = z.infer<typeof graphFileSchema>;

export type ParseResult = { ok: true; graph: FlowGraph } | { ok: false; errors: string[] };

/** Parses and validates JSON text. Returns a graph ready for the canvas, or readable errors. */
export function parseGraphJson(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, errors: [`Not valid JSON: ${(error as Error).message}`] };
  }

  const result = graphFileSchema.safeParse(raw);
  if (!result.success) {
    return {
      ok: false,
      errors: result.error.issues.map((issue) => `${issue.path.join('.') || '(file)'}: ${issue.message}`),
    };
  }
  return { ok: true, graph: toFlowGraph(result.data) };
}

/** Turns the current canvas back into the JSON file format. */
export function toGraphJson(graph: FlowGraph): string {
  const file: GraphFile = {
    nodes: graph.nodes.map((node) => ({
      id: node.id,
      label: node.data.label,
      kind: node.data.kind,
      ...(node.data.category ? { category: node.data.category } : {}),
      position: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
    })),
    edges: graph.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
      ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
    })),
  };
  return JSON.stringify(file, null, 2);
}

// ---------------------------------------------------------------------------
// Conversion and automatic layout
// ---------------------------------------------------------------------------

const LAYER_GAP = 150;
const COLUMN_GAP = 220;

function toFlowGraph(file: GraphFile): FlowGraph {
  const auto = autoLayout(file);

  const nodes: FlowNode[] = file.nodes.map((node) => ({
    id: node.id,
    position: node.position ?? auto.get(node.id)!,
    data: { label: node.label, kind: node.kind, ...(node.category ? { category: node.category } : {}) },
  }));

  const edges: FlowEdge[] = file.edges.map((edge, i) => ({
    id: edge.id ?? `e${i}-${edge.source}-${edge.target}`,
    source: edge.source,
    target: edge.target,
    ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
    ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
  }));

  return { nodes, edges };
}

/**
 * Positions for nodes without one: each node goes one row below the deepest
 * node pointing at it (start nodes and unconnected nodes on top), and nodes in
 * the same row are spread out side by side, centred.
 */
function autoLayout(file: GraphFile): Map<string, { x: number; y: number }> {
  const incoming = new Map<string, string[]>(file.nodes.map((n) => [n.id, []]));
  for (const edge of file.edges) incoming.get(edge.target)?.push(edge.source);

  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // a loop: stop here
    visiting.add(id);
    const parents = incoming.get(id) ?? [];
    const d = parents.length ? Math.max(...parents.map(depthOf)) + 1 : 0;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };

  const rows = new Map<number, string[]>();
  for (const node of file.nodes) {
    const d = depthOf(node.id);
    rows.set(d, [...(rows.get(d) ?? []), node.id]);
  }

  const positions = new Map<string, { x: number; y: number }>();
  for (const [d, ids] of rows) {
    ids.forEach((id, i) => {
      positions.set(id, { x: (i - (ids.length - 1) / 2) * COLUMN_GAP, y: d * LAYER_GAP });
    });
  }
  return positions;
}
