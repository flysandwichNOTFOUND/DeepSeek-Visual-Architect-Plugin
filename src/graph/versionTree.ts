import { validateGraph } from './validateGraph';
import type { GraphDocument } from './graph.schema';

/**
 * Git-like history of a flowchart: every version is a full snapshot with one
 * parent, so the versions form a directed tree (arrows point from a version
 * to the one it came from). `head` is the version the canvas is based on.
 * Going back to an older version and changing it starts a new branch; nothing
 * is ever overwritten.
 */
export type VersionKind = 'start' | 'save' | 'edits' | 'ai' | 'import';

export type Version = {
  id: string;
  parentId: string | null;
  createdAt: string;
  message: string;
  kind: VersionKind;
  document: GraphDocument;
  /** The DSH session an AI version came from. */
  sessionId?: string | null;
};

export type VersionTree = { versions: Version[]; head: string | null };

export const EMPTY_TREE: VersionTree = { versions: [], head: null };

/** Most versions kept per workspace; the oldest ones go first. */
export const MAX_VERSIONS = 150;

export const KIND_LABELS: Record<VersionKind, string> = {
  start: 'Start',
  save: 'Saved',
  edits: 'Your edits',
  ai: 'AI',
  import: 'Loaded',
};

/** Same nodes and edges (the revision number doesn't count). */
export function sameContent(a: GraphDocument, b: GraphDocument): boolean {
  return JSON.stringify([a.nodes, a.edges]) === JSON.stringify([b.nodes, b.edges]);
}

export const headOf = (tree: VersionTree): Version | null => tree.versions.find((v) => v.id === tree.head) ?? null;

/** True when the canvas has changes that aren't in any version yet. */
export function hasUnsaved(tree: VersionTree, doc: GraphDocument): boolean {
  const head = headOf(tree);
  return !head || !sameContent(head.document, doc);
}

let counter = 0;
const newVersionId = () => `v-${Date.now().toString(36)}-${(counter++).toString(36)}`;

/**
 * Records `doc` as a new version on top of head, which then points at it.
 * Nothing is recorded when it matches head already.
 */
export function commitVersion(
  tree: VersionTree,
  doc: GraphDocument,
  info: { message: string; kind: VersionKind; sessionId?: string | null | undefined; now?: Date },
  max = MAX_VERSIONS,
): VersionTree {
  if (!hasUnsaved(tree, doc)) return tree;
  const version: Version = {
    id: newVersionId(),
    parentId: tree.head,
    createdAt: (info.now ?? new Date()).toISOString(),
    message: info.message.trim() || KIND_LABELS[info.kind],
    kind: info.kind,
    document: doc,
    ...(info.sessionId ? { sessionId: info.sessionId } : {}),
  };
  return prune({ versions: [...tree.versions, version], head: version.id }, max);
}

/** Moves head to another version (the caller loads its document). */
export function checkoutVersion(tree: VersionTree, id: string): VersionTree {
  return tree.versions.some((v) => v.id === id) ? { ...tree, head: id } : tree;
}

/**
 * Keeps at most `max` versions: drops the oldest ones (never head), and hands
 * a dropped version's children to its parent, so the tree stays connected.
 */
export function prune(tree: VersionTree, max = MAX_VERSIONS): VersionTree {
  if (tree.versions.length <= max) return tree;
  let versions = [...tree.versions];
  while (versions.length > max) {
    const doomed = versions.find((v) => v.id !== tree.head);
    if (!doomed) break;
    versions = versions
      .filter((v) => v !== doomed)
      .map((v) => (v.parentId === doomed.id ? { ...v, parentId: doomed.parentId } : v));
  }
  return { ...tree, versions };
}

// ---------------------------------------------------------------- differences

export type VersionDiff = {
  added: string[];
  removed: string[];
  changed: string[];
  edgesAdded: number;
  edgesRemoved: number;
  edgesChanged: number;
};

