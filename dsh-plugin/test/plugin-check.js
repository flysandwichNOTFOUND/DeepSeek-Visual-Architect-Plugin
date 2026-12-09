// Runs the plugin against a fake DSH context: session events in, a canned
// model reply streamed back, proposal file out. No DSH install, no API calls.
//   node --test test/plugin-check.js

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../lib/index.js'
import { describeGraph, makeProposal, parseReply } from '../lib/flowchart.js'
import { workspaceKey } from '../lib/workspace.js'
import { SAMPLES, crossings, overlaps } from './layout-samples.js'

const FIRST_REPLY = `{"summary": "Check whether the web app runs",
 "nodes": [
   {"id": "ask", "type": "input", "label": "Is it running?"},
   {"id": "check", "type": "process", "label": "Check port 3080"},
   {"id": "listening", "type": "decision", "label": "Port listening?"},
   {"id": "yes", "type": "output", "label": "Report: running"},
   {"id": "no", "type": "output", "label": "Report: not running"}
 ],
 "edges": [
   {"source": "ask", "target": "check"},
   {"source": "check", "target": "listening"},
   {"source": "listening", "target": "yes", "label": "Yes"},
   {"source": "listening", "target": "no", "label": "No"}
 ]}`

const SECOND_REPLY = `{"summary": "Add a restart step", "operations": [
 {"op": "add_node", "id": "restart", "type": "process", "label": "Restart the app"},
 {"op": "add_edge", "source": "restart", "target": "check", "label": "Retry"},
 {"op": "update_node", "id": "no", "label": "Report: down"}]}`

