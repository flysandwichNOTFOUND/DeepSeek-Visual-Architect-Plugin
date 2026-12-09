import { useMemo, useState, type FormEvent } from 'react';
import type { GraphDocument } from './graph/index';
import type { VersionHistory } from './graph/useVersionHistory';
import { KIND_LABELS, diffDocuments, hasUnsaved, headOf, layoutTree, type TreeRow, type Version, type VersionDiff } from './graph/versionTree';

const ROW_HEIGHT = 44;
const LANE_WIDTH = 14;
const LANE_COLORS = 5;
const laneX = (lane: number) => LANE_WIDTH / 2 + lane * LANE_WIDTH;

type Props = {
  doc: GraphDocument;
  history: VersionHistory;
  onSave: (message: string) => void;
  onCheckout: (id: string) => void;
};

/**
 * The flowchart's history as a git-like tree, newest at the top. Each dot is
 * a version; a line runs from a version down to the one it came from, and
 * going back to an older version then changing it starts a new branch.
 */
export function VersionsPanel({ doc, history, onSave, onCheckout }: Props) {
  const { tree } = history;
  const rows = useMemo(() => layoutTree(tree), [tree]);
  const byId = useMemo(() => new Map(tree.versions.map((v) => [v.id, v])), [tree]);
  const diffs = useMemo(
    () => new Map(tree.versions.map((v) => [v.id, diffDocuments(v.parentId ? (byId.get(v.parentId)?.document ?? null) : null, v.document)])),
    [tree, byId],
  );
  const lanes = Math.max(1, ...rows.map((r) => Math.max(r.lane + 1, r.above.length, r.below.length)));
  const width = lanes * LANE_WIDTH;
  const head = headOf(tree);
  const unsaved = hasUnsaved(tree, doc);
  const branches = rows.filter((r) => r.children === 0).length;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;
  const [message, setMessage] = useState('');

  const save = (event: FormEvent) => {
    event.preventDefault();
    onSave(message);
    setMessage('');
  };

  return (
    <section className="versions" aria-label="Versions">
      <h2>
        Versions{' '}
        <span className="versions__count">
          {tree.versions.length} · {branches} branch{branches === 1 ? '' : 'es'}
        </span>
      </h2>

      {history.problem && (
        <p className="hint status-warn">
          {history.problem}{' '}
          <button type="button" className="link-button" onClick={history.dismissProblem}>
            OK
          </button>
        </p>
      )}

      <p className="hint">
        {unsaved ? (
          <>Unsaved changes since <strong>{head ? `"${head.message}"` : 'the start'}</strong>.</>
        ) : (
          <>The canvas is version <strong>"{head?.message}"</strong>.</>
        )}
      </p>
      <form className="row versions__save" onSubmit={save}>
        <input
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Describe this version"
          aria-label="Version description"
          maxLength={120}
        />
        <button type="submit" disabled={!unsaved}>
          Save version
        </button>
      </form>

      <ol className="vtree" style={{ ['--vtree-width' as string]: `${width}px` }}>
        {rows.map((row) => (
          <li key={row.version.id}>
            <button
              type="button"
              className={[
                'vtree__row',
                row.version.id === tree.head && 'vtree__row--head',
                row.version.id === selectedId && 'vtree__row--selected',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-pressed={row.version.id === selectedId}
              onClick={() => setSelectedId(row.version.id === selectedId ? null : row.version.id)}
            >
              <TreeCell row={row} width={width} head={row.version.id === tree.head} />
              <span className="vtree__text">
                <span className="vtree__message">{row.version.message}</span>
                <span className="vtree__meta">
                  <span className={`vtree__kind vtree__kind--${row.version.kind}`}>{KIND_LABELS[row.version.kind]}</span>
                  {formatTime(row.version.createdAt)}
                  <DiffStat diff={diffs.get(row.version.id)!} />
                  {row.version.id === tree.head && <span className="vtree__head">{unsaved ? 'base of canvas' : 'on canvas'}</span>}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ol>

      {selected && (
        <VersionDetails
          version={selected}
          parent={selected.parentId ? (byId.get(selected.parentId) ?? null) : null}
          diff={diffs.get(selected.id)!}
          isHead={selected.id === tree.head}
          unsaved={unsaved}
          onCheckout={() => onCheckout(selected.id)}
          onClose={() => setSelectedId(null)}
        />
      )}
    </section>
  );
}

/** The lines and the dot of one row. */
function TreeCell({ row, width, head }: { row: TreeRow; width: number; head: boolean }) {
  const mid = ROW_HEIGHT / 2;
  const x = laneX(row.lane);
  const lines: { d: string; lane: number }[] = [];
  row.above.forEach((id, i) => {
    if (!id) return;
    if (id === row.version.id) {
      // This lane ends here: straight down, or bending in from another branch.
      lines.push({ d: i === row.lane ? `M${x} 0 V${mid}` : `M${laneX(i)} 0 C${laneX(i)} ${mid * 0.7} ${x} ${mid * 0.5} ${x} ${mid}`, lane: i });
    } else {
      lines.push({ d: `M${laneX(i)} 0 V${ROW_HEIGHT}`, lane: i }); // another branch passing by
    }
  });
  if (row.below[row.lane]) lines.push({ d: `M${x} ${mid} V${ROW_HEIGHT}`, lane: row.lane });

  return (
    <svg className="vtree__graph" width={width} height={ROW_HEIGHT} viewBox={`0 0 ${width} ${ROW_HEIGHT}`} aria-hidden="true">
      {lines.map((line, i) => (
        <path key={i} d={line.d} className={`vtree__line vtree__lane--${line.lane % LANE_COLORS}`} />
      ))}
      {head && <circle cx={x} cy={mid} r={7.5} className={`vtree__ring vtree__lane--${row.lane % LANE_COLORS}`} />}
      <circle cx={x} cy={mid} r={4.5} className={`vtree__dot vtree__lane--${row.lane % LANE_COLORS}`} />
    </svg>
  );
}

function DiffStat({ diff }: { diff: VersionDiff }) {
  const added = diff.added.length;
  const removed = diff.removed.length;
  const changed = diff.changed.length;
  const edges = diff.edgesAdded + diff.edgesRemoved + diff.edgesChanged;
  if (!added && !removed && !changed && !edges) return null;
  return (
    <span className="vtree__stat" title="Steps added, removed and changed since the version before">
      {added > 0 && <span className="vtree__add">+{added}</span>}
      {removed > 0 && <span className="vtree__del">−{removed}</span>}
      {changed > 0 && <span>~{changed}</span>}
      {!added && !removed && !changed && <span>{edges} link{edges === 1 ? '' : 's'}</span>}
    </span>
  );
}

function VersionDetails(props: {
  version: Version;
  parent: Version | null;
  diff: VersionDiff;
  isHead: boolean;
  unsaved: boolean;
  onCheckout: () => void;
  onClose: () => void;
}) {
  const { version, parent, diff, isHead, unsaved } = props;
  const canGo = !isHead || unsaved;
  return (
    <div className="vtree__details">
      <p>
        <strong>{version.message}</strong>
      </p>
      <p className="hint">
        {KIND_LABELS[version.kind]} · {new Date(version.createdAt).toLocaleString()} · {version.document.nodes.length} steps,{' '}
        {version.document.edges.length} links
        {parent ? <> · after "{parent.message}"</> : ' · first version'}
      </p>
      <ChangeList label="Added" items={diff.added} />
      <ChangeList label="Removed" items={diff.removed} />
      <ChangeList label="Changed" items={diff.changed} />
      {diff.edgesAdded + diff.edgesRemoved + diff.edgesChanged > 0 && (
        <p className="hint">
          Links: +{diff.edgesAdded} −{diff.edgesRemoved} ~{diff.edgesChanged}
        </p>
      )}
      <div className="row">
        <button type="button" disabled={!canGo} onClick={props.onCheckout}>
          {isHead ? 'Undo unsaved changes' : 'Go to this version'}
        </button>
        <button type="button" className="secondary" onClick={props.onClose}>
          Close
        </button>
      </div>
      {canGo && (
        <p className="hint">
          {unsaved ? 'Your unsaved changes are kept as a version first. ' : ''}
          {isHead ? '' : 'Changing it afterwards starts a new branch.'}
        </p>
      )}
    </div>
  );
}

function ChangeList({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  const shown = items.slice(0, 6);
  return (
    <p className="hint">
      {label}: {shown.map((name) => `"${name}"`).join(', ')}
      {items.length > shown.length && ` and ${items.length - shown.length} more`}
    </p>
  );
}

function formatTime(iso: string) {
  const date = new Date(iso);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
