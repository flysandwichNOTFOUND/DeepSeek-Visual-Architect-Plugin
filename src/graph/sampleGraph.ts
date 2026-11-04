import type { FlowGraph } from './types';

/** Starter graph shown on the canvas: three connected nodes. */
export const sampleGraph: FlowGraph = {
  nodes: [
    { id: 'start', position: { x: 0, y: 0 }, data: { label: 'Start' } },
    { id: 'process', position: { x: 0, y: 120 }, data: { label: 'Process' } },
    { id: 'end', position: { x: 0, y: 240 }, data: { label: 'End' } },
  ],
  edges: [
    { id: 'start->process', source: 'start', target: 'process' },
    { id: 'process->end', source: 'process', target: 'end' },
  ],
};
