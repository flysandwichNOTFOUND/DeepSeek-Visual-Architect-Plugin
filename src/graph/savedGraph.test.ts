import { describe, expect, it } from 'vitest';
import { sampleGraph } from './sampleGraph';
import { SAVED_GRAPH_KEY, graphKey, loadSavedGraph, loadWorkspaceGraph, saveGraph } from './savedGraph';

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    items,
  };
}

describe('saved graph', () => {
  it('comes back after a reload, with the DSH session it follows', () => {
    const storage = memoryStorage();
    const edited = { ...sampleGraph, revision: 7, nodes: sampleGraph.nodes.map((n, i) => (i === 0 ? { ...n, label: 'Mine' } : n)) };
    expect(saveGraph({ document: edited, linkedSessionId: 'session-abc' }, storage)).toBe(true);
    const loaded = loadSavedGraph(storage);
    expect(loaded?.linkedSessionId).toBe('session-abc');
    expect(loaded?.document.revision).toBe(7);
    expect(loaded?.document.nodes[0]?.label).toBe('Mine');
  });

  it('is ignored when missing, unreadable or invalid', () => {
    const storage = memoryStorage();
    expect(loadSavedGraph(storage)).toBeNull();
    storage.setItem(SAVED_GRAPH_KEY, '{not json');
    expect(loadSavedGraph(storage)).toBeNull();
    storage.setItem(SAVED_GRAPH_KEY, JSON.stringify({ document: { nodes: 'nope' } }));
    expect(loadSavedGraph(storage)).toBeNull();
    expect(loadSavedGraph(null)).toBeNull();
  });

  it('reports when storage refuses the write', () => {
    const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
    expect(saveGraph({ document: sampleGraph, linkedSessionId: null }, full)).toBe(false);
  });

  it('keeps one flowchart per DSH workspace', () => {
    const storage = memoryStorage();
    const shop = { ...sampleGraph, revision: 3 };
    const blog = { ...sampleGraph, revision: 9 };
    saveGraph({ document: shop, linkedSessionId: 'session-shop' }, storage, 'shop-1234');
    saveGraph({ document: blog, linkedSessionId: 'session-blog' }, storage, 'blog-5678');
    expect(loadWorkspaceGraph({ key: 'shop-1234', sessionIds: [] }, storage)?.document.revision).toBe(3);
    expect(loadWorkspaceGraph({ key: 'blog-5678', sessionIds: [] }, storage)?.linkedSessionId).toBe('session-blog');
    expect(loadWorkspaceGraph({ key: 'new-0000', sessionIds: [] }, storage)).toBeNull();
  });

  it('moves a graph saved before workspaces into its own workspace only', () => {
    const storage = memoryStorage();
    saveGraph({ document: { ...sampleGraph, revision: 5 }, linkedSessionId: 'session-shop' }, storage);
    // Another project's workspace doesn't get it.
    expect(loadWorkspaceGraph({ key: 'blog-5678', sessionIds: ['session-blog'] }, storage)).toBeNull();
    // The workspace that owns its session does, once.
    expect(loadWorkspaceGraph({ key: 'shop-1234', sessionIds: ['session-shop'] }, storage)?.document.revision).toBe(5);
    expect(storage.items.has(graphKey('shop-1234'))).toBe(true);
    expect(loadSavedGraph(storage)?.linkedSessionId).toBeNull();
    expect(loadWorkspaceGraph({ key: 'other-9999', sessionIds: ['session-shop'] }, storage)).toBeNull();
  });
});
