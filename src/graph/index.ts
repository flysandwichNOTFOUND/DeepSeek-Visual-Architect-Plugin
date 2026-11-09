/**
 * Graph document contracts: the data model shared by manual editing, saved
 * files and AI-generated updates.
 *
 * - node.schema.ts       GraphNode + schema
 * - edge.schema.ts       GraphEdge + schema
 * - operation.schema.ts  add/update/delete operations, patches, batches
 * - graph.schema.ts      GraphDocument + schema
 * - validateGraph.ts     graph-level checks (unique ids, edge endpoints exist)
 * - graphPatch.ts        patch engine: applyOperation, applyBatch (atomic), PatchError codes
 *
 * Generation on/off is an application setting, not part of the graph.
 */
export * from './node.schema';
export * from './edge.schema';
export * from './operation.schema';
export * from './graph.schema';
export * from './validateGraph';
export * from './graphPatch';
