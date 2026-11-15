import { describeOperations } from './ai/describeOperations';
import type { AiInbox } from './ai/useAiInbox';
import { formatIssues, type GraphDocument, type PatchResult } from './graph/index';

/** Sidebar section for AI proposals read from the AI output file. */
export function AiPanel({ inbox, doc }: { inbox: AiInbox; doc: GraphDocument }) {
  const { proposal, preview, problem } = inbox;

  return (
    <section className="ai-panel">
      <h2>AI proposals</h2>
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
