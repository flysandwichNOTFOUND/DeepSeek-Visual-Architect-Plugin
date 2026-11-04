# DSH architecture inspection

Inspected installed `@deepseek-ai/dsh` version `0.2.1-rc.5` on November 3, 2026.
This is static inspection plus a successful configuration dump, not a running
plugin or browser integration test.

## Configuration dump

Executed the installed entry point directly, avoiding npx version resolution:

```powershell
node 'C:/Users/frank/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh/lib/bin.js' web --dump-config
```

The dump exited successfully and produced 49,789 bytes of composed YAML. It does
not boot the application, but preparation writes the generated profile
`~/.dsh/profiles/web/cordis.yml`. The first sandboxed attempt failed on that
write; the authorized retry succeeded. No compatibility exemptions were added.
The raw dump stays outside the repository at the parent workspace's
`.dsh-config.local.yaml`; it includes user configuration and must not be committed.

The YAML contains `!!js` expressions. These describe configuration expressions,
not resolved runtime values. Inspect them as data rather than executing them.

## Verified composition

| Component | Observed configuration or role |
| --- | --- |
| `dsh-base` plus `dsh-web-app` | Layered plugin composition with user profile patches; dump comments identify layer provenance |
| `dsh-session` | Event-sourced session service |
| `dsh-session-persistence-jsonl` | Root expression `dshHomePath('sessions')` |
| `dsh-session-query-sqlite` | `path: ':memory:'`, `openAt: never`; do not assume an active durable query database |
| `dsh-storage-json` | Root expression `dshHomePath('storages')` |
| `dsh-storage-domain` | JSON backend selected |
| `dsh-session-projection` and projection cache | Session read projections and cached state |
| `dsh-host-webserver` | Host expression falls back to `127.0.0.1`; port expression falls back to `3080`; gzip enabled |
| `dsh-client-connection` | Browser/Host transport and trusted-host configuration |
| `dsh-client-modules` and `dsh-client-hmr` | Browser module registration and reload infrastructure |
| `dsh-api-session-controller` | Session API controller |
| `dsh-client-ui-session`, layout, renderer, sidebars | Browser session context and UI composition |

The home-path resolver uses an explicit configured home, then `DSH_HOME`, then
`~/.dsh`. Thus the expressions normally point to `~/.dsh/sessions` and
`~/.dsh/storages`, but the dump alone does not evaluate them. JSONL persistence
defaults to Zstandard compression according to its installed README; no explicit
compression override was present on that row.

The CLI skipped `@michengai/dsh-skills-manager@1.2.8`: its declared DSH dependency
ranges exclude this runtime. This warning did not prevent the dump from succeeding.
Rows in the dump describe composed configuration, not proof that every plugin
would initialize successfully at runtime.

## Session event seam

`dsh-session/lib/types/index.d.ts` augments Cordis `Events` with:

| Event | Signature and meaning |
| --- | --- |
| `session/created` | `(session)`; publication announcement |
| `session/disposed` | `(session)`; removal from the live store |
| `session/event` | `(session, event)`; post-commit append notification, fire-and-forget, observer failures contained |
| `session/flush` | `(session)`; awaited parallel durability checkpoint |

`lib/types/types.d.ts` defines `turn/start` with `{ turn }`, `turn/end` with
`{ turn, reason }`, `step/start` and `step/end` with `{ turn, step }`, and
`user/message` with a `UserMessage` payload. User messages can include synthetic
input, so an extractor must inspect message source rather than treating every
user-role message as a human prompt.

Candidate design: subscribe to `session/event` in the Host plugin and schedule
extraction on `turn/end`, handling its reason explicitly. Keep extraction work
off the synchronous observer path. A turn-end notification is not a persistence
flush. Seed/replayed events do not publish through this feed, so initial load and
reconnect require a separate history/projection path. Several synchronous history
reads are deprecated in this build; select the supported asynchronous read seam
before implementing replay. This design has not been runtime-tested.

## Client extension points

- Installed Web patch comments identify package `dsh.client` metadata as the
  browser roster scanned by `dsh-client-modules` into `window.__DSH_BOOT__`.
  Host and browser halves are separate. Browser bundles are registered through
  `window.__ModuleLoader__.load`; follow the installed package build convention
  rather than assuming a standalone Vite bundle can be loaded unchanged.
- The right-sidebar package exposes `ctx.sidebarRight`, `ctx.sidebarRightTabs`,
  and per-session docking surfaces. Its README documents extension seats and
  tab types. This is a promising home for a flowchart tab.
- Existing sidebar code uses `ctx.slots.inject` and `ctx.slots.register`, with
  seats including `sidebar.right.pane.tab` and
  `conversation.session.header.corner`. Exact tab registration types still need
  inspection before writing the skeleton.
- `dsh-client-ui-session` supplies Session binding hooks and `SessionProvider`.
  It adapts Controller state rather than owning history or transport.
- Sidebar layout is persisted per session in browser localStorage; providers
  restore their own content. This does not automatically save graph data.
- The dynamic `dsh-cordis-client-runner` is a separate, restricted execution
  path: plain JavaScript, no JSX/TypeScript/imports, declared injected services,
  and process-local definitions not automatically restored after page refresh.
  An installed client module is the candidate for the React Flow editor.

## Evidence and remaining checks

All package paths below are relative to the installed
`node_modules/@deepseek-ai` directory supplied for this inspection:

- `dsh/README.md`, `dsh/lib/bin.js`: dump command and profile behavior.
- `dsh-web-app/cordis.patch.yml`, `dsh-web-app/README.md`: Web composition.
- `dsh-session/lib/types/index.d.ts`, `lib/types/types.d.ts`: event contracts.
- `dsh-session-persistence-jsonl/README.md`: persistence defaults and semantics.
- `dsh-home-paths/lib/index.js`: home resolution.
- `dsh-client-modules/README.md`: Host/browser module loading.
- `dsh-client-ui-sidebar-right/README.md`, `lib/client.js`: sidebar extension seats.
- `dsh-client-ui-session/README.md`: session binding hooks.
- `dsh-cordis-client-runner/README.md`: dynamic runner constraints.

Before task 9: verify the exact installed-plugin manifest/build format, compatible
dependency declarations, tab registration API, asynchronous history reads, and
authenticated graph transport/storage contract. Confirm initialization and real
event delivery with a minimal plugin at that stage. No plugin was installed,
no app was booted, and no model request was made during this inspection.
