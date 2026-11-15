import { describe, expect, it } from 'vitest';
import checkoutBatchLocked from '../../examples/checkout-ai-batch-locked.json';
import checkoutBatch from '../../examples/checkout-ai-batch.json';
import checkoutFlow from '../../examples/checkout-flow.json';
import invalidFlow from '../../examples/invalid-flow.json';
import loginFlow from '../../examples/login-flow.json';
import roundTrip from '../../examples/round-trip.json';
import wildfirePlan from '../../examples/wildfire-plan.json';
import { applyBatch, formatIssues, validateGraph, type GraphDocument } from './index';

/** Keeps the files in examples/ in step with the schemas. */
function load(file: unknown): GraphDocument {
  const result = validateGraph(file);
  if (!result.ok) throw new Error(formatIssues(result.issues).join('\n'));
  return result.value;
}

describe('example files', () => {
  it.each([
    ['checkout-flow.json', checkoutFlow],
    ['login-flow.json', loginFlow],
    ['round-trip.json', roundTrip],
    ['wildfire-plan.json', wildfirePlan],
  ])('%s is a valid document', (_name, file) => {
    expect(() => load(file)).not.toThrow();
  });

  it('invalid-flow.json is rejected', () => {
    expect(validateGraph(invalidFlow).ok).toBe(false);
  });

  it('checkout-ai-batch.json applies to checkout-flow.json as an AI batch', () => {
    const result = applyBatch(load(checkoutFlow), checkoutBatch, { actor: 'ai' });
    expect(result.ok && result.value.revision).toBe(1);
  });

  it('checkout-ai-batch-locked.json is refused because it targets a locked node', () => {
    const result = applyBatch(load(checkoutFlow), checkoutBatchLocked, { actor: 'ai' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]!.message).toContain('locked');
  });
});
