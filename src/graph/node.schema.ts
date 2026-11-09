import { z } from 'zod';

/** Node types the graph document supports. */
export const NODE_TYPES = ['process', 'decision', 'input', 'output', 'note'] as const;
export type NodeType = (typeof NODE_TYPES)[number];

/** Who created an element. */
export const ORIGINS = ['user', 'ai'] as const;
export type Origin = (typeof ORIGINS)[number];

export interface Position {
  x: number;
  y: number;
}

export interface GraphNode {
  /** Persistent, unique id. Never changes once created. */
  id: string;
  type: NodeType;
  /** Text shown inside the block. */
  label: string;
  /** Longer explanation, shown when inspecting the node. */
  description?: string;
  position: Position;
  origin: Origin;
  /** When true, AI-generated operations may not modify this node. */
  locked: boolean;
  /** Chat messages that support this node. */
  sourceMessageIds: string[];
}

// ---------------------------------------------------------------------------
// Shared field schemas (also used by edges and operations)
// ---------------------------------------------------------------------------

/** A string with at least one non-space character. */
export const nonEmptyString = (what: string) =>
  z.string().refine((value) => value.trim().length > 0, `${what} must not be empty`);

export const idSchema = nonEmptyString('ID');

/** Finite numbers only: NaN and ±Infinity are rejected. */
export const positionSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
});

export const originSchema = z.enum(ORIGINS);

/** Metadata every element carries. Missing values get these defaults. */
export const metadataShape = {
  origin: originSchema.default('user'),
  locked: z.boolean().default(false),
  sourceMessageIds: z.array(idSchema).default([]),
};

// ---------------------------------------------------------------------------
// Node schema
// ---------------------------------------------------------------------------

export const nodeTypeSchema = z.enum(NODE_TYPES);

export const graphNodeSchema = z.strictObject({
  id: idSchema,
  type: nodeTypeSchema,
  label: nonEmptyString('Label'),
  description: z.string().exactOptional(),
  position: positionSchema,
  ...metadataShape,
});

/** What a node may look like before defaults are filled in (e.g. in a JSON file). */
export type GraphNodeInput = z.input<typeof graphNodeSchema>;
