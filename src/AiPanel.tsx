import { describeOperations } from './ai/describeOperations';
import type { AiInbox } from './ai/useAiInbox';
import type { DshBridge, DshSessionStatus } from './ai/useDshBridge';
import { formatIssues, type GraphDocument, type PatchResult } from './graph/index';

/** Sidebar section for AI proposals read from the AI output file. */
export function AiPanel(props: { inbox: AiInbox; doc: GraphDocument; dsh: DshBridge; onUnlink: () => void }) {
  const { inbox, doc, dsh, onUnlink } = props;
  const { proposal, preview, problem } = inbox;

  return (
    <section className="ai-panel">
      <h2>AI proposals</h2>
      <DshSection dsh={dsh} onUnlink={onUnlink} />
      <label className="checkbox">
        <input type="checkbox" checked={inbox.watching} onChange={(e) => inbox.setWatching(e.target.checked)} />
        Watch AI output
      </label>
      <p className="hint">
        Reads <code>public{inbox.url}</code>
        {inbox.lastChecked && <> · checked {inbox.lastChecked.toLocaleTimeString()}</>}
        {' · '}
        <button type="button" className="link-button" onClick={() => void inbox.checkNow()}>
          Check now
        </button>
      </p>

      {problem?.kind === 'unreachable' && <p className="hint status-warn">Can't read the file: {problem.message}</p>}
      {problem?.kind === 'invalid' && (
        <div className="status-error" role="alert">
          <strong>The AI output file is invalid:</strong>
          <ul>
            {formatIssues(problem.issues).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      {!proposal && !problem && <p className="hint">No new proposals.</p>}

      {proposal && (
        <div className="proposal">
          <strong>{proposal.summary ?? (proposal.kind === 'document' ? 'New graph' : 'Proposed changes')}</strong>
          {proposal.sessionId && (
            <p className="hint">From DSH session {proposal.sessionTitle ? `"${proposal.sessionTitle}"` : shortId(proposal.sessionId)}</p>
          )}
          <p className="hint">
            {proposal.kind === 'batch'
              ? `${proposal.batch.operations.length} change(s), made from revision ${proposal.batch.baseRevision}`
              : `Whole graph: ${proposal.document.nodes.length} nodes, ${proposal.document.edges.length} edges`}
            {proposal.createdAt && <> · {new Date(proposal.createdAt).toLocaleString()}</>}
          </p>

          {proposal.kind === 'batch' && (
            <ul className="proposal__ops">
              {describeOperations(proposal.batch.operations, doc).map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}

          {proposal.kind === 'document' && (
            <>
              <p className="hint status-warn">Applying replaces your current graph, including manual edits.</p>
              <div className="row">
                <button type="button" onClick={() => inbox.apply()}>
                  Replace graph
                </button>
                <button type="button" className="secondary" onClick={inbox.dismiss}>
                  Dismiss
                </button>
              </div>
            </>
          )}

          {proposal.kind === 'batch' && preview && (
            <>
              {preview.direct.ok && <p className="hint status-ok">Applies cleanly.</p>}
              {preview.rebased && (
                <p className="hint status-warn">
                  Made for revision {proposal.batch.baseRevision}; your graph is at revision {doc.revision}.{' '}
                  {preview.rebased.ok ? 'It still applies to the current graph.' : 'It no longer fits the current graph.'}
                </p>
              )}
              <ProblemList result={preview.rebased ?? preview.direct} />
              <div className="row">
                {preview.rebased?.ok ? (
                  <button type="button" onClick={() => inbox.apply({ onCurrentRevision: true })}>
                    Apply to current graph
                  </button>
                ) : (
                  <button type="button" disabled={!preview.direct.ok} onClick={() => inbox.apply()}>
                    Apply
                  </button>
                )}
                <button type="button" className="secondary" onClick={inbox.dismiss}>
                  Dismiss
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Why a proposal can't be applied (from its dry run). Nothing when it can. */
function ProblemList({ result }: { result: PatchResult }) {
  if (result.ok) return null;
  return (
    <ul className="status-error proposal__problems">
      {formatIssues(result.issues).map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

const shortId = (id: string) => id.replace(/^session-/, '').slice(0, 8);

const STATE_LABELS: Record<DshSessionStatus['state'], string> = {
  idle: 'Up to date',
  working: 'Updating…',
  error: 'Failed',
  off: 'Off',
};

/** The DSH plugin: is it running, which sessions it follows, switches and errors. */
function DshSection({ dsh, onUnlink }: { dsh: DshBridge; onUnlink: () => void }) {
  const { status, running, linkedSessionId } = dsh;
  const sessions = status?.sessions ?? [];
  const linkedTitle = linkedSessionId ? dsh.titleOf(linkedSessionId) : '';

  const { workspaces, selected, workspace, select } = dsh.workspaces;

  return (
    <div className="dsh">
      {workspaces.length > 0 && (
        <label>
          Workspace
          <select value={selected ?? ''} onChange={(e) => select(e.target.value)} title={workspace?.path}>
            {!workspace && <option value={selected ?? ''}>Choose a workspace</option>}
            {workspaces.map((w) => (
              <option key={w.key} value={w.key} title={w.path}>
                {w.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {workspaces.length > 0 && (
        <p className="hint">
          Each workspace has its own flowchart, built only from that workspace's conversations.
        </p>
      )}
      <p className="hint">
        <strong>DSH plugin:</strong>{' '}
        {!status ? 'not seen yet' : running ? 'running' : 'not running (start DSH with the plugin)'}
        {status && running && (
          <> · model {status.route.override ? `${status.route.provider}/${status.route.model} (flowchart only)` : "each session's own"}</>
        )}
      </p>
      {dsh.statusProblem && <p className="hint status-warn">Can't read the plugin status: {dsh.statusProblem}</p>}
      {dsh.postProblem && <p className="hint status-warn">{dsh.postProblem}</p>}
      <p className="hint">
        {linkedSessionId ? (
          <>
            This graph follows <strong>{linkedTitle ? `"${linkedTitle}"` : shortId(linkedSessionId)}</strong>; new turns
            arrive as changes to it.{' '}
            <button type="button" className="link-button" onClick={onUnlink}>
              Stop following
            </button>
          </>
        ) : (
          'This graph follows no DSH session; the next DSH turn proposes a whole new graph.'
        )}
      </p>
      {running && sessions.length > 0 && (
        <ul className="dsh__sessions">
          {sessions.map((session) => {
            const enabled = dsh.isEnabled(session);
            const waiting = dsh.pendingUpdate?.sessionId === session.id && session.state !== 'working';
            return (
              <li key={session.id} className={session.id === linkedSessionId ? 'dsh__session dsh__session--linked' : 'dsh__session'}>
                <div className="dsh__title">
                  <span title={session.id}>{session.title || dsh.titleOf(session.id) || shortId(session.id)}</span>
                  <span className={`dsh__state dsh__state--${enabled ? session.state : 'off'}`}>
                    {STATE_LABELS[enabled ? session.state : 'off']}
                  </span>
                </div>
                <p className="hint">
                  {session.turnsSeen} turn{session.turnsSeen === 1 ? '' : 's'}
                  {session.pendingTurns > 0 && <> · {session.pendingTurns} waiting</>}
                  {session.lastRunAt && <> · last update {new Date(session.lastRunAt).toLocaleTimeString()}</>}
                  {session.lastInputChars > 0 && <> · {session.lastInputChars.toLocaleString()} chars sent</>}
                </p>
                {session.state === 'error' && session.lastError && (
                  <p className="status-error dsh__error" role="alert">
                    {session.lastError}
                  </p>
                )}
                <div className="row">
                  <label className="checkbox">
                    <input type="checkbox" checked={enabled} onChange={(e) => dsh.setEnabled(session.id, e.target.checked)} />
                    Update on each turn
                  </label>
                  <button
                    type="button"
                    className="secondary"
                    disabled={session.state === 'working'}
                    onClick={() => dsh.requestUpdate(session.id)}
                    title={
                      session.pendingTurns > 0
                        ? 'Send the waiting turns now'
                        : 'Rebuild the whole graph from this conversation'
                    }
                  >
                    {waiting ? 'Asked…' : 'Update now'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
