import type { GraphEdge } from './edge.schema';
import type { GraphDocument } from './graph.schema';
import type { GraphNode, Origin } from './node.schema';
import { graphOperationSchema, operationBatchSchema, type GraphOperation } from './operation.schema';
import { validateGraph, type Result, type ValidationIssue } from './validateGraph';

/**
 * Graph patch engine: applies operations to a graph document.
 *
 * Pure and deterministic. No React, no I/O, no generated ids or timestamps,
 * and inputs (graph, operations, nested objects) are never mutated.
 *
 * Operations (see operation.schema.ts): add_node, update_node, delete_node,
 * add_edge, update_edge, delete_edge.
 *
 * Rules:
 * - Operation data is validated with the Zod schemas before it is applied.
 * - add_*: the element is validated and its id kept as supplied; ids must be new.
 * - update_*: the element must exist; only the patch schema's fields may change
 *   (never `id` or `origin`; empty patches and unknown fields are rejected);
 *   fields not in the patch are kept; `null` removes an optional field;
 *   `position` is replaced as a whole (both x and y are required).
 * - delete_node removes the node and every edge connected to it.
 * - add_edge / update_edge: both endpoints must exist at that point.
 * - Cycles are allowed.
 * - AI actor: may not modify or delete locked elements (also not indirectly, by
 *   deleting a node with a locked edge), may not set or change `locked`, and
 *   anything it adds is recorded with origin "ai". The actor is a trusted
 *   argument; nothing in the operation JSON can claim to be the user.
 * - Batches run in order and are atomic: any error and nothing is committed.
 * - A batch must be based on the graph's current revision. A successful
 *   non-empty batch increments the revision exactly once; an empty batch is a
 *   no-op. The final graph is fully validated before it is returned.
 */

export type PatchErrorCode =
  | 'invalid_batch' // batch envelope (id, baseRevision, operations list) is malformed
  | 'invalid_operation' // an operation fails its schema (unknown type, bad field, empty patch…)
  | 'revision_conflict' // batch was made for another revision of the graph
  | 'duplicate_id' // add_* with an id that is already used
  | 'node_not_found' // update/delete of a missing node
  | 'edge_not_found' // update/delete of a missing edge
  | 'missing_endpoint' // edge source/target is not an existing node
  | 'locked' // AI tried to modify or delete a locked element
  | 'lock_change_forbidden' // AI tried to set or change a `locked` flag
  | 'invalid_graph'; // the resulting graph fails validation

export interface PatchError extends ValidationIssue {
  code: PatchErrorCode;
  /** Index of the failing operation within the batch, when there is one. */
  operationIndex?: number;
  /** Id of the node or edge the error is about, when there is one. */
  elementId?: string;
}

export type PatchResult = Result<GraphDocument, PatchError>;

export interface ApplyOptions {
  /** Who is applying the change. Trusted: comes from the app, never from operation JSON. */
  actor: Origin;
}

/**
 * Applies one operation and validates the result. Does not change the
 * revision: committed edits should go through `applyBatch`.
 */
export function applyOperation(graph: GraphDocument, operation: unknown, options: ApplyOptions): PatchResult {
  const parsed = graphOperationSchema.safeParse(operation);
  if (!parsed.success) {
    return failure(
      parsed.error.issues.map((issue) => ({
        code: 'invalid_operation',
        path: issue.path.map((part) => (typeof part === 'number' ? part : String(part))),
        message: issue.message,
      })),
    );
  }

  const draft = toDraft(graph);
  const error = applyToDraft(draft, parsed.data, options.actor);
  if (error) return failure([error]);
  return finish(graph, draft, graph.revision);
}

/**
 * Applies an ordered batch `{ id, baseRevision, operations }`, all or nothing.
 * On success the revision goes up by one (unless the batch is empty).
 */
