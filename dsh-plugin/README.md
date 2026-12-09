# dsh-live-flowchart (DSH plugin)

Turns each DSH conversation into a flowchart while you chat. When a turn
finishes, the plugin asks **the model your session already uses** (same
provider, model and sign-in) what the flowchart should look like, and writes a
proposal the flowchart app shows in its *AI proposals* panel. Nothing changes
until you click **Apply**.

No extra API key is needed. Each flowchart update is one extra, small model
request on your own DeepSeek quota: only the new turn and a short summary of
the graph are sent, with the lowest reasoning effort and a capped reply.

## Status

Prototype. Checked on DSH `0.2.2-rc.1`:

- loads in a real DSH profile, gets the model service (`ctx.llm`) and can
  record its requests in the session log;
- the whole turn → request → proposal path is tested with a fake DSH
  (`npm test`), and its proposals pass the app's own contract checks
  (`src/ai/dshPlugin.contract.test.ts`).

- live test on 2026-12-08 (`deepseek-flash`, reasoning `off`): turn 1 gave a
  15-node document, turn 2 a 15-change batch (lockout 3 → 5, a 2FA branch);
  both applied cleanly in the app, first try, and both requests are recorded
  in the session log.
- live test of the app channel, same day: a new session gave a 10-node
  document; the user locked "Revoke sessions"; turn 2 asked to drop that step
  and add a rate limit. The batch was built on the app's revision 1, the
  locked step was left alone (said so in the summary), the rest applied.

- live test of stopped turns, same day: a turn stopped mid-answer cost no
  request and showed as "1 waiting"; the next turn sent both, the first marked
  "stopped early: stopped by the user".

Layout:
- Every step goes below all its parents. Loop-back edges are ignored, and
  between steps already on screen, an edge drawn upward always counts as a
  loop-back, so an existing flow is never turned upside down.
- A new step goes under its deepest parent (to the side for a decision's
  left / right branch). Where branches merge, the main line stays straight
  and the other branch joins from the side.
- New steps in a row keep the order of what they hang from, so sibling
  branches don't swap sides and cross.
- A decision's new branches take the pin facing their target. A branch that
  skips several rows down (e.g. "No" straight to the end) leaves from the
  side with fewer steps in the way.
- Notes sit to the right of the step they comment on.
- When a change inserts steps, the AI's own unlocked steps further down move
  down with it, sent as `position` patches. Steps a person added or locked
  never move.
- Checked by `test/layout-samples.js` (no crossings, no edges through steps).
  Loop-back edges can still cross a note's short connector.

Turns, sub-agents and pictures:
- A turn that was stopped, failed, or never finished (DSH stopped mid-turn)
  doesn't trigger a request. It waits and goes along with the next finished
  turn, marked "stopped early" so the model knows the answer may be partial.
- A sub-agent's final report (and messages it relays) is included, up to
  `subagentChars`. The sub-agent's own session is still skipped.
- Images and files the user attaches show as `[image attached: name]` /
  `[file attached]`. The flowchart model doesn't see the picture itself.

## How it works

1. Listens to `session/event` and collects each turn: what you typed (not the
   context DSH injects), the assistant's answers, tool names and short results.
2. On `turn/end`, outside the event listener, takes the session's current
   route from `session.requestContext()`.
3. Calls `ctx.llm.prepareCall(...)` with the least reasoning effort and
   `maxOutputTokens`, then `call.stream(...)` with purpose `dsh-live-flowchart`.
   The exact request is recorded as a `plugin:dsh-live-flowchart/llm-request`
   record, like DSH's title generator records its own.
