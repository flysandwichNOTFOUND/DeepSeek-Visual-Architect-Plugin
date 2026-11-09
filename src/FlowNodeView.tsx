import { Handle, Position, type NodeProps } from '@xyflow/react';
import { NODE_PINS, NODE_TYPE_LABELS, type FlowNode } from './graph/flowAdapter';

const SIDES = { top: Position.Top, bottom: Position.Bottom, left: Position.Left, right: Position.Right };

/** A graph node: label, a hexagonal type tag below it, and AI / lock badges. */
export function FlowNodeView({ data: { node }, selected }: NodeProps<FlowNode>) {
  const classes = ['flow-node', `flow-node--${node.type}`, selected && 'is-selected', node.locked && 'is-locked'];

  return (
    <div className={classes.filter(Boolean).join(' ')} title={node.description}>
      {/* Border and fill are separate clipped layers so the corners can be cut at 45°
          without also clipping the pins, which sit half outside the node. */}
      <div className="flow-node__frame" aria-hidden="true" />
      <div className="flow-node__fill" aria-hidden="true" />
      {(node.origin === 'ai' || node.locked) && (
        <div className="flow-node__badges">
          {node.origin === 'ai' && <span className="badge badge--ai" title="Created by AI">AI</span>}
          {node.locked && <LockIcon />}
        </div>
      )}
      <div className="flow-node__label">{node.label}</div>
      <div className={`type-tag type-tag--${node.type}`}>{NODE_TYPE_LABELS[node.type]}</div>
      {NODE_PINS[node.type].map((pin) => (
        <Handle key={pin.id} id={pin.id} type={pin.type} position={SIDES[pin.side]} />
      ))}
    </div>
  );
}

function LockIcon() {
  return (
    <svg className="badge badge--lock" viewBox="0 0 12 12" width="11" height="11" role="img" aria-label="Locked">
      <title>Locked: AI can't change this</title>
      <rect x="2" y="5.5" width="8" height="5.5" rx="1" fill="currentColor" />
      <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}
