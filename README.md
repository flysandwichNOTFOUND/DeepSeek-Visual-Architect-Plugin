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
   saves the current one.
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

Batch format: `{ "id", "baseRevision", "operations": [...] }` with operations
`add_node`, `update_node` (`id` + `patch`), `delete_node`, `add_edge`,
`update_edge`, `delete_edge`. See `examples/checkout-ai-batch.json`.

## Where things live

```
src/
├── main.tsx              entry point (mounts <App/>), no logic
├── App.tsx               layout: sidebar + <ReactFlow> canvas
├── Sidebar.tsx           left panel: add, edit, lock, connect, delete, JSON files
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
    ├── applyBatch.ts     all-or-nothing batch rules (locks, revision, stale batches)
    ├── useGraphDocument.ts  app state: document + canvas view, routes every edit through applyBatch
    ├── flowAdapter.ts    document ↔ React Flow nodes/edges, pins per type
    ├── sampleGraph.ts    starter document
    ├── pcbRouting.ts     PCB trace routing rules (45° bends, clearance, loops)
    ├── contracts.test.ts focused examples + types-match-schemas checks
    └── examples.test.ts  keeps examples/ valid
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
- [ ] 7. DeepSeek conversation → operations extractor
- [ ] 8. DSH plugin: listen to `session/event`, show the canvas in a sidebar tab
- [ ] 9. Test persistence, invalid patches, preserving manual edits

## Rules

Keep API keys in `.env` (ignored). Never commit credentials or conversation data.
