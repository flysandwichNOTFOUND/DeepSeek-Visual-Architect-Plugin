import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import batchOutput from '../../examples/ai-output-batch.json';
import documentOutput from '../../examples/ai-output-document.json';
import { aiOutputSchema, applyBatch, parseAiOutput, type AiOutput } from '../graph/index';
import { sampleGraph } from '../graph/sampleGraph';
import { describeOperations } from './describeOperations';

describe('AI output contract', () => {
  it('accepts the batch file written by tools/mock_ai.py, and it applies to the starter graph', () => {
    const parsed = parseAiOutput(batchOutput);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.value.kind !== 'batch') return;

    const applied = applyBatch(sampleGraph, parsed.value.batch, { actor: 'ai' });
    expect(applied.ok && applied.value.revision).toBe(1);
  });

  it('accepts the document file written by tools/mock_ai.py', () => {
    const parsed = parseAiOutput(documentOutput);
    expect(parsed.ok && parsed.value.kind).toBe('document');
  });

  it('rejects unknown kinds, unknown fields, and a missing id', () => {
    expect(parseAiOutput({ ...batchOutput, kind: 'chat' }).ok).toBe(false);
    expect(parseAiOutput({ ...batchOutput, actor: 'user' }).ok).toBe(false);
    const { id: _id, ...noId } = batchOutput;
    expect(parseAiOutput(noId).ok).toBe(false);
  });

  it('rejects a document proposal that is not a valid graph', () => {
    const broken = {
      ...documentOutput,
      document: { ...documentOutput.document, edges: [{ id: 'x', source: 'cart', target: 'nowhere' }] },
    };
    const parsed = parseAiOutput(broken);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.issues[0]!.path).toEqual(['document', 'edges', 0, 'target']);
  });

  it('has matching TypeScript and Zod types', () => {
    expectTypeOf<z.output<typeof aiOutputSchema>>().toEqualTypeOf<AiOutput>();
  });
});

describe('describeOperations', () => {
  it('describes each change in plain words, naming nodes added in the same batch', () => {
    const parsed = parseAiOutput(batchOutput);
    if (!parsed.ok || parsed.value.kind !== 'batch') throw new Error('bad fixture');
    expect(describeOperations(parsed.value.batch.operations, sampleGraph)).toEqual([
      'Add output "Return error"',
      'Connect "Valid input?" → "Return error" (No)',
      'Change "Handle request": description, sourceMessageIds',
    ]);
  });

  it('names the endpoints of removed connections', () => {
    expect(describeOperations([{ type: 'delete_edge', id: 'e-valid-handle' }], sampleGraph)).toEqual([
      'Remove connection "Valid input?" → "Handle request"',
    ]);
  });
});