function fakeDsh(replies) {
  const listeners = {}
  const calls = []
  const ctx = {
    logger: { warn() {}, info() {} },
    on(name, fn) { listeners[name] = fn },
    llm: {
      async prepareCall(config, signal, configure) {
        const controls = configure({ ...config }, { reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } })
        return {
          config: controls,
          async *stream(options) {
            calls.push({ controls, options })
            const text = typeof replies === 'function' ? replies(options) : replies.shift()
            yield { type: 'block-start', index: 0, blockType: 'text' }
            for (let i = 0; i < text.length; i += 50) yield { type: 'text-delta', index: 0, text: text.slice(i, i + 50) }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
  }
  const session = {
    id: 'session-0000abcd-test',
    header: { delegationDepth: 0 },
    requestContext: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
  }
  let seq = 0
  const emitFor = (target, type, data) => listeners['session/event'](target, { type, seq: seq++, time: Date.now(), data })
  const emit = (type, data) => emitFor(session, type, data)
  const dispose = () => listeners.dispose?.()
  return { ctx, emit, emitFor, calls, session, dispose }
}

function turn(emit, n, userText, answer) {
  emit('turn/start', { turn: n })
  emit('user/message', { id: `u${n}`, role: 'user', content: [{ type: 'text', text: userText }], source: { kind: 'user' } })
  emit('user/message', { id: `ctx${n}`, role: 'user', content: [{ type: 'text', text: 'SECRET-CONTEXT' }], source: { kind: 'runtime-context' } })
  emit('tool/call', { turn: n, step: 1, callId: `c${n}`, name: 'pwsh', arguments: '{}' })
  emit('tool/result', { turn: n, step: 1, message: { role: 'tool', toolCallId: `c${n}`, content: [{ type: 'text', text: 'LISTENING' }], isError: false } })
  emit('assistant/message', { turn: n, step: 1, message: { id: `a${n}`, role: 'assistant', content: [{ type: 'reasoning', text: 'THINKING' }, { type: 'text', text: answer }] } })
  emit('turn/end', { turn: n, reason: { kind: 'completed' } })
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

test('first turn proposes a document, the next one a batch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flowchart-'))
  const outputFile = join(dir, 'no-workspace', 'latest.json')
  try {
    const { ctx, emit, calls } = fakeDsh([FIRST_REPLY, SECOND_REPLY])
    apply(ctx, { outputDir: dir })

    turn(emit, 1, 'check if running', 'Yes, it is up on port 3080.')
    await settle()
    const first = JSON.parse(await readFile(outputFile, 'utf8'))
    assert.equal(first.kind, 'document')
    assert.equal(first.document.nodes.length, 5)
    assert.deepEqual(first.document.nodes[0].sourceMessageIds, ['u1', 'a1'])

    // The request used the session's own route, least reasoning, our purpose.
    assert.equal(calls[0].options.provider, 'deepseek-official')
    assert.equal(calls[0].options.model, 'deepseek-flash')
    assert.equal(calls[0].options.reasoningEffort, 'off')
    assert.equal(calls[0].options.purpose, 'dsh-live-flowchart')
    const prompt = calls[0].options.messages[0].content[0].text
    assert.match(prompt, /check if running/)
    assert.match(prompt, /\[tool pwsh\] LISTENING/)
    assert.doesNotMatch(prompt, /SECRET-CONTEXT|THINKING/)

    turn(emit, 2, 'and if it is down?', 'Restart it, then check again.')
    await settle()
    const second = JSON.parse(await readFile(outputFile, 'utf8'))
    assert.equal(second.kind, 'batch')
    assert.equal(second.batch.baseRevision, 0)
    assert.deepEqual(second.batch.operations.map((o) => o.type), ['update_node', 'add_node', 'add_edge'])
    const prompt2 = calls[1].options.messages[0].content[0].text
    assert.match(prompt2, /listening \[decision\] Port listening\?/)
    assert.doesNotMatch(prompt2, /check if running/) // only the new turn is sent
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a bad reply is retried once with the problem explained', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flowchart-'))
  const outputFile = join(dir, 'no-workspace', 'latest.json')
  try {
    const { ctx, emit, calls } = fakeDsh(['sorry, no json', FIRST_REPLY])
    apply(ctx, { outputDir: dir })
    turn(emit, 1, 'check if running', 'It is up.')
    await settle()
    assert.equal(calls.length, 2)
    assert.match(calls[1].options.messages[0].content[0].text, /previous reply was rejected: no JSON object/)
    assert.equal(JSON.parse(await readFile(outputFile, 'utf8')).kind, 'document')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('sub-agent sessions and turns without text are ignored', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flowchart-'))
  const { ctx, emit, calls, session, dispose } = fakeDsh([FIRST_REPLY])
  apply(ctx, { outputFile: join(dir, 'latest.json') })
  session.header.delegationDepth = 1
  turn(emit, 1, 'check', 'ok')
  session.header.delegationDepth = 0
  emit('turn/start', { turn: 2 })
  emit('turn/end', { turn: 2, reason: { kind: 'cancelled' } })
  await settle()
  assert.equal(calls.length, 0)
  dispose()
  await rm(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------- layout

const LOGIN = `{"nodes": [
  {"id": "start", "type": "input", "label": "Credentials"},
  {"id": "verify", "type": "decision", "label": "Password valid?"},
  {"id": "success", "type": "output", "label": "Login success"},
  {"id": "increment", "type": "process", "label": "Count failure"},
  {"id": "threshold", "type": "decision", "label": "Attempts >= 3?"},
  {"id": "lock", "type": "output", "label": "Lock account"}],
 "edges": [
  {"source": "start", "target": "verify"},
  {"source": "verify", "target": "success", "label": "Yes"},
  {"source": "verify", "target": "increment", "label": "No"},
  {"source": "increment", "target": "threshold"},
  {"source": "threshold", "target": "lock", "label": "Yes"},
  {"source": "threshold", "target": "start", "label": "No, retry"}]}`

const INSERT_2FA = `{"operations": [
  {"op": "delete_edge", "source": "verify", "target": "success"},
  {"op": "add_node", "id": "challenge", "type": "process", "label": "Send 2FA code"},
  {"op": "add_node", "id": "code-ok", "type": "decision", "label": "Code valid?"},
  {"op": "add_edge", "source": "verify", "target": "challenge", "label": "Yes"},
  {"op": "add_edge", "source": "challenge", "target": "code-ok"},
  {"op": "add_edge", "source": "code-ok", "target": "success", "label": "Yes"},
  {"op": "add_edge", "source": "code-ok", "target": "increment", "label": "No"}]}`

const byId = (doc) => new Map(doc.nodes.map((n) => [n.id, n.position]))

function assertTidy(doc, loopEdges = []) {
  const pos = byId(doc)
  const notes = new Set(doc.nodes.filter((n) => n.type === 'note').map((n) => n.id))
  for (const e of doc.edges) {
    if (loopEdges.includes(`${e.source}->${e.target}`)) continue
    if (notes.has(e.source) || notes.has(e.target)) continue // notes sit beside their step
    assert.ok(pos.get(e.target).y > pos.get(e.source).y, `${e.source} -> ${e.target} should point down`)
  }
  const list = [...pos.entries()]
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const [a, p] = list[i]
      const [b, q] = list[j]
      assert.ok(Math.abs(p.x - q.x) >= 190 || Math.abs(p.y - q.y) >= 90, `${a} and ${b} overlap`)
    }
  }
}

test('a whole graph flows top-down, ignoring the retry loop', () => {
  const { graph } = makeProposal(parseReply(LOGIN), null, 's', [])
  assertTidy(graph, ['threshold->start'])
  const pos = byId(graph)
  assert.equal(pos.get('start').y, 0) // the loop back to start didn't push it down
  // A decision's branches go to different sides.
  assert.notEqual(pos.get('success').x, pos.get('increment').x)
})

test('inserted steps push the rest of the flow down', () => {
  const first = makeProposal(parseReply(LOGIN), null, 's', [])
  const before = byId(first.graph)
  const { proposal, graph } = makeProposal(parseReply(INSERT_2FA), first.graph, 's', [])
  assertTidy(graph, ['threshold->start'])
  const after = byId(graph)
  assert.ok(after.get('success').y > after.get('code-ok').y)
  assert.equal(after.get('success').x, before.get('success').x) // moved straight down
  assert.equal(after.get('start').y, before.get('start').y) // nothing above the change moves
  // The app gets the moves as position patches.
  const moves = proposal.batch.operations.filter((o) => o.type === 'update_node' && o.patch.position)
  assert.ok(moves.some((o) => o.id === 'success'))
  for (const o of moves) assert.deepEqual(o.patch.position, after.get(o.id))
})

test("nodes a person added or locked don't move", () => {
  const first = makeProposal(parseReply(LOGIN), null, 's', [])
  const graph = JSON.parse(JSON.stringify(first.graph))
  graph.nodes.find((n) => n.id === 'success').origin = 'user'
  graph.nodes.find((n) => n.id === 'lock').locked = true
  const before = byId(graph)
  const { proposal, graph: next } = makeProposal(parseReply(INSERT_2FA), graph, 's', [])
  assert.deepEqual(byId(next).get('success'), before.get('success'))
  assert.deepEqual(byId(next).get('lock'), before.get('lock'))
  const ids = proposal.batch.operations.filter((o) => o.patch?.position).map((o) => o.id)
  assert.ok(!ids.includes('success') && !ids.includes('lock'))
})

test('flowchart logic rejects unknown nodes', () => {
  assert.throws(() => makeProposal(parseReply('{"nodes":[{"id":"a","type":"process","label":"A"}],"edges":[{"source":"a","target":"zz"}]}'), null, 's', []))
})

// ---------------------------------------------------------------- with the app
//
// The app posts its real graph to app-state.json; the plugin builds on that.

const SESSION = 'session-0000abcd-test'
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))
const exists = (file) => stat(file).then(() => true, () => false)

/** The graph from FIRST_REPLY as the user has it after their own edits. */
function editedGraph() {
  const doc = JSON.parse(JSON.stringify(makeProposal(parseReply(FIRST_REPLY), null, SESSION, ['u1', 'a1']).graph))
  doc.revision = 4 // the user made a few changes since
  doc.nodes.find((n) => n.id === 'no').label = 'Report: offline (my wording)'
  doc.nodes.find((n) => n.id === 'yes').locked = true
  doc.nodes.push({ id: 'page-oncall', type: 'process', label: 'Page on-call', position: { x: 400, y: 450 }, origin: 'user', locked: false, sourceMessageIds: [] })
  doc.edges.push({ id: 'e-user', source: 'no', target: 'page-oncall', sourceHandle: 'bottom', targetHandle: 'top', origin: 'user', locked: false, sourceMessageIds: [] })
  return doc
}

async function withApp(appState, fn) {
  const dir = await mkdtemp(join(tmpdir(), 'flowchart-'))
  // Sessions without a working directory share the "no-workspace" folder.
  const ws = join(dir, 'no-workspace')
  await mkdir(ws, { recursive: true })
  const files = { outputDir: dir, outputFile: join(ws, 'latest.json'), statusFile: join(ws, 'status.json'), appStateFile: join(ws, 'app-state.json') }
  if (appState) await writeFile(files.appStateFile, JSON.stringify(appState))
  try {
    await fn(files)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

const appState = (extra = {}) => ({ schemaVersion: 1, updatedAt: new Date().toISOString(), linkedSessionId: SESSION, document: editedGraph(), controls: {}, ...extra })

test("manual edits survive an AI change: the plugin builds on the app's graph and leaves the user's items alone", async () => {
  await withApp(appState(), async (files) => {
    const { ctx, emit, calls, dispose } = fakeDsh([`{"summary": "Escalate", "operations": [
      {"op": "update_node", "id": "page-oncall", "label": "AI rename"},
      {"op": "delete_node", "id": "yes"},
      {"op": "update_node", "id": "no", "description": "Nobody answered"},
      {"op": "add_node", "id": "ticket", "type": "output", "label": "Open a ticket"},
      {"op": "add_edge", "source": "page-oncall", "target": "ticket"}]}`])
    apply(ctx, { ...files, pollMs: 10 })
    turn(emit, 2, 'if nobody answers, open a ticket', 'Then a ticket is opened.')
    await wait(150)

    const prompt = calls[0].options.messages[0].content[0].text
    assert.match(prompt, /no \[output\] Report: offline \(my wording\)/) // the user's wording, not the AI's
    assert.match(prompt, /page-oncall \[process\] Page on-call \(keep\)/)
    assert.match(prompt, /yes \[output\] Report: running \(keep\)/)

    const proposal = await readJson(files.outputFile)
    assert.equal(proposal.kind, 'batch')
    assert.equal(proposal.sessionId, SESSION)
    assert.equal(proposal.batch.baseRevision, 4)
    const ops = proposal.batch.operations
    assert.ok(!ops.some((o) => o.id === 'page-oncall' || o.id === 'yes'), 'protected items untouched')
    assert.ok(ops.some((o) => o.type === 'update_node' && o.id === 'no' && o.patch.description === 'Nobody answered'))
    assert.ok(ops.some((o) => o.type === 'add_edge' && o.edge.source === 'page-oncall'))
    assert.match(proposal.summary, /left your 2 protected items alone/)
    dispose()
  })
})

test('a dismissed proposal is forgotten: the next one is based on the graph the app still has', async () => {
  await withApp(appState(), async (files) => {
    const { ctx, emit, calls, dispose } = fakeDsh([SECOND_REPLY, '{"operations": [{"op": "add_node", "id": "log", "type": "note", "label": "Log it"}]}'])
    apply(ctx, { ...files, pollMs: 10 })
    turn(emit, 2, 'restart it if down', 'Restart, then check again.')
    await wait(100)
    assert.equal((await readJson(files.outputFile)).batch.baseRevision, 4)
    // The user dismisses it: app-state.json still holds revision 4 without "restart".
    turn(emit, 3, 'log it too', 'Logged.')
    await wait(100)
    assert.doesNotMatch(calls[1].options.messages[0].content[0].text, /Restart the app/)
    assert.equal((await readJson(files.outputFile)).batch.baseRevision, 4)
    dispose()
  })
})

test('broken changes are refused and the error reaches the app', async () => {
  await withApp(appState(), async (files) => {
    const bad = '{"operations": [{"op": "add_edge", "source": "ghost", "target": "check"}]}'
    const { ctx, emit, calls, dispose } = fakeDsh([bad, bad])
    apply(ctx, { ...files, pollMs: 10 })
    turn(emit, 2, 'something', 'something else')
    await wait(150)
    assert.equal(calls.length, 2) // one retry
    assert.equal(await exists(files.outputFile), false) // nothing proposed
    const status = await readJson(files.statusFile)
    const session = status.sessions.find((s) => s.id === SESSION)
    assert.equal(session.state, 'error')
    assert.match(session.lastError, /rejected twice: .*unknown node/)
    dispose()
  })
})

test('the graph survives a restart: a new DSH run continues the graph the app kept', async () => {
  await withApp(appState(), async (files) => {
    const first = fakeDsh([SECOND_REPLY])
    apply(first.ctx, { ...files, pollMs: 10 })
    first.dispose() // DSH stops

    const second = fakeDsh(['{"operations": [{"op": "add_node", "id": "notify", "type": "output", "label": "Notify team"}, {"op": "add_edge", "source": "page-oncall", "target": "notify"}]}'])
    apply(second.ctx, { ...files, pollMs: 10 })
    turn(second.emit, 7, 'then notify the team', 'Team notified.')
    await wait(150)
    const proposal = await readJson(files.outputFile)
    assert.equal(proposal.kind, 'batch') // not a fresh document
    assert.equal(proposal.batch.baseRevision, 4)
    second.dispose()
  })
})

test('a session switched off waits; "update now" sends what waited', async () => {
  await withApp(appState({ controls: { [SESSION]: { enabled: false } } }), async (files) => {
    const { ctx, emit, calls, dispose } = fakeDsh([SECOND_REPLY])
    apply(ctx, { ...files, pollMs: 10 })
    await wait(50)
    turn(emit, 2, 'restart it if down', 'Restart, then check again.')
    await wait(200)
    assert.equal(calls.length, 0)
    let session = (await readJson(files.statusFile)).sessions[0]
    assert.equal(session.state, 'off')
    assert.equal(session.pendingTurns, 1)
    assert.equal(session.enabled, false)

    await writeFile(files.appStateFile, JSON.stringify(appState({ controls: { [SESSION]: { enabled: false } }, updateNow: { sessionId: SESSION, requestId: 'r1' } })))
    await wait(250)
    assert.equal(calls.length, 1)
    assert.match(calls[0].options.messages[0].content[0].text, /restart it if down/)
    assert.equal((await readJson(files.outputFile)).kind, 'batch')
    session = (await readJson(files.statusFile)).sessions[0]
    assert.equal(session.pendingTurns, 0)
    dispose()
  })
})

test('"update now" with nothing waiting rebuilds the whole graph', async () => {
  await withApp(appState(), async (files) => {
    const { ctx, emit, calls, dispose } = fakeDsh([SECOND_REPLY, FIRST_REPLY])
    apply(ctx, { ...files, pollMs: 10 })
    await wait(50)
    turn(emit, 1, 'check if running', 'Yes, it is up.')
    await wait(150)
    await writeFile(files.appStateFile, JSON.stringify(appState({ updateNow: { sessionId: SESSION, requestId: 'r2' } })))
    await wait(250)
    assert.equal(calls.length, 2)
    assert.equal((await readJson(files.outputFile)).kind, 'document')
    dispose()
  })
})

test('the status file lists sessions, the route and message text for the app', async () => {
  await withApp(null, async (files) => {
    const { ctx, emit, dispose } = fakeDsh([FIRST_REPLY])
    apply(ctx, { ...files, pollMs: 10, provider: 'deepseek-official', model: 'deepseek-cheap' })
    emit('session/title', { title: 'Is the app up?' })
    turn(emit, 1, 'check if running', 'Yes, it is up on port 3080.')
    await wait(200)
    const status = await readJson(files.statusFile)
    assert.deepEqual(status.route, { provider: 'deepseek-official', model: 'deepseek-cheap', override: true })
    assert.equal(status.sessions[0].title, 'Is the app up?')
    assert.deepEqual(status.messages.u1, { sessionId: SESSION, turn: 1, role: 'user', text: 'check if running' })
    assert.equal(status.messages.a1.role, 'assistant')
    assert.equal((await readJson(files.outputFile)).sessionTitle, 'Is the app up?')
    dispose()
  })
})

test('large graphs are summarised compactly in the prompt', () => {
  const doc = { schemaVersion: 1, id: 'big', revision: 0, nodes: [], edges: [] }
  for (let i = 0; i < 300; i++) {
    doc.nodes.push({ id: `step-${i}`, type: 'process', label: `Step number ${i}`, description: 'x'.repeat(80), position: { x: 0, y: i * 150 }, origin: i === 5 ? 'user' : 'ai', locked: false, sourceMessageIds: [] })
    if (i) doc.edges.push({ id: `e-${i}`, source: `step-${i - 1}`, target: `step-${i}`, origin: 'ai', locked: false, sourceMessageIds: [] })
  }
  const full = describeGraph(doc, Infinity)
  assert.match(full, /xxxx/)
  const medium = describeGraph(doc, 20_000)
  assert.ok(medium.length <= 20_000)
  assert.doesNotMatch(medium, /xxxx/) // descriptions went first
  assert.match(medium, /step-5 \[process\] Step number 5 \(keep\)/)
  const small = describeGraph(doc, 6_000)
  assert.ok(small.length <= 6_000)
  assert.match(small, /ids only/)
  assert.match(small, /Keep: step-5/)
})

test('a start step that a retry loops back to stays on top', () => {
  const reply = `{"nodes": [
    {"id": "note", "type": "note", "label": "Risk"},
    {"id": "start", "type": "input", "label": "Request reset"},
    {"id": "check", "type": "decision", "label": "Link valid?"},
    {"id": "again", "type": "process", "label": "Request a new link"},
    {"id": "done", "type": "output", "label": "Done"}],
   "edges": [
    {"source": "note", "target": "check"},
    {"source": "start", "target": "check"},
    {"source": "check", "target": "done", "label": "Yes"},
    {"source": "check", "target": "again", "label": "No"},
    {"source": "again", "target": "start", "label": "Retry"}]}`
  const { graph } = makeProposal(parseReply(reply), null, 's', [])
  const pos = byId(graph)
  assert.equal(pos.get('start').y, 0)
  assertTidy(graph, ['again->start'])
})

// ---------------------------------------------------------------- merges (item 11)

test('where branches merge, the main line stays straight and nothing crosses', () => {
  for (const [name, reply] of Object.entries(SAMPLES)) {
    const { graph } = makeProposal(parseReply(reply), null, 's', [])
    assert.deepEqual(crossings(graph), [], `${name}: crossing edges`)
    assert.deepEqual(overlaps(graph), [], `${name}: edges through steps`)
    assertTidy(graph, ['again->request'])
  }
  const diamond = byId(makeProposal(parseReply(SAMPLES.diamond), null, 's', []).graph)
  assert.equal(diamond.get('close').x, diamond.get('ship').x) // under the main branch, not halfway

  const fan = byId(makeProposal(parseReply(SAMPLES.fan), null, 's', []).graph)
  assert.ok(fan.get('q').x < fan.get('bug').x && fan.get('bug').x < fan.get('feat').x) // branch order kept
  assert.equal(fan.get('notify').x, fan.get('fix').x)
})

test('a branch that skips down leaves from the free side; notes sit beside their step', () => {
  const { graph } = makeProposal(parseReply(SAMPLES.reset), null, 's', [])
  const pos = byId(graph)
  const pin = (s, t) => graph.edges.find((e) => e.source === s && e.target === t).sourceHandle
  assert.equal(pos.get('request').y, 0)
  assert.equal(pin('valid', 'again'), 'right')
  assert.equal(pin('exists', 'confirm'), 'left') // away from "Request a new link" and the note
  assert.equal(pos.get('risk').y, pos.get('exists').y)
  assert.ok(pos.get('risk').x > pos.get('exists').x)
})

// ---------------------------------------------------------------- stopped turns, sub-agents, images (item 12)

test('a stopped turn waits and goes along, marked, with the next finished one', async () => {
  await withApp(null, async (files) => {
    const { ctx, emit, calls, dispose } = fakeDsh([FIRST_REPLY])
    apply(ctx, { ...files, pollMs: 10 })
    emit('turn/start', { turn: 1 })
    emit('user/message', { id: 'u1', content: [{ type: 'text', text: 'plan a deploy' }], source: { kind: 'user' } })
    emit('assistant/message', { message: { id: 'a1', content: [{ type: 'text', text: 'Step one is' }] } })
    emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    await wait(250)
    assert.equal(calls.length, 0) // no request for half an answer
    assert.equal((await readJson(files.statusFile)).sessions[0].pendingTurns, 1)

    turn(emit, 2, 'try again', 'Build, test, ship.')
    await wait(100)
    assert.equal(calls.length, 1)
    const prompt = calls[0].options.messages[0].content[0].text
    assert.match(prompt, /--- Turn 1 \(stopped early: stopped by the user; the answer may be incomplete\) ---/)
    assert.match(prompt, /--- Turn 2 ---/)
    dispose()
  })
})

test('a failed turn and one DSH never finished are kept as stopped', async () => {
  await withApp(null, async (files) => {
    const { ctx, emit, calls, dispose } = fakeDsh([FIRST_REPLY])
    apply(ctx, { ...files, pollMs: 10 })
    emit('turn/start', { turn: 1 })
    emit('user/message', { id: 'u1', content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } })
    emit('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'rate limited' } } })
    emit('turn/start', { turn: 2 })
    emit('user/message', { id: 'u2', content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } })
    // no turn/end: DSH stopped mid-turn, the next turn starts
    turn(emit, 3, 'third', 'done')
    await wait(100)
    const prompt = calls[0].options.messages[0].content[0].text
    assert.match(prompt, /Turn 1 \(stopped early: failed: rate limited/)
    assert.match(prompt, /Turn 2 \(stopped early: interrupted/)
    assert.match(prompt, /Turn 3 ---/)
    dispose()
  })
})

test("sub-agent reports reach the prompt; DSH's own notices don't", async () => {
  await withApp(null, async (files) => {
    const { ctx, emit, calls, dispose } = fakeDsh([FIRST_REPLY])
    apply(ctx, { ...files, pollMs: 10 })
    emit('turn/start', { turn: 1 })
    emit('user/message', { id: 'u1', content: [{ type: 'text', text: 'audit the repo' }], source: { kind: 'user' } })
    emit('tool/call', { callId: 'c1', name: 'subagent' })
    emit('tool/result', { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'started subagent sa-1' }] } })
    emit('user/message', { id: 's1', content: [{ type: 'text', text: 'Its closing message:' }, { type: 'text', text: 'Found 3 outdated packages. ' + 'x'.repeat(3000) }], source: { kind: 'subagent-settled', form: 'notice', senderSessionId: 'session-child' } })
    emit('user/message', { id: 'n1', content: [{ type: 'text', text: 'JOB-NOTICE' }], source: { kind: 'job' } })
    emit('assistant/message', { message: { id: 'a1', content: [{ type: 'text', text: 'Update the 3 packages.' }] } })
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await wait(150)
    const prompt = calls[0].options.messages[0].content[0].text
    assert.match(prompt, /\[sub-agent result\] Its closing message:\nFound 3 outdated packages/)
    assert.doesNotMatch(prompt, /JOB-NOTICE/)
    assert.ok(!prompt.includes('x'.repeat(1600))) // clipped to subagentChars
    const status = await readJson(files.statusFile)
    assert.equal(status.messages.s1.role, 'subagent')
    dispose()
  })
})

test('images and files become placeholders; a picture-only message still counts', async () => {
  await withApp(null, async (files) => {
    const { ctx, emit, calls, dispose } = fakeDsh([FIRST_REPLY])
    apply(ctx, { ...files, pollMs: 10 })
    emit('turn/start', { turn: 1 })
    emit('user/message', { id: 'u1', content: [{ type: 'image', attachment: { id: 'att-1', mediaType: 'image/png', name: 'whiteboard.png' } }], source: { kind: 'user' } })
    emit('user/message', { id: 'u2', content: [{ type: 'text', text: 'and this spec' }, { type: 'file', attachment: { id: 'att-2' } }], source: { kind: 'user' } })
    emit('assistant/message', { message: { id: 'a1', content: [{ type: 'text', text: 'The sketch shows three stages.' }] } })
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await wait(150)
    const prompt = calls[0].options.messages[0].content[0].text
    assert.match(prompt, /\[user\] \[image attached: whiteboard.png\]/)
    assert.match(prompt, /\[user\] and this spec\n\[file attached\]/)
    dispose()
  })
})

test("an existing flow isn't turned upside down: edges drawn upward stay loop-backs", () => {
  const node = (id, type, x, y) => ({ id, type, label: id, position: { x, y }, origin: 'ai', locked: false, sourceMessageIds: [] })
  const edge = (source, target) => ({ id: `${source}-${target}`, source, target, sourceHandle: 'bottom', targetHandle: 'top', origin: 'ai', locked: false, sourceMessageIds: [] })
  // The start step was drawn low on the right; retries point up to it.
  const graph = {
    schemaVersion: 1, id: 'g', revision: 3,
    nodes: [node('request', 'process', 240, 900), node('note', 'note', 0, 0), node('exists', 'decision', 0, 150), node('email', 'process', 0, 450), node('confirm', 'output', 0, 1050)],
    edges: [edge('request', 'exists'), edge('note', 'exists'), edge('exists', 'request'), edge('exists', 'email'), edge('email', 'confirm')],
  }
  const reply = parseReply(`{"operations": [
    {"op": "delete_edge", "source": "email", "target": "confirm"},
    {"op": "add_node", "id": "hash", "type": "process", "label": "Store token hash"},
    {"op": "add_edge", "source": "email", "target": "hash"},
    {"op": "add_edge", "source": "hash", "target": "confirm"}]}`)
  const { graph: next, proposal } = makeProposal(reply, graph, 's', [])
  const pos = byId(next)
  for (const id of ['note', 'exists', 'email', 'request']) assert.deepEqual(pos.get(id), byId(graph).get(id), `${id} should stay put`)
  assert.equal(pos.get('hash').y, 600)
  assert.ok(pos.get('confirm').y >= 750)
  const moved = proposal.batch.operations.filter((o) => o.patch?.position).map((o) => o.id)
  assert.deepEqual(moved, [])
})

// ---------------------------------------------------------------- workspaces
//
// One flowchart per workspace: a session only ever feeds the flowchart of the
// workspace (project folder) it runs in.

test("each workspace gets its own folder, and one never sees another's sessions or graph", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flowchart-'))
  try {
    const SHOP_REPLY = '{"summary": "Check stock", "operations": [{"op": "add_node", "id": "stock", "type": "process", "label": "Check stock"}, {"op": "add_edge", "source": "check", "target": "stock"}]}'
    const { ctx, emitFor, calls, session, dispose } = fakeDsh((options) => (options.sessionId === SESSION ? SHOP_REPLY : FIRST_REPLY))
    const shop = 'C:\\work\\Shop'
    const blog = 'C:\\work\\blog'
    session.header.cwd = shop
    const other = { ...session, id: 'session-1111-blog', header: { delegationDepth: 0, cwd: blog } }
    ctx.get = (name) => (name === 'workspaceRegistry'
      ? { list: () => [{ path: 'c:/work/shop/', title: 'My shop', sessionIds: [session.id, 'session-old-shop'] }] }
      : undefined)
    const shopDir = join(dir, workspaceKey(shop))
    const blogDir = join(dir, workspaceKey(blog))
    assert.notEqual(shopDir, blogDir)
    assert.equal(workspaceKey('c:/work/shop/'), workspaceKey(shop)) // same folder, other spelling

    // The shop app follows the shop session and asks to update the blog session: ignored.
    await mkdir(shopDir, { recursive: true })
    const shopApp = appState({ updateNow: { sessionId: other.id, requestId: 'x1' } })
    await writeFile(join(shopDir, 'app-state.json'), JSON.stringify(appState()))
    apply(ctx, { outputDir: dir, pollMs: 10 })

    turn((type, data) => emitFor(session, type, data), 1, 'shop: check stock', 'Stock is fine.')
    turn((type, data) => emitFor(other, type, data), 1, 'blog: publish post', 'Published.')
    await wait(150)
    assert.equal(calls.length, 2)
    const shopPrompt = calls.find((c) => c.options.sessionId === session.id).options.messages[0].content[0].text
    const blogPrompt = calls.find((c) => c.options.sessionId === other.id).options.messages[0].content[0].text
    assert.match(shopPrompt, /check stock/)
    assert.doesNotMatch(shopPrompt, /publish post/)
    assert.doesNotMatch(blogPrompt, /check stock/)
    assert.doesNotMatch(blogPrompt, /Report: offline \(my wording\)/) // the shop's graph never reaches the blog

    const shopProposal = await readJson(join(shopDir, 'latest.json'))
    const blogProposal = await readJson(join(blogDir, 'latest.json'))
    assert.equal(shopProposal.sessionId, session.id)
    assert.equal(shopProposal.kind, 'batch') // built on the shop app's graph
    assert.equal(blogProposal.sessionId, other.id)
    assert.equal(blogProposal.kind, 'document')

    const shopStatus = await readJson(join(shopDir, 'status.json'))
    assert.deepEqual(shopStatus.sessions.map((s) => s.id), [session.id])
    assert.equal(shopStatus.workspace.title, 'My shop')
    assert.ok(Object.values(shopStatus.messages).every((m) => m.sessionId === session.id))
    const blogStatus = await readJson(join(blogDir, 'status.json'))
    assert.deepEqual(blogStatus.sessions.map((s) => s.id), [other.id])
    assert.equal(blogStatus.workspace.title, 'blog')

    const index = await readJson(join(dir, 'workspaces.json'))
    assert.deepEqual(index.workspaces.map((w) => w.key).sort(), [workspaceKey(blog), workspaceKey(shop)].sort())
    assert.deepEqual(index.workspaces.find((w) => w.key === workspaceKey(shop)).sessionIds, [session.id, 'session-old-shop'])
    assert.equal(index.workspaces.length, 2) // the registry's spelling of the shop folder is the same workspace

    // "Update now" for the blog session, sent through the shop's app: ignored.
    await writeFile(join(shopDir, 'app-state.json'), JSON.stringify(shopApp))
    await wait(100)
    assert.equal(calls.length, 2)
    dispose()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
