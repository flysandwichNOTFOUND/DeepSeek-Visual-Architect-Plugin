import type { FlowGraph } from './types';

/** Starter graph shown on the canvas. */
export const sampleGraph: FlowGraph = {
  nodes: [
    { id: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', kind: 'start', category: 'user' } },
    {
      id: 'process',
      position: { x: 0, y: 140 },
      data: { label: 'Valid input?', kind: 'decision', category: 'component' },
    },
    { id: 'end', position: { x: 0, y: 300 }, data: { label: 'End', kind: 'end', category: 'storage' } },
  ],
  edges: [
    { id: 'start->process', source: 'start', target: 'process' },
    { id: 'process->end', source: 'process', sourceHandle: 'bottom', target: 'end' },
  ],
};
