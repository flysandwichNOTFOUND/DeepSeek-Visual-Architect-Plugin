import { z } from 'zod';
import { graphEdgeSchema, type GraphEdge } from './edge.schema';
import {
  graphNodeSchema,
  idSchema,
  nodeTypeSchema,
  nonEmptyString,
  positionSchema,
  type GraphNode,
  type NodeType,
  type Position,
} from './node.schema';

// ---------------------------------------------------------------------------
// Patches: the fields an update may change. `id` and `origin` are never
// patchable. `null` removes an optional field.
// ---------------------------------------------------------------------------

export interface NodePatch {
  type?: NodeType;
  label?: string;
  description?: string | null;
  position?: Position;
  locked?: boolean;
  sourceMessageIds?: string[];
}

export interface EdgePatch {
  source?: string;
  target?: string;
  label?: string | null;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  locked?: boolean;
  sourceMessageIds?: string[];
}

const notEmpty = (patch: object) => Object.keys(patch).length > 0;
const EMPTY_PATCH = 'Patch must change at least one field';

/** Strict: unknown fields (including `id` and `origin`) are rejected. */
export const nodePatchSchema = z
  .strictObject({
    type: nodeTypeSchema.exactOptional(),
    label: nonEmptyString('Label').exactOptional(),
    description: z.string().nullable().exactOptional(),
    position: positionSchema.exactOptional(),
    locked: z.boolean().exactOptional(),
    sourceMessageIds: z.array(idSchema).exactOptional(),
  })
  .refine(notEmpty, EMPTY_PATCH);

export const edgePatchSchema = z
  .strictObject({
    source: nonEmptyString('Source node ID').exactOptional(),
    target: nonEmptyString('Target node ID').exactOptional(),
    label: z.string().nullable().exactOptional(),
    sourceHandle: idSchema.nullable().exactOptional(),
    targetHandle: idSchema.nullable().exactOptional(),
    locked: z.boolean().exactOptional(),
    sourceMessageIds: z.array(idSchema).exactOptional(),
  })
  .refine(notEmpty, EMPTY_PATCH);

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export interface AddNodeOperation {
  type: 'add_node';
  node: GraphNode;
}

export interface UpdateNodeOperation {
  type: 'update_node';
  id: string;
  patch: NodePatch;
}

export interface DeleteNodeOperation {
  type: 'delete_node';
  id: string;
}

export interface AddEdgeOperation {
  type: 'add_edge';
  edge: GraphEdge;
}

export interface UpdateEdgeOperation {
  type: 'update_edge';
  id: string;
  patch: EdgePatch;
}

export interface DeleteEdgeOperation {
  type: 'delete_edge';
  id: string;
}

export type GraphOperation =
  | AddNodeOperation
  | UpdateNodeOperation
  | DeleteNodeOperation
  | AddEdgeOperation
  | UpdateEdgeOperation
  | DeleteEdgeOperation;

export type OperationType = GraphOperation['type'];

/** Keyed by `type`; each variant is strict, so unknown fields are rejected. */
export const graphOperationSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('add_node'), node: graphNodeSchema }),
  z.strictObject({ type: z.literal('update_node'), id: idSchema, patch: nodePatchSchema }),
  z.strictObject({ type: z.literal('delete_node'), id: idSchema }),
  z.strictObject({ type: z.literal('add_edge'), edge: graphEdgeSchema }),
  z.strictObject({ type: z.literal('update_edge'), id: idSchema, patch: edgePatchSchema }),
  z.strictObject({ type: z.literal('delete_edge'), id: idSchema }),
]);

// ---------------------------------------------------------------------------
// Batch: one proposed (AI) update
// ---------------------------------------------------------------------------

export interface OperationBatch {
  id: string;
  /**
   * The graph revision the proposer worked from. If the graph has moved on
   * since, the batch was based on outdated chat or graph state and is refused.
   */
  baseRevision: number;
  operations: GraphOperation[];
}

export const operationBatchSchema = z.strictObject({
  id: idSchema,
  baseRevision: z.number().int().nonnegative(),
  /** May be empty: an empty batch is a no-op (it does not change the revision). */
  operations: z.array(graphOperationSchema),
});

/** What a batch may look like before defaults are filled in (e.g. raw AI output). */
export type OperationBatchInput = z.input<typeof operationBatchSchema>;
