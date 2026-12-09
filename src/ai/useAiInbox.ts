import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyBatch, type AiOutput, type GraphDocument, type PatchResult, type ValidationIssue } from '../graph/index';
import { AI_OUTPUT_URL, readAiOutput } from './readAiOutput';

/** How often to look for new AI output while watching. */
const POLL_MS = 3000;
/** Remembers the "Watch AI output" setting between visits. */
const WATCH_SETTING_KEY = 'dsh-flowchart.watchAiOutput';
/** Proposals already applied or dismissed, so a reload doesn't offer them again. */
const HANDLED_KEY = 'dsh-flowchart.handledProposals';
const MAX_HANDLED = 50;

type Handlers = {
  applyAiBatch: (batch: unknown, name: string, sessionId?: string) => boolean;
  loadDocument: (doc: GraphDocument, message: string, sessionId?: string | null) => void;
};

export type InboxProblem = { kind: 'invalid'; issues: ValidationIssue[] } | { kind: 'unreachable'; message: string };

/**
 * Watches the AI output file and turns each new proposal into something the
 * user can preview, apply or dismiss. Nothing is applied automatically.
 *
 * Watching on/off is an app setting (saved in this browser); it never changes
 * the graph itself. Each proposal is shown once: applied or dismissed ids are
 * remembered in this browser.
 */
export function useAiInbox(doc: GraphDocument, handlers: Handlers, url: string = AI_OUTPUT_URL) {
  const [watching, setWatchingState] = useState(loadWatchSetting);
  const [proposal, setProposal] = useState<AiOutput | null>(null);
  const [problem, setProblem] = useState<InboxProblem | null>(null);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const handled = useRef(new Set<string>(loadHandled()));
  const checking = useRef(false);

  const checkNow = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    try {
      const read = await readAiOutput(url);
      setLastChecked(new Date());
      if (read.status === 'ok') {
        setProblem(null);
        if (!handled.current.has(read.output.id)) {
          setProposal((current) => (current?.id === read.output.id ? current : read.output));
        }
      } else if (read.status === 'invalid') {
        setProblem({ kind: 'invalid', issues: read.issues });
      } else if (read.status === 'unreachable') {
        setProblem({ kind: 'unreachable', message: read.message });
      } else {
        setProblem(null);
      }
    } finally {
      checking.current = false;
    }
  }, [url]);

  useEffect(() => {
    if (!watching) return;
    void checkNow();
    const timer = window.setInterval(() => void checkNow(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [watching, checkNow]);

  const setWatching = useCallback((on: boolean) => {
    setWatchingState(on);
    saveWatchSetting(on);
  }, []);

  /**
   * Dry runs against the current graph, so the panel can say up front whether
   * the proposal applies cleanly. `rebased` is the same batch moved onto the
   * current revision, offered when only the revision is out of date.
   */
  const preview = useMemo(() => {
    if (proposal?.kind !== 'batch') return null;
    const direct: PatchResult = applyBatch(doc, proposal.batch, { actor: 'ai' });
    const staleOnly = !direct.ok && direct.issues.every((issue) => issue.code === 'revision_conflict');
    const rebased = staleOnly ? applyBatch(doc, { ...proposal.batch, baseRevision: doc.revision }, { actor: 'ai' }) : null;
    return { direct, rebased };
  }, [doc, proposal]);

  const finish = useCallback((id: string) => {
    handled.current.add(id);
    saveHandled([...handled.current].slice(-MAX_HANDLED));
    setProposal(null);
  }, []);

  const apply = useCallback(
    (options: { onCurrentRevision?: boolean } = {}) => {
      if (!proposal) return;
      const label = proposal.summary ? `AI proposal "${proposal.summary}"` : `AI proposal ${proposal.id}`;
      if (proposal.kind === 'document') {
        handlers.loadDocument(proposal.document, `Loaded ${label}.`, proposal.sessionId ?? null);
        finish(proposal.id);
        return;
      }
      const batch = options.onCurrentRevision ? { ...proposal.batch, baseRevision: doc.revision } : proposal.batch;
      if (handlers.applyAiBatch(batch, label, proposal.sessionId)) finish(proposal.id);
    },
    [proposal, doc.revision, handlers, finish],
  );

  const dismiss = useCallback(() => {
    if (proposal) finish(proposal.id);
  }, [proposal, finish]);

  return { url, watching, setWatching, checkNow, lastChecked, problem, proposal, preview, apply, dismiss };
}

export type AiInbox = ReturnType<typeof useAiInbox>;

function loadWatchSetting(): boolean {
  try {
    return window.localStorage.getItem(WATCH_SETTING_KEY) !== 'off';
  } catch {
    return true;
  }
}

function saveWatchSetting(on: boolean) {
  try {
    window.localStorage.setItem(WATCH_SETTING_KEY, on ? 'on' : 'off');
  } catch {
    // Storage blocked (private window etc.): the setting just won't be remembered.
  }
}

function loadHandled(): string[] {
  try {
    const ids: unknown = JSON.parse(window.localStorage.getItem(HANDLED_KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveHandled(ids: string[]) {
  try {
    window.localStorage.setItem(HANDLED_KEY, JSON.stringify(ids));
  } catch {
    // Storage blocked: proposals may be offered again after a reload.
  }
}