/** What changed from `before` to `after`, by node label and edge count. */
export function diffDocuments(before: GraphDocument | null, after: GraphDocument): VersionDiff {
  const oldNodes = new Map((before?.nodes ?? []).map((n) => [n.id, n]));
  const newNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const oldEdges = new Map((before?.edges ?? []).map((e) => [e.id, e]));
  const newEdges = new Map(after.edges.map((e) => [e.id, e]));
  const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  return {
    added: after.nodes.filter((n) => !oldNodes.has(n.id)).map((n) => n.label),
    removed: [...oldNodes.values()].filter((n) => !newNodes.has(n.id)).map((n) => n.label),
    changed: after.nodes.filter((n) => oldNodes.has(n.id) && changed(oldNodes.get(n.id), n)).map((n) => n.label),
    edgesAdded: after.edges.filter((e) => !oldEdges.has(e.id)).length,
    edgesRemoved: [...oldEdges.keys()].filter((id) => !newEdges.has(id)).length,
    edgesChanged: after.edges.filter((e) => oldEdges.has(e.id) && changed(oldEdges.get(e.id), e)).length,
  };
}

// ---------------------------------------------------------------- drawing

/**
 * One row of the drawn tree, newest first, like `git log --graph`:
 * `lane` is the column of this version's dot; `above` and `below` list, per
 * column, the version id that column is waiting for (its next ancestor) at
 * the top and bottom of the row; `joins` are columns that end in this dot
 * (other branches whose parent this is).
 */
export type TreeRow = {
  version: Version;
  lane: number;
  above: (string | null)[];
  below: (string | null)[];
  joins: number[];
  children: number;
};

export function layoutTree(tree: VersionTree): TreeRow[] {
  const ordered = [...tree.versions].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || order(tree, b) - order(tree, a));
  const childCount = new Map<string, number>();
  for (const v of tree.versions) if (v.parentId) childCount.set(v.parentId, (childCount.get(v.parentId) ?? 0) + 1);
  const known = new Set(tree.versions.map((v) => v.id));
  let lanes: (string | null)[] = [];
  const rows: TreeRow[] = [];
  for (const version of ordered) {
    const above = [...lanes];
    const waiting = lanes.flatMap((id, i) => (id === version.id ? [i] : []));
    let lane: number;
    if (waiting.length) {
      lane = waiting[0]!;
    } else {
      // A branch tip: take the first free column.
      lane = lanes.indexOf(null);
      if (lane === -1) lane = lanes.length;
      above[lane] = null;
    }
    const next = [...lanes];
    for (const i of waiting.slice(1)) next[i] = null;
    next[lane] = version.parentId && known.has(version.parentId) ? version.parentId : null;
    while (next.length && next[next.length - 1] === null) next.pop();
    rows.push({ version, lane, above, below: next, joins: waiting.slice(1), children: childCount.get(version.id) ?? 0 });
    lanes = next;
  }
  return rows;
}

const order = (tree: VersionTree, v: Version) => tree.versions.indexOf(v);

// ---------------------------------------------------------------- storage

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

const browserStorage = (): Storage | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

export const VERSIONS_KEY = 'dsh-flowchart.versions';
/** Each DSH workspace keeps its own history, like its own flowchart. */
export const versionsKey = (workspace: string | null = null) => (workspace ? `${VERSIONS_KEY}@${workspace}` : VERSIONS_KEY);

export function loadVersions(workspace: string | null = null, storage: Storage | null = browserStorage()): VersionTree {
  try {
    const raw = storage?.getItem(versionsKey(workspace));
    if (!raw) return EMPTY_TREE;
    const data = JSON.parse(raw) as { versions?: unknown; head?: unknown };
    if (!Array.isArray(data.versions)) return EMPTY_TREE;
    const versions = (data.versions as Version[]).filter(
      (v) => typeof v?.id === 'string' && typeof v.createdAt === 'string' && validateGraph(v.document).ok,
    );
    const ids = new Set(versions.map((v) => v.id));
    const fixed = versions.map((v) => (v.parentId && !ids.has(v.parentId) ? { ...v, parentId: null } : v));
    const head = typeof data.head === 'string' && ids.has(data.head) ? data.head : (fixed.at(-1)?.id ?? null);
    return { versions: fixed, head };
  } catch {
    return EMPTY_TREE;
  }
}

/**
 * Saves the history. When the browser's storage is full, older versions are
 * dropped until it fits. Returns the history as saved (null: nothing could be).
 */
export function saveVersions(tree: VersionTree, workspace: string | null = null, storage: Storage | null = browserStorage()): VersionTree | null {
  if (!storage) return null;
  let current = tree;
  for (;;) {
    try {
      storage.setItem(versionsKey(workspace), JSON.stringify(current));
      return current;
    } catch {
      if (current.versions.length <= 1) return null;
      current = prune(current, Math.floor(current.versions.length * 0.75));
    }
  }
}