export function applyBatch(graph: GraphDocument, batch: unknown, options: ApplyOptions): PatchResult {
  const parsed = operationBatchSchema.safeParse(batch);
  if (!parsed.success) {
    return failure(
      parsed.error.issues.map((issue) => {
        const [first, index] = issue.path;
        const inOperation = first === 'operations' && typeof index === 'number';
        return {
          code: inOperation ? 'invalid_operation' : 'invalid_batch',
          path: issue.path.map((part) => (typeof part === 'number' ? part : String(part))),
          message: issue.message,
          ...(inOperation ? { operationIndex: index } : {}),
        };
      }),
    );
  }

  const { baseRevision, operations } = parsed.data;
  if (baseRevision !== graph.revision) {
    return failure([
      {
        code: 'revision_conflict',
        path: ['baseRevision'],
        message:
          `Batch was made from revision ${baseRevision}, but the graph is at revision ${graph.revision}. ` +
          'It is based on outdated chat or graph state; regenerate it from the current graph.',
      },
    ]);
  }
  if (operations.length === 0) return { ok: true, value: graph };

  const draft = toDraft(graph);
  const errors: PatchError[] = [];
  operations.forEach((operation, operationIndex) => {
    const error = applyToDraft(draft, operation, options.actor);
    if (error) errors.push({ ...error, operationIndex, path: ['operations', operationIndex, ...error.path] });
  });
  if (errors.length) return failure(errors);

  return finish(graph, draft, graph.revision + 1);
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/** Working copy: new arrays; elements are replaced, never edited in place. */
type Draft = { nodes: GraphNode[]; edges: GraphEdge[] };

const toDraft = (graph: GraphDocument): Draft => ({ nodes: [...graph.nodes], edges: [...graph.edges] });

/** Final safety net: the result must be a valid graph document. */
function finish(graph: GraphDocument, draft: Draft, revision: number): PatchResult {
  const result = validateGraph({ ...graph, revision, nodes: draft.nodes, edges: draft.edges });
  if (result.ok) return { ok: true, value: result.value };
  return failure(result.issues.map((issue) => ({ ...issue, code: 'invalid_graph' })));
}

/** Applies one (already validated) operation to the draft. Returns an error, or nothing on success. */
function applyToDraft(draft: Draft, operation: GraphOperation, actor: Origin): PatchError | undefined {
  const ai = actor === 'ai';

  switch (operation.type) {
    case 'add_node': {
      const { node } = operation;
      if (draft.nodes.some((n) => n.id === node.id)) {
        return error('duplicate_id', node.id, `Node "${node.id}" already exists`, ['node', 'id']);
      }
      if (ai && node.locked) return error('lock_change_forbidden', node.id, 'AI operations cannot add locked elements', ['node', 'locked']);
      draft.nodes.push(ai ? { ...node, origin: 'ai' } : node);
      return;
    }

    case 'update_node': {
      const { id, patch } = operation;
      const index = draft.nodes.findIndex((n) => n.id === id);
      const node = draft.nodes[index];
      if (!node) return error('node_not_found', id, `Cannot update node "${id}": it does not exist`, ['id']);
      if (ai && node.locked) return error('locked', id, `Node "${id}" is locked; AI operations cannot modify it`, ['id']);
      if (ai && 'locked' in patch) return error('lock_change_forbidden', id, 'AI operations cannot lock or unlock elements', ['patch', 'locked']);
      draft.nodes[index] = applyPatch(node, patch);
      return;
    }

    case 'delete_node': {
      const { id } = operation;
      const node = draft.nodes.find((n) => n.id === id);
      if (!node) return error('node_not_found', id, `Cannot delete node "${id}": it does not exist`, ['id']);
      if (ai && node.locked) return error('locked', id, `Node "${id}" is locked; AI operations cannot delete it`, ['id']);
      const connected = draft.edges.filter((e) => e.source === id || e.target === id);
      const lockedEdge = ai ? connected.find((e) => e.locked) : undefined;
      if (lockedEdge) {
        return error('locked', lockedEdge.id, `Deleting node "${id}" would also delete locked edge "${lockedEdge.id}"`, ['id']);
      }
      draft.nodes = draft.nodes.filter((n) => n.id !== id);
      draft.edges = draft.edges.filter((e) => !connected.includes(e));
      return;
    }

    case 'add_edge': {
      const { edge } = operation;
      if (draft.edges.some((e) => e.id === edge.id)) {
        return error('duplicate_id', edge.id, `Edge "${edge.id}" already exists`, ['edge', 'id']);
      }
      if (ai && edge.locked) return error('lock_change_forbidden', edge.id, 'AI operations cannot add locked elements', ['edge', 'locked']);
      const missing = missingEndpoint(draft, edge);
      if (missing) {
        return error('missing_endpoint', edge.id, `Edge "${edge.id}" points to missing node "${missing.id}"`, ['edge', missing.end]);
      }
      draft.edges.push(ai ? { ...edge, origin: 'ai' } : edge);
      return;
    }

    case 'update_edge': {
      const { id, patch } = operation;
      const index = draft.edges.findIndex((e) => e.id === id);
      const edge = draft.edges[index];
      if (!edge) return error('edge_not_found', id, `Cannot update edge "${id}": it does not exist`, ['id']);
      if (ai && edge.locked) return error('locked', id, `Edge "${id}" is locked; AI operations cannot modify it`, ['id']);
      if (ai && 'locked' in patch) return error('lock_change_forbidden', id, 'AI operations cannot lock or unlock elements', ['patch', 'locked']);
      const updated = applyPatch(edge, patch);
      const missing = missingEndpoint(draft, updated);
      if (missing) {
        return error('missing_endpoint', id, `Edge "${id}" would point to missing node "${missing.id}"`, ['patch', missing.end]);
      }
      draft.edges[index] = updated;
      return;
    }

    case 'delete_edge': {
      const { id } = operation;
      const edge = draft.edges.find((e) => e.id === id);
      if (!edge) return error('edge_not_found', id, `Cannot delete edge "${id}": it does not exist`, ['id']);
      if (ai && edge.locked) return error('locked', id, `Edge "${id}" is locked; AI operations cannot delete it`, ['id']);
      draft.edges = draft.edges.filter((e) => e.id !== id);
      return;
    }
  }
}

function missingEndpoint(draft: Draft, edge: Pick<GraphEdge, 'source' | 'target'>) {
  for (const end of ['source', 'target'] as const) {
    if (!draft.nodes.some((n) => n.id === edge[end])) return { end, id: edge[end] };
  }
  return undefined;
}

/**
 * Returns a copy of `item` with the patch applied. Fields not in the patch are
 * kept; a `null` value removes that (optional) field. Values come from the
 * parsed patch, which Zod has already copied, so nothing is shared with the
 * caller's operation objects.
 */
function applyPatch<T extends object>(item: T, patch: object): T {
  const next = { ...item } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next as T;
}

function error(code: PatchErrorCode, elementId: string, message: string, path: ValidationIssue['path']): PatchError {
  return { code, elementId, message, path };
}

function failure(errors: PatchError[]): PatchResult {
  return { ok: false, issues: errors };
}
