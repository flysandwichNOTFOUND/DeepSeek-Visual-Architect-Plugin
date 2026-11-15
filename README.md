# dsh-live-flowchart

Turns DSH (DeepSeek) conversations into a live, editable flowchart.
Built with React Flow, TypeScript and Vite.

Repo: [DeepSeek-Visual-Architect-Plugin](https://github.com/flysandwichNOTFOUND/DeepSeek-Visual-Architect-Plugin)

## Run it

Needs Node.js 22+.

On Windows, double-click `launcher.bat`. It installs packages on first run,
starts the app and opens it in your browser.

```sh
npm ci
npm run dev        # local canvas
npm run typecheck
npm test           # graph contract tests (Vitest)
npm run build      # typecheck + bundle to dist/
```

## How the graph works

The **graph document** (`src/graph/index.ts`) is the single source of truth.
Every change, wherever it comes from, is a batch of operations applied with
`applyBatch`: it is validated as a whole, all or nothing, and bumps the
`revision` by one.

Three ways to change it:

1. **By hand** in the sidebar or on the canvas: add, edit (label, type,
   description, position, lock), connect, delete (button, Delete or Backspace).
   Each finished edit is one user batch. Text fields commit on Enter or when
   they lose focus.
2. **Import document…**: loads a whole saved document (validated first; on any
   error nothing changes and the problems are listed). *Export document*
   saves the current one. Files saved by the old version (start/end/category)
   are converted automatically (`src/graph/importGraph.ts`).
3. **Apply AI batch…**: applies a batch file as the AI would. It must be based on
   the current `revision`, and can't touch locked elements.

Document format (`schemaVersion` is the file format, `revision` the edit count):

```json
{
  "schemaVersion": 1,
  "id": "order-flow",
  "revision": 0,
  "nodes": [
    { "id": "stock", "type": "decision", "label": "In stock?", "position": { "x": 0, "y": 0 } },
    { "id": "ship", "type": "process", "label": "Ship", "position": { "x": 0, "y": 150 },
      "description": "Optional", "origin": "user", "locked": false, "sourceMessageIds": [] }
  ],
  "edges": [
    { "id": "e1", "source": "stock", "target": "ship", "label": "Yes", "sourceHandle": "bottom" }
  ]
}
```

- node `type`: `process` | `decision` | `input` | `output` | `note`
- `origin` (default `user`), `locked` (default `false`), `sourceMessageIds` (default `[]`)
- pins (`sourceHandle` / `targetHandle`): input `bottom`; output `top`;
  process and note `top`, `bottom`; decision `top`, `bottom`, `left`, `right`

## AI output (contract for the Python backend)

The backend hands proposals to the app through one file:
**`public/ai-output/latest.json`** (git-ignored; Vite serves it at
`/ai-output/latest.json`). With *Watch AI output* on (sidebar, saved per
browser), the app checks it every 3 seconds. Each new proposal appears in the
**AI proposals** panel with a plain-English list of changes and a dry run;
nothing is applied until you click **Apply** (runs as the AI: locks respected).

```json
{
  "schemaVersion": 1,
  "id": "proposal-3eb36395",          // unique per proposal; each is shown once
  "createdAt": "2026-11-09T17:29:50+00:00",
  "summary": "Add an error path for invalid input",
  "kind": "batch",                     // or "document" with a "document": {...}
  "batch": { "id": "batch-1", "baseRevision": 0, "operations": [ ... ] }
}
```

- `kind: "batch"` changes the current graph; `kind: "document"` proposes a whole
  new graph (replaces it, after a warning).
- Contract and validation: `src/graph/aiOutput.schema.ts`. Samples:
  `examples/ai-output-batch.json`, `examples/ai-output-document.json`.
- Write the file atomically (temp file, then rename) so the app never reads half of it.
- The backend can't see the app's revision yet. If `baseRevision` is old but the
  changes still fit, the panel offers **Apply to current graph**.

Try it with the mock backend (Python 3, standard library only):

```sh
python tools/mock_ai.py                                   # propose changes to the starter graph
python tools/mock_ai.py --document examples/checkout-flow.json   # propose a whole graph
python tools/mock_ai.py --invalid                         # see how errors are shown
python tools/mock_ai.py --clear                           # remove the file
```

Batch format: `{ "id", "baseRevision", "operations": [...] }` with operations
`add_node`, `update_node` (`id` + `patch`), `delete_node`, `add_edge`,
`update_edge`, `delete_edge`. See `examples/checkout-ai-batch.json`.

## Where things live

```
src/
├── main.tsx              entry point (mounts <App/>), no logic
├── App.tsx               layout: sidebar + <ReactFlow> canvas
├── Sidebar.tsx           left panel: add, edit, lock, connect, delete, JSON files
├── AiPanel.tsx           AI proposals: watch toggle, preview, apply / dismiss
├── ai/                   reads the AI output file (fetch, polling, descriptions)
├── FlowNodeView.tsx      node look: type tag, AI / lock badges
├── PcbEdge.tsx           draws edges as circuit-board traces, with labels
├── styles.css
└── graph/
    ├── index.ts          graph document contracts (re-exports the files below)
    ├── node.schema.ts    GraphNode + Zod schema
    ├── edge.schema.ts    GraphEdge + Zod schema
    ├── operation.schema.ts  add/update/delete operations, patches, batches
    ├── graph.schema.ts   GraphDocument + Zod schema
    ├── validateGraph.ts  unique ids, edge endpoints exist (cycles allowed)
    ├── graphPatch.ts     patch engine: applyOperation, atomic applyBatch, error codes
    ├── aiOutput.schema.ts  AI output file contract (batch or document proposal)
    ├── useGraphDocument.ts  app state: document + canvas view, routes every edit through applyBatch
    ├── flowAdapter.ts    document ↔ React Flow nodes/edges, pins per type
    ├── sampleGraph.ts    starter document
    ├── pcbRouting.ts     PCB trace routing rules (45° bends, clearance, loops)
    ├── contracts.test.ts focused examples + types-match-schemas checks
    ├── graphPatch.test.ts  patch engine tests
    └── examples.test.ts  keeps examples/ valid
tools/
└── mock_ai.py            mock AI backend: writes public/ai-output/latest.json
examples/
├── checkout-flow.json            document with a locked node
├── checkout-ai-batch.json        AI batch for it (revision 0 → 1)
├── checkout-ai-batch-locked.json AI batch refused: targets the locked node
├── login-flow.json, round-trip.json
└── invalid-flow.json             shows the validation errors
docs/
└── dsh-architecture.md   DSH plugin research — needed from step 7 on
```

Rule of thumb: graph logic lives in `src/graph/` as plain functions and
hooks; `App.tsx` only renders.

## Roadmap

- [x] 1. Project setup, GitHub repo
- [x] 2. Inspect DSH config, session events, extension points → `docs/`
- [x] 3. Canvas with three connected, draggable nodes
- [x] 4. Add, delete, rename and connect nodes
- [x] 5. Graph + operation types with Zod validation (`src/graph/index.ts`)
- [x] 6. Operations applied as batches; UI renders from the graph document
- [x] 7. Connect mock AI output: Python writes `public/ai-output/latest.json`, the app watches, previews, applies
- [ ] 8. Python backend: scrape data → proposals in that file (replace `tools/mock_ai.py`)
- [ ] 9. DSH plugin: listen to `session/event`, show the canvas in a sidebar tab
- [ ] 10. Test persistence, invalid patches, preserving manual edits

## Rules

Keep API keys in `.env` (ignored). Never commit credentials or conversation data.
