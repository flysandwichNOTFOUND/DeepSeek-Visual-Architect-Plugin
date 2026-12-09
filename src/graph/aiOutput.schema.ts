import { z } from 'zod';
import { graphDocumentSchema, type GraphDocument } from './graph.schema';
import { idSchema } from './node.schema';
import { operationBatchSchema, type OperationBatch } from './operation.schema';
import { findGraphIssues, fromZod, type Result } from './validateGraph';

/**
 * The file an AI backend (e.g. a Python scraper) writes for the app to pick up.
 * One file holds one proposal:
 *
 * - kind "batch":    operations to apply to the current graph (the normal case)
 * - kind "document": a whole new graph, e.g. the first one generated from scratch
 *
 * `id` must be unique per proposal: the app uses it to show each proposal once.
 * Proposals are never applied automatically; the user applies or dismisses them,
 * and applying always runs as the "ai" actor (locks respected).
 */
export const AI_OUTPUT_SCHEMA_VERSION = 1;

interface AiOutputBase {
  schemaVersion: typeof AI_OUTPUT_SCHEMA_VERSION;
  /** Unique per proposal. */
  id: string;
  /** When it was generated (ISO 8601), shown to the user. */
  createdAt?: string;
  /** One-line explanation shown to the user, e.g. "Added the restock loop". */
  summary?: string;
  /** The DSH session it came from (set by the DSH plugin). */
  sessionId?: string;
  /** That session's title, for display. */
  sessionTitle?: string;
}

export interface AiBatchOutput extends AiOutputBase {
  kind: 'batch';
  batch: OperationBatch;
}

export interface AiDocumentOutput extends AiOutputBase {
  kind: 'document';
  document: GraphDocument;
}

export type AiOutput = AiBatchOutput | AiDocumentOutput;

const baseShape = {
  schemaVersion: z.literal(AI_OUTPUT_SCHEMA_VERSION),
  id: idSchema,
  createdAt: z.string().exactOptional(),
  summary: z.string().exactOptional(),
  sessionId: z.string().min(1).exactOptional(),
  sessionTitle: z.string().exactOptional(),
};

export const aiOutputSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...baseShape, kind: z.literal('batch'), batch: operationBatchSchema }),
  z.strictObject({ ...baseShape, kind: z.literal('document'), document: graphDocumentSchema }),
]);

/** Validates untrusted AI output. A document proposal must also be a valid graph. */
export function parseAiOutput(input: unknown): Result<AiOutput> {
  const parsed = aiOutputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: fromZod(parsed.error) };

  const output = parsed.data;
  if (output.kind === 'document') {
    const issues = findGraphIssues(output.document).map((issue) => ({ ...issue, path: ['document', ...issue.path] }));
    if (issues.length) return { ok: false, issues };
  }
  return { ok: true, value: output };
}
