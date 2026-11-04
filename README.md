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

## Where things live

```
src/
├── main.tsx              entry point (mounts <App/>), no logic
├── App.tsx               layout: sidebar + <ReactFlow> canvas
├── Sidebar.tsx           left panel: add, rename, move, connect, delete
├── PcbEdge.tsx           draws edges as circuit-board traces
├── styles.css
└── graph/                ← node logic goes here
    ├── types.ts          FlowNode, FlowEdge, FlowGraph types
    ├── sampleGraph.ts    starter graph (3 connected nodes)
    ├── operations.ts     pure edit functions (add, rename, move, connect, remove)
    ├── pcbRouting.ts     PCB trace routing rules (45° bends, clearance, lanes)
    └── useFlowGraph.ts   graph state + handlers (drag, connect, …)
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
- [ ] 5. Graph + operation types with Zod validation
- [ ] 6. Patches: `addNode`, `updateNode`, `deleteNode`, `addEdge`, `deleteEdge`; render from sample JSON
- [ ] 7. DeepSeek conversation → operations extractor
- [ ] 8. DSH plugin: listen to `session/event`, show the canvas in a sidebar tab
- [ ] 9. Test persistence, invalid patches, preserving manual edits

## Rules

Keep API keys in `.env` (ignored). Never commit credentials or conversation data.
