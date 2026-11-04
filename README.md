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
npm run build      # typecheck + bundle to dist/
```

## Two ways to build a chart

1. **By hand** in the left sidebar or on the canvas: add, rename, move, connect, delete.
2. **From a JSON file**: sidebar → *Import JSON…*. The file is checked with Zod
   (`src/graph/graphJson.ts`); if anything is wrong, nothing changes and the
   errors are listed. *Export JSON* saves the current chart in the same format.

```json
{
  "nodes": [
    { "id": "a", "label": "Start", "kind": "start", "category": "user" },
    { "id": "b", "label": "Valid?", "kind": "decision", "position": { "x": 0, "y": 150 } }
  ],
  "edges": [{ "source": "a", "target": "b", "sourceHandle": "bottom" }]
}
```

- `kind`: `start` | `end` | `decision`
- `category` (optional): `component` | `storage` | `external` | `user`
- `position` (optional): left out → laid out automatically
- edge `id`, `sourceHandle`, `targetHandle` (optional). Pins: start `bottom`;
  end `top`; decision `top`, `bottom`, `left`, `right`

## Where things live

```
src/
├── main.tsx              entry point (mounts <App/>), no logic
├── App.tsx               layout: sidebar + <ReactFlow> canvas
├── Sidebar.tsx           left panel: add, rename, move, connect, delete
├── FlowNodeView.tsx      node look: start / end / decision + category tag
├── PcbEdge.tsx           draws edges as circuit-board traces
├── styles.css
└── graph/                ← node logic goes here
    ├── types.ts          node kinds, categories, graph types
    ├── sampleGraph.ts    starter graph (3 connected nodes)
    ├── graphJson.ts      JSON import/export: Zod schema, validation, auto-layout
    ├── operations.ts     pure edit functions (add, rename, move, connect, remove)
    ├── pcbRouting.ts     PCB trace routing rules (45° bends, clearance, lanes)
    └── useFlowGraph.ts   graph state + handlers (drag, connect, …)
examples/
├── login-flow.json       valid chart to import (no positions: auto-laid out)
└── invalid-flow.json     shows the validation errors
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
- [~] 5. Graph + operation types with Zod validation (graph done; operations next)
- [ ] 6. Patches: `addNode`, `updateNode`, `deleteNode`, `addEdge`, `deleteEdge`; render from sample JSON
- [ ] 7. DeepSeek conversation → operations extractor
- [ ] 8. DSH plugin: listen to `session/event`, show the canvas in a sidebar tab
- [ ] 9. Test persistence, invalid patches, preserving manual edits

## Rules

Keep API keys in `.env` (ignored). Never commit credentials or conversation data.
