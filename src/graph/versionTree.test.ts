import { describe, expect, it } from 'vitest';
import { sampleGraph } from './sampleGraph';
import type { GraphDocument } from './graph.schema';
import {
  EMPTY_TREE,
  checkoutVersion,
  commitVersion,
  diffDocuments,
  hasUnsaved,
  headOf,
  layoutTree,
  loadVersions,
  prune,
  saveVersions,
  versionsKey,
  type VersionTree,
} from './versionTree';

/** The sample graph with one node renamed. */
const relabel = (doc: GraphDocument, label: string): GraphDocument => ({
  ...doc,
  revision: doc.revision + 1,
  nodes: doc.nodes.map((n, i) => (i === 0 ? { ...n, label } : n)),
});

let clock = Date.parse('2026-12-08T10:00:00Z');
const tick = () => new Date((clock += 60_000));

function commit(tree: VersionTree, doc: GraphDocument, message: string) {
  return commitVersion(tree, doc, { message, kind: 'save', now: tick() });
}

function memoryStorage(limit = Infinity) {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > limit) throw new Error('QuotaExceededError');
      items.set(key, value);
    },
    items,
  };
}

describe('version tree', () => {
  it('records versions in a line, skipping ones that change nothing', () => {
    let tree = commit(EMPTY_TREE, sampleGraph, 'Start');
    tree = commit(tree, { ...sampleGraph, revision: 99 }, 'Same again'); // only the revision differs
    expect(tree.versions).toHaveLength(1);
    const a = relabel(sampleGraph, 'A');
    tree = commit(tree, a, 'Rename');
    expect(tree.versions).toHaveLength(2);
    expect(headOf(tree)?.parentId).toBe(tree.versions[0]!.id);
    expect(hasUnsaved(tree, a)).toBe(false);
    expect(hasUnsaved(tree, relabel(a, 'B'))).toBe(true);
  });

  it('going back and changing starts a branch, drawn in its own lane', () => {
    let tree = commit(EMPTY_TREE, sampleGraph, 'Start');
    const start = tree.head!;
    tree = commit(tree, relabel(sampleGraph, 'main 1'), 'main 1');
    tree = commit(tree, relabel(sampleGraph, 'main 2'), 'main 2');
    tree = checkoutVersion(tree, start);
    tree = commit(tree, relabel(sampleGraph, 'side 1'), 'side 1');
    expect(headOf(tree)?.parentId).toBe(start);

    const rows = layoutTree(tree);
    expect(rows.map((r) => r.version.message)).toEqual(['side 1', 'main 2', 'main 1', 'Start']);
    const lane = Object.fromEntries(rows.map((r) => [r.version.message, r.lane]));
    expect(lane['side 1']).toBe(0);
    expect(lane['main 2']).toBe(1); // a second branch tip: next column
    expect(lane['main 1']).toBe(1);
    expect(lane.Start).toBe(0);
    // Both branches end in Start: one straight down, one joining from the side.
    const startRow = rows[3]!;
    expect(startRow.joins).toEqual([1]);
    expect(startRow.children).toBe(2);
    expect(startRow.below).toEqual([]);
    // While "main" runs, column 0 keeps waiting for Start.
    expect(rows[1]!.above[0]).toBe(start);
  });

  it('drops the oldest versions past the limit and keeps the tree connected', () => {
    let tree = commit(EMPTY_TREE, sampleGraph, 'v0');
    for (let i = 1; i <= 5; i++) tree = commit(tree, relabel(sampleGraph, `v${i}`), `v${i}`);
    const pruned = prune(tree, 3);
    expect(pruned.versions.map((v) => v.message)).toEqual(['v3', 'v4', 'v5']);
    expect(pruned.versions[0]!.parentId).toBeNull();
    expect(pruned.head).toBe(tree.head);
  });

  it('describes what changed between versions', () => {
    const before = sampleGraph;
    const after: GraphDocument = {
      ...relabel(sampleGraph, 'Renamed'),
      nodes: [...relabel(sampleGraph, 'Renamed').nodes.slice(0, -1), { ...sampleGraph.nodes[0]!, id: 'new-step', label: 'New step' }],
    };
    const diff = diffDocuments(before, after);
    expect(diff.added).toEqual(['New step']);
    expect(diff.removed).toEqual([sampleGraph.nodes.at(-1)!.label]);
    expect(diff.changed).toEqual(['Renamed']);
    expect(diffDocuments(null, before).added).toHaveLength(before.nodes.length);
  });

  it('is saved per workspace and survives a reload', () => {
    const storage = memoryStorage();
    let tree = commit(EMPTY_TREE, sampleGraph, 'Start');
    tree = commit(tree, relabel(sampleGraph, 'Shop'), 'Shop');
    expect(saveVersions(tree, 'shop-1234', storage)).toBe(tree);
    expect(storage.items.has(versionsKey('shop-1234'))).toBe(true);
    const loaded = loadVersions('shop-1234', storage);
    expect(loaded.versions.map((v) => v.message)).toEqual(['Start', 'Shop']);
    expect(loaded.head).toBe(tree.head);
    expect(loadVersions('blog-5678', storage)).toEqual(EMPTY_TREE);
  });

  it('drops old versions when browser storage is full', () => {
    let tree = commit(EMPTY_TREE, sampleGraph, 'v0');
    for (let i = 1; i <= 7; i++) tree = commit(tree, relabel(sampleGraph, `v${i}`), `v${i}`);
    const oneVersion = JSON.stringify({ versions: [tree.versions[0]], head: tree.head }).length;
    const storage = memoryStorage(oneVersion * 4);
    const saved = saveVersions(tree, null, storage);
    expect(saved).not.toBeNull();
    expect(saved!.versions.length).toBeLessThan(tree.versions.length);
    expect(saved!.head).toBe(tree.head);
  });
});
