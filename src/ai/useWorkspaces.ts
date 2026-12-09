import { useCallback, useEffect, useState } from 'react';

/** Written by the DSH plugin: every workspace it has seen, newest activity first. */
export const WORKSPACES_URL = '/ai-output/workspaces.json';
/** The workspace this browser shows. */
const SELECTED_KEY = 'dsh-flowchart.workspace';
const POLL_MS = 5000;

export type DshWorkspace = {
  /** Folder name under public/ai-output, e.g. "default-workspace-1a2b3c4d". */
  key: string;
  title: string;
  path: string;
  lastActive: string;
  /** Sessions DSH files under this workspace (used to place an older graph). */
  sessionIds: string[];
};

/** Folder names the plugin writes: lower-case letters, digits and dashes. */
export const isWorkspaceKey = (key: unknown): key is string => typeof key === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/.test(key);

/**
 * The DSH workspaces and the one this app shows. Each workspace has its own
 * flowchart: the app only reads proposals and sessions from that workspace's
 * folder, so content never crosses from one project to another.
 *
 * `ready` turns true after the first read, so the flowchart can be loaded for
 * the right workspace from the start.
 */
export function useWorkspaces() {
  const [workspaces, setWorkspaces] = useState<DshWorkspace[]>([]);
  const [selected, setSelected] = useState<string | null>(loadSelected);
  const [ready, setReady] = useState(false);

  const read = useCallback(async () => {
    try {
      const response = await fetch(WORKSPACES_URL, { cache: 'no-store' });
      const html = response.headers.get('content-type')?.includes('text/html');
      if (response.ok && !html) {
        const data = (await response.json()) as { workspaces?: unknown };
        const list = Array.isArray(data?.workspaces)
          ? (data.workspaces as DshWorkspace[]).filter((w) => isWorkspaceKey(w?.key))
          : [];
        setWorkspaces((current) => (JSON.stringify(current) === JSON.stringify(list) ? current : list));
        // First visit: show the workspace with the latest activity.
        setSelected((current) => {
          if (current || !list[0]) return current;
          saveSelected(list[0].key);
          return list[0].key;
        });
      }
    } catch {
      // No plugin files yet: the app works on its own.
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void read();
    const timer = window.setInterval(() => void read(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [read]);

  const select = useCallback((key: string) => {
    if (!isWorkspaceKey(key)) return;
    saveSelected(key);
    setSelected(key);
  }, []);

  const workspace = workspaces.find((w) => w.key === selected) ?? null;
  return { ready, workspaces, selected, workspace, select };
}

export type Workspaces = ReturnType<typeof useWorkspaces>;

function loadSelected(): string | null {
  try {
    const key = window.localStorage.getItem(SELECTED_KEY);
    return isWorkspaceKey(key) ? key : null;
  } catch {
    return null;
  }
}

function saveSelected(key: string) {
  try {
    window.localStorage.setItem(SELECTED_KEY, key);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}