4. Turns the reply into a proposal (`lib/flowchart.js`: ids, pins, layout,
   validation; one retry if the reply doesn't fit) and writes it atomically to
   the session's workspace folder. The proposed graph is recorded as
   `plugin:dsh-live-flowchart/proposal`.

First proposal per session: a whole graph. After that: changes to it.

## One flowchart per workspace

A DSH workspace is one project folder, and it can hold many conversations,
running at the same time. Each session belongs to the workspace it was started
in (its `cwd`; DSH only files a session under the workspace with that path).
Every workspace gets its own folder under `outputDir`, named after the folder
plus a short hash of its path (e.g. `default-workspace-1a2b3c4d`), so a
flowchart only ever takes content from its own workspace:

- proposals, status, message snippets and the app's graph are all per workspace;
- the graph the plugin builds on comes only from that workspace's `app-state.json`;
- "Update now" for a session is ignored if it arrives through another
  workspace's file.

Within one workspace every session still has its own history (100 turns), its
own pending turns and its own on/off switch.

## Talking to the app

| File | Written by | Holds |
| --- | --- | --- |
| `workspaces.json` | plugin | the workspaces seen: folder name, title (from DSH), path, last activity, their session ids |
| `<workspace>/latest.json` | plugin | the newest proposal, with `sessionId` and `sessionTitle` |
| `<workspace>/status.json` | plugin | that workspace's sessions, on/off, state, last error, route, message snippets (rewritten at least every 15 s) |
| `<workspace>/app-state.json` | app (via the dev server) | the graph as the user has it, the session it follows, on/off switches, "update now" |

In the app, pick the workspace at the top of the DSH section; each workspace
keeps its own flowchart in the browser. A graph saved before workspaces existed
moves into the workspace its session belongs to.

What the plugin builds on, per turn:

- **The app follows this session** → the app's graph and revision, so manual
  edits are kept and dismissed proposals are forgotten. Only the new turns are sent.
- **The app shows something else** → a whole new graph from the conversation
  seen since DSH started. Applying it makes the app follow this session.
- **No `app-state.json`** (app not running) → the graph the plugin proposed last.

Items the user made or locked are marked `(keep)` in the prompt. If the model
still tries to change or delete them, those operations are dropped, not
applied, and the summary says how many were left alone.

Large graphs are summarised in steps to fit `maxGraphChars`: descriptions go
first, then edge ids, then everything but the ids.

In the app, each session has **Update on each turn** (off: turns wait) and
**Update now** (sends the waiting turns, or rebuilds the whole graph when none
wait). Failures (model errors, replies rejected twice, cut-off replies) show
under the session, not only on stderr.

## Try it (dev profile)

A separate profile keeps your normal `web` profile untouched. This repo's
author has one at `~/.dsh/profiles/flowchart-dev`: a copy of `web`, plus

- `package.json`: `"dsh-live-flowchart": "link:<path to this folder>"` in
  `dependencies`, and `"dsh-live-flowchart"` added to `dsh.profile.bundles`;
- `node_modules/dsh-live-flowchart`: a link to this folder (what pnpm would make);
- `cordis.patch.yml`: the `outputDir` override below.

With pnpm installed, `dsh plugin --profile flowchart-dev add <path to this folder>`
does the first two steps.

```yaml
- id: dsh-live-flowchart
  config:
    outputDir: 'C:/path/to/DeepSeek-Visual-Architect-Plugin/public/ai-output'
```

Then start DSH with that profile and the flowchart app side by side:

```sh
dsh --profile flowchart-dev      # stderr shows "[dsh-live-flowchart] ready; ..."
npm run dev                      # in the app folder; turn on "Watch AI output"
```

Chat as usual. After each reply, a proposal appears in the app.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `outputDir` | `~/.dsh/flowchart` | Folder shared with the app; one subfolder per workspace |
| `outputFile` | (unset) | Older setting: its folder is used as `outputDir` |
| `provider`, `model` | (each session's own) | A separate, e.g. cheaper, route just for flowcharts; set both |
| `maxGraphChars` | `8000` | Graph summary characters per request |
| `enabledByDefault` | `true` | Whether sessions start switched on |
| `pollMs` | `1000` | How often `app-state.json` is read |
| `maxInputChars` | `20000` | Conversation characters per request (oldest turns dropped first) |
| `maxOutputTokens` | `4000` | Reply cap per request |
| `timeoutMs` | `120000` | Deadline per request |
| `toolResultChars` | `300` | Characters kept from each tool result |
| `subagentChars` | `1500` | Characters kept from each sub-agent report |
| `topLevelOnly` | `true` | Skip sub-agent sessions |

## Limits

- The proposal reaches the app through a file. A sidebar tab inside DSH
  (roadmap step 9) will replace that.
- The plugin only knows turns since DSH started. The graph itself survives
  (the app saves it), but "Update now" can only rebuild from turns this DSH
  run saw, and source text for older messages comes from the app's own cache.
- A user's rename of an AI step doesn't protect it: the model sees the new
  wording and usually keeps it, but lock the step to be sure.
- `app-state.json` needs the app's dev server (`npm run dev`); a static build
  can't write it, and the panel says so.
- DSH URLs have no link to a single message, so a node shows its source
  messages' text in the app instead of jumping to them.
- Only one proposal waits at a time; a newer one replaces an unread one.
- DSH exited once with code 4 during testing (2026-11-18). Windows' event log
  shows the user being logged off and the PC going to sleep at that moment,
  while DSH sat idle: the OS ended it, not DSH or the plugin. Keep the PC
  awake while DSH should keep running.
- `peerDependencies` pins DSH `>=0.2.2-rc.1 <0.3.0`; DSH refuses to load it
  outside that range.

## Files

```
lib/index.js        the Host plugin (events, model call, file output)
lib/flowchart.js    prompt, reply parsing, graph building, layout, checks
lib/flowchart.d.ts  types for the app's contract test
lib/workspace.js    workspace folder names (one folder per DSH workspace)
cordis.patch.yml    bundle patch: inserts the plugin
test/plugin-check.js  node --test with a fake DSH
```
