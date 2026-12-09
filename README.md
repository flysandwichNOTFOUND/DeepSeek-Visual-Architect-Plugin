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

### Reading DSH conversations

`tools/dsh_reader.py` reads the conversations DSH saves in
`~/.dsh/sessions` (or `DSH_HOME`) and turns each finished turn into a clean
transcript: only what you typed, the assistant's answers and short tool
results, plus message ids for `sourceMessageIds`. Needs Python 3.14+ (or
`pip install zstandard`). File format: `docs/dsh-session-format.md`.

```sh
python tools/dsh_reader.py --list          # sessions, newest first
python tools/dsh_reader.py --dump          # finished turns of the newest session
python tools/dsh_reader.py --watch         # print each new finished turn as it happens
```

### The backend: conversations → proposals

`tools/dsh_backend.py` watches the newest DSH session. When a turn finishes,
it sends the conversation to DeepSeek, turns the reply into a proposal and
writes `public/ai-output/latest.json`. The first proposal for a session is a
whole graph; later ones are changes to it. Turn on *Watch AI output* in the
app to see them.

Put your key in `.env` next to `package.json` (git-ignored):

```
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_MODEL=deepseek-flash                          # optional
DEEPSEEK_BASE_URL=https://api.deepseek.com/anthropic   # optional
```

```sh
python tools/dsh_backend.py                    # watch; Ctrl+C to stop
python tools/dsh_backend.py --once             # handle new turns once, then exit
python tools/dsh_backend.py --dry-run --once   # print the prompt; no API call, nothing written
python tools/dsh_backend.py --reset            # start over: next turn proposes a new graph
python -m unittest discover -s tools           # offline tests
```

The model only describes nodes, edges and changes. The backend assigns ids,
pins and positions, and checks the result against the same rules as the app
before writing. If the reply doesn't fit, it asks once more, and then gives up;
the raw reply is kept in `.dsh-backend/last-reply.txt`.

Limits for now: the backend remembers the graph it *proposed*, not the one in
the app. If you dismiss a proposal or edit the graph by hand, later changes may
not fit (the panel says so). Use `--reset` to start over with a whole graph.
Only one proposal waits at a time, so a newer one replaces an unread one.

Batch format: `{ "id", "baseRevision", "operations": [...] }` with operations
`add_node`, `update_node` (`id` + `patch`), `delete_node`, `add_edge`,
`update_edge`, `delete_edge`. See `examples/checkout-ai-batch.json`.

## Where things live

```
vite.config.ts            dev-server endpoint: per-workspace app-state.json for the DSH plugin
src/
├── main.tsx              entry point (mounts <App/>), no logic
├── App.tsx               layout: sidebar + <ReactFlow> canvas
├── Sidebar.tsx           left panel: add, edit, lock, connect, delete, JSON files
├── AiPanel.tsx           AI proposals + DSH plugin: sessions, on/off, update now, errors
├── ai/                   reads the AI output file; useDshBridge.ts talks to the DSH plugin, useWorkspaces.ts picks the workspace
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
    ├── savedGraph.ts     keeps the graph (and the DSH session it follows) in this browser
    ├── pcbRouting.ts     PCB trace routing rules (45° bends, clearance, loops)
    ├── contracts.test.ts focused examples + types-match-schemas checks
    ├── graphPatch.test.ts  patch engine tests
    └── examples.test.ts  keeps examples/ valid
tools/
├── dsh_backend.py        the backend: new turns → DeepSeek → proposal file
├── dsh_reader.py         reads DSH session files → finished turns as transcripts
├── test_dsh_backend.py   offline tests for the backend
└── mock_ai.py            mock AI backend: writes public/ai-output/latest.json
examples/
├── checkout-flow.json            document with a locked node
├── checkout-ai-batch.json        AI batch for it (revision 0 → 1)
├── checkout-ai-batch-locked.json AI batch refused: targets the locked node
├── login-flow.json, round-trip.json
└── invalid-flow.json             shows the validation errors
dsh-plugin/              the DSH plugin: same model as the session, no extra key (see its README)
docs/
├── dsh-architecture.md   DSH plugin research — needed from step 7 on
└── dsh-session-format.md DSH session file format, read by tools/dsh_reader.py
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
- [ ] 8. Python backend: DSH sessions → proposals in that file (`tools/dsh_backend.py`;
      built and tested offline, needs its own API key; now a dev tool, superseded by 9a)
- [ ] 9a. DSH Host plugin (`dsh-plugin/`): listens to `session/event`, asks the
      session's own model (no extra key), writes the proposal file. Works live in
      DSH 0.2.2-rc.1 (document + batch tested 2026-12-08)
- [ ] 9b. Show the canvas in a DSH sidebar tab instead of the separate app
- [x] 10. Test persistence, invalid patches, preserving manual edits
      (`dsh-plugin/test/plugin-check.js`, `src/ai/dshPlugin.contract.test.ts`,
      `src/graph/savedGraph.test.ts`; checked live 2026-12-08)
- [x] 11. App ↔ plugin channel: the app saves its graph in the browser and
      posts it (with per-session on/off and "update now") to
      `public/ai-output/app-state.json`; the plugin builds on it and reports
      status, errors and source message text in `status.json`
- [x] 12. Layout where branches merge (straight main line, no crossings in the
      sample flows), stopped turns, sub-agent reports and attached images
- [x] 13. One flowchart per DSH workspace: the plugin files each session under
      its workspace (`public/ai-output/<workspace>/`), the app has a workspace
      picker and keeps a separate flowchart for each
- [x] 14. Version tree in the sidebar: git-like history of each workspace's
      flowchart (`src/graph/versionTree.ts`). AI changes, loaded graphs and
      "Save version" each record a version (your edits since the last one are
      kept first); going back to an older version and changing it starts a
      branch. Kept in the browser, up to 150 versions per workspace

## Rules

Keep API keys in `.env` (ignored). Never commit credentials or conversation data.
