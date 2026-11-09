import type { z } from 'zod';
import { graphDocumentSchema, type GraphDocument } from './graph.schema';

/** One problem found while validating. `path` points at the offending field. */
export interface ValidationIssue {
  path: (string | number)[];
  message: string;
}

/** Either the value, or the problems found. `I` lets callers carry richer issue types. */
export type Result<T, I extends ValidationIssue = ValidationIssue> = { ok: true; value: T } | { ok: false; issues: I[] };

/**
 * Graph-level checks on a document whose fields are already well-formed:
 * - node ids are unique
 * - edge ids are unique
 * - every edge's source and target is an existing node
 *
 * Cycles are allowed on purpose: diagrams may contain feedback loops.
 */
export function findGraphIssues(graph: Pick<GraphDocument, 'nodes' | 'edges'>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  const nodeIds = new Set<string>();
  graph.nodes.forEach((node, i) => {
    if (nodeIds.has(node.id)) issues.push({ path: ['nodes', i, 'id'], message: `Duplicate node ID "${node.id}"` });
    nodeIds.add(node.id);
  });

  const edgeIds = new Set<string>();
  graph.edges.forEach((edge, i) => {
    if (edgeIds.has(edge.id)) issues.push({ path: ['edges', i, 'id'], message: `Duplicate edge ID "${edge.id}"` });
    edgeIds.add(edge.id);

    for (const end of ['source', 'target'] as const) {
      if (!nodeIds.has(edge[end])) {
        issues.push({ path: ['edges', i, end], message: `Edge "${edge.id}" points to missing node "${edge[end]}"` });
      }
    }
  });

  return issues;
}

/** Full validation of untrusted input: field shapes first, then graph-level checks. */
export function validateGraph(input: unknown): Result<GraphDocument> {
  const parsed = graphDocumentSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: fromZod(parsed.error) };

  const issues = findGraphIssues(parsed.data);
  return issues.length ? { ok: false, issues } : { ok: true, value: parsed.data };
}

/** Converts Zod issues to ours. */
export function fromZod(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map((part) => (typeof part === 'symbol' ? String(part) : part)),
    message: issue.message,
  }));
}

/** One readable line per issue, e.g. `edges.0.target: Edge "e1" points to missing node "x"`. */
export function formatIssues(issues: ValidationIssue[]): string[] {
  return issues.map((issue) => `${issue.path.join('.') || '(document)'}: ${issue.message}`);
}
