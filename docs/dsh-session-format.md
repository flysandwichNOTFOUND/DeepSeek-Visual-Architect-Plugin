# DSH session file format (for the Python backend)

Mapped on November 17, 2026 from one real session written by DSH `0.2.1-rc.5`
(1 turn, 5 steps, 71 events). This is the input for roadmap step 8. No
conversation content is copied here, only field names and structure.

## Where the files are

```
~/.dsh/sessions/<workspace-key>/session-<uuid>/session.v4.jsonl.zstd
```

- `<workspace-key>` is the session's working directory with separators replaced,
  for example `--C-Users-<you>-Documents-deepseek-harness-default-workspace--`.
  Use the `cwd` field in the header line rather than decoding the folder name.
- `v4` matches `version: 4` in the header. Check this and stop with a clear
  message on any other version.
- `~/.dsh` can be moved with `DSH_HOME` (see `dsh-architecture.md`).

## Compression: many zstd frames, appended

The file is **a series of Zstandard frames joined end to end** (36 frame
markers in a 43 KB file). DSH appends a frame each time it saves. So:

- A standard decoder that reads concatenated frames returns the full JSONL
  (Node `zlib.zstdDecompressSync`, Python 3.14 `compression.zstd`, or
  `zstandard` with `read_across_frames=True`).
- While DSH is writing, the **last frame may be incomplete**. Decode frame by
  frame, keep everything that decodes, and retry the rest on the next poll.
- Decompressed, it is UTF-8 JSON, one object per line.

## Line shapes

Line 1 is the session header:

```json
{ "type": "session", "version": 4, "id": "session-<uuid>", "createdAt": 1794798401154,
  "cwd": "...", "isSeeded": false, "delegationDepth": 0, "agentPreset": "standard" }
```

Every other line is an event:

```json
{ "type": "<event type>", "seq": 8, "time": 1794798458018, "data": { ... } }
```

`seq` increases by one per event (starting at 0) and is the cursor for
"what have I already processed". `time` is Unix milliseconds.

## Events the backend needs

| type | `data` | Use |
| --- | --- | --- |
| `turn/start` | `{ turn }` | Start a new turn buffer |
| `user/message` | `{ id, role: "user", content: [blocks], source: { kind, ... } }` | Human prompt **only when `source.kind == "user"`** |
| `assistant/message` | `{ turn, step, message: { id, role, content: [blocks], source }, usage, stream }` | Model output; ignore `stream` (raw chunks) |
| `tool/call` | `{ turn, step, callId, name, arguments }` | `arguments` is a JSON **string** |
| `tool/result` | `{ turn, step, message: { id, role: "tool", toolCallId, content, isError }, meta }` | Tool output, linked by `toolCallId` |
| `turn/end` | `{ turn, reason: { kind } }` | Turn finished; `kind` seen: `completed`. Only build a proposal after this |
| `session/title` | `{ title, messageSeqs, source }` | Nice label for the proposal summary (it may be updated later in the turn) |

### `user/message` is not always the user

In one turn there were four `user/message` events; only the first was typed by
a person. The others are context DSH injects, marked by `source.kind`:

| `source.kind` | What it is |
| --- | --- |
| `user` | The real prompt (also has `rpcId`, `clientTimeZone`) |
| `runtime-context` | Working directory, sandbox and approval policy, app URL |
| `skill-catalog` | List of available skills |
| `time-context` | Current time and time zone |

Keep `user`; drop the rest. Treat unknown kinds as synthetic.

### Content blocks

`content` is an array of blocks with a `type`:

- `text` → `{ type, text }`: what to feed the extractor.
- `reasoning` → `{ type, text }`: the model's thinking. Optional input; it is
  long and usually not worth sending.
- `tool-call` → `{ type, id, name, arguments }`: same information as `tool/call`.

In the sample, the final `assistant/message` of the turn held the answer
(`reasoning` + `text`); earlier steps had only `reasoning` + `tool-call`.

## Events to ignore

`permission/preset`, `sandbox/mode`, `approval/policy`, `agent/inbox/spliced`
(queued input, repeated later as `user/message`), `step/start`, `step/end`,
`system/message` (system prompt), `request/header`, `request/context`,
`session/title-llm-request`, `session-log-deepseek/delivery-accepted`,
`job/registered`, `job/settled`. Ignore any type you don't recognize too.

## For `sourceMessageIds`

Use the message `id` (UUID) from `user/message` and `assistant/message` data,
so each proposed node points at the messages it came from.

## Reading loop the backend can follow

1. Find session folders; for each, remember the last `seq` processed.
2. When the file's size or modified time changes, decode what is complete.
3. Collect events with `seq` above the cursor into per-turn buffers.
4. On `turn/end`, build the transcript (real user text, assistant `text`, tool
   call names, short tool results), send it to the extractor, write the
   proposal, and move the cursor to that `turn/end`'s `seq`.

## Not yet checked

Only one session with one completed turn was available. Still unseen:
`turn/end` reasons other than `completed` (cancelled, error), multi-turn
sessions, sub-agent sessions (`delegationDepth > 0`), seeded sessions
(`isSeeded: true`), and images or other non-text blocks.
