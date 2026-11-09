import { z } from 'zod';
import { graphEdgeSchema, type GraphEdge } from './edge.schema';
import { graphNodeSchema, idSchema, type GraphNode } from './node.schema';

/**
 * Version of the saved file format. Bump it when the shape of a saved
 * document changes (and add a migration). Unrelated to `revision`.
 */
export const CURRENT_SCHEMA_VERSION = 1;

export interface GraphDocument {
  /** Saved-format version. See CURRENT_SCHEMA_VERSION. */
  schemaVersion: typeof CURRENT_SCHEMA_VERSION;
  id: string;
  /** Edit counter for this graph. Goes up by one per committed batch. */
  revision: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * Checks the shape of every field. Cross-references (duplicate ids, edges to
 * missing nodes) are checked by validateGraph.ts.
 */
export const graphDocumentSchema = z.strictObject({
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  id: idSchema,
  revision: z.number().int().nonnegative(),
  nodes: z.array(graphNodeSchema),
  edges: z.array(graphEdgeSchema),
});

/** What a document may look like before defaults are filled in. */
export type GraphDocumentInput = z.input<typeof graphDocumentSchema>;
