import { z } from 'zod';
import { idSchema, metadataShape, nonEmptyString, type Origin } from './node.schema';

export interface GraphEdge {
  /** Persistent, unique id. Never changes once created. */
  id: string;
  /** Id of the node the edge starts at. */
  source: string;
  /** Id of the node the edge ends at. */
  target: string;
  /** Relationship text, e.g. "Yes" or "Failure". */
  label?: string;
  /** Connection-port ids on the source and target nodes. */
  sourceHandle?: string;
  targetHandle?: string;
  origin: Origin;
  /** When true, AI-generated operations may not modify this edge. */
  locked: boolean;
  /** Chat messages that support this edge. */
  sourceMessageIds: string[];
}

/**
 * Checks field types and rejects empty endpoint ids. Whether `source` and
 * `target` point at real nodes is checked later, on the complete graph
 * (see validateGraph.ts).
 */
export const graphEdgeSchema = z.strictObject({
  id: idSchema,
  source: nonEmptyString('Source node ID'),
  target: nonEmptyString('Target node ID'),
  label: z.string().exactOptional(),
  sourceHandle: idSchema.exactOptional(),
  targetHandle: idSchema.exactOptional(),
  ...metadataShape,
});

/** What an edge may look like before defaults are filled in. */
export type GraphEdgeInput = z.input<typeof graphEdgeSchema>;
