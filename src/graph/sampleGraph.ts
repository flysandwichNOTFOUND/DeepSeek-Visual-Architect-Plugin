import type { GraphDocument } from './index';

/** Default metadata: made by the user, unlocked, no supporting messages. */
const meta = () => ({ origin: 'user' as const, locked: false, sourceMessageIds: [] as string[] });

/** Starter document shown on the canvas. */
export const sampleGraph: GraphDocument = {
  schemaVersion: 1,
  id: 'sample',
  revision: 0,
  nodes: [
    { id: 'request', type: 'input', label: 'Request received', position: { x: 0, y: 0 }, ...meta() },
    { id: 'valid', type: 'decision', label: 'Valid input?', position: { x: 0, y: 150 }, ...meta() },
    { id: 'handle', type: 'process', label: 'Handle request', position: { x: 0, y: 300 }, ...meta() },
    { id: 'reply', type: 'output', label: 'Send reply', position: { x: 0, y: 450 }, ...meta() },
  ],
  edges: [
    { id: 'e-request-valid', source: 'request', target: 'valid', ...meta() },
    { id: 'e-valid-handle', source: 'valid', sourceHandle: 'bottom', target: 'handle', label: 'Yes', ...meta() },
    { id: 'e-handle-reply', source: 'handle', target: 'reply', ...meta() },
  ],
};
