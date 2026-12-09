import { validateGraph } from './validateGraph';
import type { GraphDocument } from './graph.schema';

/** Where the graph is kept between visits (this browser only), when no DSH workspace is chosen. */
export const SAVED_GRAPH_KEY = 'dsh-flowchart.graph';

/** Each DSH workspace keeps its own flowchart. */
export const graphKey = (workspace: string | null = null) => (workspace ? `${SAVED_GRAPH_KEY}@${workspace}` : SAVED_GRAPH_KEY);

export type SavedGraph = {
  document: GraphDocument;
  /** The DSH session this graph follows, if any (set when a DSH proposal is applied). */
  linkedSessionId: string | null;
};

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

const browserStorage = (): Storage | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

/** The saved graph, or null when there is none or it no longer passes validation. */
export function loadSavedGraph(storage: Storage | null = browserStorage(), workspace: string | null = null): SavedGraph | null {
  try {
    const raw = storage?.getItem(graphKey(workspace));
    if (!raw) return null;
    const data = JSON.parse(raw) as { document?: unknown; linkedSessionId?: unknown };
    const result = validateGraph(data.document);
    if (!result.ok) return null;
    return {
      document: result.value,
      linkedSessionId: typeof data.linkedSessionId === 'string' ? data.linkedSessionId : null,
    };
  } catch {
    return null;
  }
}

/** Saves the graph. Returns false when storage is blocked or full. */
export function saveGraph(saved: SavedGraph, storage: Storage | null = browserStorage(), workspace: string | null = null): boolean {
  try {
    if (!storage) return false;
    storage.setItem(graphKey(workspace), JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

/**
 * The flowchart of one DSH workspace. A graph saved before workspaces existed
 * moves into the workspace its DSH session belongs to (once: it is unlinked
 * afterwards), so it never shows up in another project.
 */
export function loadWorkspaceGraph(
  workspace: { key: string; sessionIds: readonly string[] } | null,
  storage: Storage | null = browserStorage(),
): SavedGraph | null {
  if (!workspace) return loadSavedGraph(storage);
  const own = loadSavedGraph(storage, workspace.key);
  if (own) return own;
  const older = loadSavedGraph(storage);
  if (!older?.linkedSessionId || !workspace.sessionIds.includes(older.linkedSessionId)) return null;
  saveGraph(older, storage, workspace.key);
  saveGraph({ ...older, linkedSessionId: null }, storage);
  return older;
}
