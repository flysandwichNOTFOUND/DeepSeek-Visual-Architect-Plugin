import { useCallback, useEffect, useRef, useState } from 'react';
import type { GraphDocument } from '../graph/index';
import type { Workspaces } from './useWorkspaces';

/** Written by the DSH plugin for each workspace: its sessions, switches, errors and message snippets. */
export const dshStatusUrl = (workspace: string) => `/ai-output/${workspace}/status.json`;
/** Dev-server endpoint (vite.config.ts) that writes the workspace's app-state.json for the plugin. */
export const APP_STATE_URL = '/__flowchart/app-state';
export const appStateUrl = (workspace: string) => `${APP_STATE_URL}?workspace=${encodeURIComponent(workspace)}`;

const POLL_MS = 2000;
const POST_DELAY_MS = 400;
/** The plugin rewrites status.json at least every 15 s while DSH runs. */
const STALE_MS = 45_000;
const CONTROLS_KEY = 'dsh-flowchart.sessionControls';
const MESSAGES_KEY = 'dsh-flowchart.messages';
/** Session titles seen so far: DSH doesn't resend a title after it restarts. */
const TITLES_KEY = 'dsh-flowchart.sessionTitles';
const MAX_MESSAGES = 1000;

export type DshSessionState = 'idle' | 'working' | 'error' | 'off';

export type DshSessionStatus = {
  id: string;
  title: string;
  enabled: boolean;
  state: DshSessionState;
  lastError: string;
  lastRunAt: string;
  lastInputChars: number;
  turnsSeen: number;
  pendingTurns: number;
};

export type DshMessage = { sessionId: string; turn: number; role: 'user' | 'assistant' | 'subagent'; text: string };

export type DshStatus = {
  schemaVersion: 1;
  updatedAt: string;
  startedAt: string;
  workspace?: { key: string; title: string; path: string };
  route: { override: boolean; provider?: string; model?: string };
  sessions: DshSessionStatus[];
  messages: Record<string, DshMessage>;
};

export type AppState = {
  schemaVersion: 1;
  updatedAt: string;
  linkedSessionId: string | null;
  document: GraphDocument;
  controls: Record<string, { enabled: boolean }>;
  updateNow?: { sessionId: string; requestId: string };
};

/**
 * Two-way link with the DSH plugin, for the chosen workspace only:
 * - reads its status.json (sessions, on/off, errors, source message text), and
 * - posts the current graph, the session it follows and the user's switches,
 *   which the dev server writes to that workspace's app-state.json.
 * With no workspace chosen, nothing is read or sent.
 */
export function useDshBridge(doc: GraphDocument, linkedSessionId: string | null, workspaces: Workspaces) {
  const workspace = workspaces.selected;
  const [status, setStatus] = useState<DshStatus | null>(null);
  const [statusProblem, setStatusProblem] = useState<string | null>(null);
  const [postProblem, setPostProblem] = useState<string | null>(null);
  const [controls, setControls] = useState<Record<string, { enabled: boolean }>>(() => loadJson(CONTROLS_KEY, {}));
  const [messages, setMessages] = useState<Record<string, DshMessage>>(() => loadJson(MESSAGES_KEY, {}));
  const [titles, setTitles] = useState<Record<string, string>>(() => loadJson(TITLES_KEY, {}));
  const [updateNow, setUpdateNow] = useState<AppState['updateNow']>();
  const [now, setNow] = useState(() => Date.now());

  // --- status.json in -------------------------------------------------------
  const readStatus = useCallback(async () => {
    setNow(Date.now());
    if (!workspace) {
      setStatus(null);
      setStatusProblem(null);
      return;
    }
    try {
      const response = await fetch(dshStatusUrl(workspace), { cache: 'no-store' });
      if (response.status === 404 || response.headers.get('content-type')?.includes('text/html')) {
        setStatus(null);
        setStatusProblem(null);
        return;
      }
      if (!response.ok) throw new Error(`Server answered ${response.status}`);
      const next = (await response.json()) as DshStatus;
      if (next?.schemaVersion !== 1 || !Array.isArray(next.sessions)) throw new Error('status.json has an unknown format');
      setStatus(next);
      setStatusProblem(null);
      setTitles((current) => {
        const fresh = next.sessions.filter((session) => session.title && current[session.id] !== session.title);
        if (!fresh.length) return current;
        const merged = { ...current, ...Object.fromEntries(fresh.map((session) => [session.id, session.title])) };
        saveJson(TITLES_KEY, merged);
        return merged;
      });
      if (next.messages && Object.keys(next.messages).length) {
        // Keep snippets across DSH restarts: the plugin only knows this run's messages.
        setMessages((current) => {
          const merged = { ...current, ...next.messages };
          const ids = Object.keys(merged);
          const trimmed = ids.length > MAX_MESSAGES ? Object.fromEntries(ids.slice(-MAX_MESSAGES).map((id) => [id, merged[id]!])) : merged;
          if (ids.length === Object.keys(current).length && ids.every((id) => current[id]?.text === merged[id]?.text)) return current;
          saveJson(MESSAGES_KEY, trimmed);
          return trimmed;
        });
      }
    } catch (error) {
      setStatusProblem((error as Error).message);
    }
  }, [workspace]);

  useEffect(() => {
    void readStatus();
    const timer = window.setInterval(() => void readStatus(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [readStatus]);

  // --- app-state.json out ---------------------------------------------------
  const latest = useRef({ doc, linkedSessionId, controls, updateNow });
  latest.current = { doc, linkedSessionId, controls, updateNow };

  useEffect(() => {
    if (!workspace) return;
    const timer = window.setTimeout(() => {
      const state: AppState = {
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        linkedSessionId: latest.current.linkedSessionId,
        document: latest.current.doc,
        controls: latest.current.controls,
        ...(latest.current.updateNow ? { updateNow: latest.current.updateNow } : {}),
      };
      fetch(appStateUrl(workspace), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state) })
        .then((response) => {
          setPostProblem(
            response.ok
              ? null
              : response.status === 404
                ? 'This server can\'t pass the graph to DSH (run the dev server: npm run dev).'
                : `Saving the graph for DSH failed: ${response.status}`,
          );
        })
        .catch((error: Error) => setPostProblem(`Saving the graph for DSH failed: ${error.message}`));
    }, POST_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [doc, linkedSessionId, controls, updateNow, workspace]);

  // --- controls ---------------------------------------------------------------
  const setEnabled = useCallback((sessionId: string, enabled: boolean) => {
    setControls((current) => {
      const next = { ...current, [sessionId]: { enabled } };
      saveJson(CONTROLS_KEY, next);
      return next;
    });
  }, []);

  const requestUpdate = useCallback((sessionId: string) => {
    setUpdateNow({ sessionId, requestId: `update-${Date.now().toString(36)}` });
  }, []);

  const updatedAt = status ? Date.parse(status.updatedAt) : NaN;
  const running = Number.isFinite(updatedAt) && now - updatedAt < STALE_MS;

  return {
    status,
    running,
    statusProblem,
    postProblem,
    messages,
    linkedSessionId,
    workspaces,
    /** A session's switch as the user set it (the plugin's default applies when unset). */
    /** A session's title, remembered across DSH restarts; '' when never seen. */
    titleOf: (sessionId: string) => titles[sessionId] ?? '',
    isEnabled: (session: DshSessionStatus) => controls[session.id]?.enabled ?? session.enabled,
    setEnabled,
    requestUpdate,
    pendingUpdate: updateNow,
  };
}

export type DshBridge = ReturnType<typeof useDshBridge>;

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked or full: the setting just won't be remembered.
  }
}
