# dsh-live-flowchart

A prototype for turning DSH conversations into an editable, live flowchart.
The planned editor will combine React Flow, validated graph patches, and a
DeepSeek conversation extractor.

## Current status

Task 1 establishes the Git repository and TypeScript project foundation.
The application and DSH integration have not been implemented yet.

Repository: [DeepSeek-Visual-Architect-Plugin](https://github.com/flysandwichNOTFOUND/DeepSeek-Visual-Architect-Plugin).
The package name remains `dsh-live-flowchart`.

## Getting started

Prerequisites: Node.js 22 or newer, npm, and Git.

```sh
npm ci
npm run typecheck
```

`src/index.ts` is a placeholder entry point. TypeScript checks source files
without producing build output. A browser development server will be added with
the React Flow sandbox.

## Roadmap

- [x] Initialize the local repository, README, TypeScript config, and .gitignore.
- [x] Create the GitHub repository for `dsh-live-flowchart`.
- [ ] Inspect DSH configuration, session events, and client extension points.
- [ ] Build a React Flow sandbox with three connected, draggable nodes.
- [ ] Support adding, deleting, renaming, moving, and connecting nodes.
- [ ] Define graph and operation interfaces with Zod validation.
- [ ] Implement addNode, updateNode, deleteNode, addEdge, and deleteEdge patches.
- [ ] Render changes from a sample JSON patch.
- [ ] Prototype a DeepSeek conversation-to-operations extractor.
- [ ] Initialize a DSH plugin and observe a suitable session event.
- [ ] Test persistence, invalid patches, and preservation of manual edits.

## Integration notes

DSH's plugin API and event contracts must be verified during task 2 before
implementing the integration. Keep API keys in an ignored `.env` file; never
commit credentials or private conversation data.
