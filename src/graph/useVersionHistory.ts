import { useCallback, useMemo, useRef, useState } from 'react';
import type { GraphDocument } from './graph.schema';
import {
  EMPTY_TREE,
  checkoutVersion,
  commitVersion,
  loadVersions,
  saveVersions,
  type Version,
  type VersionKind,
  type VersionTree,
} from './versionTree';

/**
 * The version tree of one workspace's flowchart, saved in this browser.
 *
 * Versions are recorded when something meaningful happens: the user saves
 * one, an AI proposal is applied, or a whole graph is loaded. Edits made
 * since the last version are recorded first ("Your edits"), so an AI change
 * or a jump to an older version never swallows them.
 */
export function useVersionHistory(getDoc: () => GraphDocument, workspace: string | null) {
  const [tree, setTreeState] = useState<VersionTree>(() => {
    const stored = loadVersions(workspace);
    if (stored.versions.length) return stored;
    const first = commitVersion(EMPTY_TREE, getDoc(), { message: 'Start', kind: 'start' });
    saveVersions(first, workspace);
    return first;
  });
  const treeRef = useRef(tree);
  const [problem, setProblem] = useState<string | null>(null);

  const setTree = useCallback(
    (next: VersionTree) => {
      if (next === treeRef.current) return;
      const saved = saveVersions(next, workspace);
      if (!saved) setProblem('This browser would not store the version history; it lasts until the page reloads.');
      else if (saved.versions.length < next.versions.length)
        setProblem(`Browser storage is full: the ${next.versions.length - saved.versions.length} oldest versions were dropped.`);
      const final = saved ?? next;
      treeRef.current = final;
      setTreeState(final);
    },
    [workspace],
  );

  /** Records the canvas as a version, unless it matches the current one. */
  const snapshot = useCallback(
    (message: string, kind: VersionKind, sessionId?: string | null) => {
      setTree(commitVersion(treeRef.current, getDoc(), { message, kind, sessionId }));
    },
    [getDoc, setTree],
  );

  /** Keeps edits made since the last version, before the canvas is replaced or changed by the AI. */
  const keepEdits = useCallback(() => snapshot('Your edits', 'edits'), [snapshot]);

  const find = useCallback((id: string): Version | null => treeRef.current.versions.find((v) => v.id === id) ?? null, []);

  /** Marks `id` as the version the canvas is now based on. */
  const markCheckedOut = useCallback((id: string) => setTree(checkoutVersion(treeRef.current, id)), [setTree]);

  return useMemo(
    () => ({ tree, problem, snapshot, keepEdits, find, markCheckedOut, dismissProblem: () => setProblem(null) }),
    [tree, problem, snapshot, keepEdits, find, markCheckedOut],
  );
}

export type VersionHistory = ReturnType<typeof useVersionHistory>;
