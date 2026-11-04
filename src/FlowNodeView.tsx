import { Handle, Position, type NodeProps } from '@xyflow/react';
import { CATEGORY_LABELS, type FlowNode, type NodeKind } from './graph/types';

/** Pins per kind: start only sends, end only receives, decision branches three ways. */
const PINS: Record<NodeKind, { type: 'source' | 'target'; position: Position; id: string }[]> = {
  start: [{ type: 'source', position: Position.Bottom, id: 'bottom' }],
  end: [{ type: 'target', position: Position.Top, id: 'top' }],
  decision: [
    { type: 'target', position: Position.Top, id: 'top' },
    { type: 'source', position: Position.Bottom, id: 'bottom' },
    { type: 'source', position: Position.Left, id: 'left' },
    { type: 'source', position: Position.Right, id: 'right' },
  ],
};

/** A flowchart node: name, then a hexagonal category tag below it. */
export function FlowNodeView({ data, selected }: NodeProps<FlowNode>) {
  return (
    <div className={`flow-node flow-node--${data.kind}${selected ? ' is-selected' : ''}`}>
      {/* Border and fill are separate clipped layers so the corners can be cut at 45°
          without also clipping the pins, which sit half outside the node. */}
      <div className="flow-node__frame" aria-hidden="true" />
      <div className="flow-node__fill" aria-hidden="true" />
      <div className="flow-node__label">{data.label || '(unnamed)'}</div>
      {data.category && (
        <div className={`category-tag category-tag--${data.category}`}>{CATEGORY_LABELS[data.category]}</div>
      )}
      {PINS[data.kind].map((pin) => (
        <Handle key={pin.id} id={pin.id} type={pin.type} position={pin.position} />
      ))}
    </div>
  );
}
