// DSH Live Flowchart: Host plugin.
//
// Listens to each session's events. When a turn finishes, it asks the model the
// session already uses (same provider, model and sign-in: no extra API key)
// for flowchart changes, then writes a proposal file the flowchart app shows.
// Nothing changes in the app until the user clicks Apply.
//
// One flowchart per workspace: each session belongs to the DSH workspace
// (project folder) it runs in, and every workspace has its own folder under
// outputDir, so a flowchart only ever takes content from its own workspace:
//   workspaces.json              plugin -> app   the workspaces seen, with folder names
//   <workspace>/latest.json      plugin -> app   the newest proposal
//   <workspace>/status.json      plugin -> app   sessions, on/off, errors, message snippets
//   <workspace>/app-state.json   app -> plugin   the app's real graph and the user's controls
// With app-state.json the plugin builds on the graph as the user has it now,
// including their own edits and any proposals they dismissed.
//
// The model calls are extra requests on the user's own DeepSeek quota, kept
// small: only the new turns plus a compact graph summary, least reasoning
// effort, capped output.

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { ProposalError, SYSTEM_PROMPT, buildPrompt, makeProposal, parseReply, retryPrompt } from './flowchart.js'
import { canonicalPath, folderName, workspaceKey } from './workspace.js'

export const name = 'dsh-live-flowchart'
export const inject = ['llm']

const DEFAULTS = {
  /** Folder shared with the app (its public/ai-output). Each workspace gets a subfolder. */
  outputDir: join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'flowchart'),
  /** Older setting: a file path whose folder is used as outputDir. */
  outputFile: '',
  /** Optional cheaper route just for flowcharts: set both, or neither. */
  provider: '',
  model: '',
  /** Characters of conversation sent per request (oldest turns dropped first). */
  maxInputChars: 20_000,
  /** Characters of graph summary sent per request (large graphs get compacted). */
  maxGraphChars: 8_000,
  maxOutputTokens: 4_000,
  timeoutMs: 120_000,
  /** Characters of each tool result kept in the transcript. */
  toolResultChars: 300,
  /** Characters of each sub-agent's final report kept (it sums up delegated work). */
  subagentChars: 1_500,
  /** Skip sub-agent sessions (delegationDepth > 0). */
  topLevelOnly: true,
  /** Whether new sessions start switched on. The app can switch each one. */
  enabledByDefault: true,
  /** How often to look at app-state.json for the user's controls. */
  pollMs: 1_000,
}

const PURPOSE = 'dsh-live-flowchart'
const RECORD_REQUEST = 'plugin:dsh-live-flowchart/llm-request'
const RECORD_PROPOSAL = 'plugin:dsh-live-flowchart/proposal'
const HISTORY_TURNS = 100
const MAX_MESSAGES = 500
const SNIPPET_CHARS = 300
const MAX_STATUS_SESSIONS = 20
/** Session ids listed per workspace in workspaces.json. */
const MAX_INDEX_SESSIONS = 200
const HEARTBEAT_MS = 15_000

/** Least supported reasoning effort, like DSH's own title generator. */
const leastReasoning = (controls, model) => {
  const first = model.reasoning?.efforts?.[0]?.id
  return first === undefined ? controls : { ...controls, reasoningEffort: first }
}

const textOf = (blocks) =>
  (blocks ?? []).filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('\n').trim()

/** Text plus a short placeholder for each picture or file (the model can't see them here). */
const contentOf = (blocks) => (blocks ?? []).map((b) => {
  if (b?.type === 'text') return b.text ?? ''
  if (b?.type === 'image' || b?.type === 'file') {
    const name = b.attachment?.name ?? b.name
    return `[${b.type === 'image' ? 'image' : 'file'} attached${name ? `: ${name}` : ''}]`
  }
  return ''
}).filter(Boolean).join('\n').trim()

/** user/message sources that carry a sub-agent's report back to its parent. */
const SUBAGENT_SOURCES = new Set(['subagent-settled', 'agent-message'])

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)} …` : text)

const isDocument = (doc) =>
  doc && typeof doc === 'object' && Array.isArray(doc.nodes) && Array.isArray(doc.edges) && Number.isInteger(doc.revision)

export function apply(ctx, rawConfig = {}) {
  const config = { ...DEFAULTS, ...(rawConfig ?? {}) }
  const baseDir = rawConfig?.outputDir || (config.outputFile ? dirname(config.outputFile) : config.outputDir)
  const indexFile = join(baseDir, 'workspaces.json')
  const override = config.provider && config.model ? { provider: config.provider, model: config.model } : null
  // Tagged stderr lines, like DSH's own adapters; ctx.logger output doesn't
  // reach the console in DSH 0.2.2.
  const warn = (...args) => console.error('[dsh-live-flowchart]', ...args)
  const info = warn
  if ((config.provider || config.model) && !override) warn('set both provider and model to use a separate route; using each session\'s own')

  /** sessionId -> per-session state */
  const sessions = new Map()
  /** workspace key -> per-workspace state: its folder, app state and message snippets */
  const spaces = new Map()
  let appendPluginRecord // loaded lazily; logging is skipped if unavailable
  let disposed = false

  void import('@deepseek-ai/dsh-session').then(
    (mod) => { appendPluginRecord = mod.appendPluginRecord ?? null },
    () => { appendPluginRecord = null },
  ).finally(() => {
    info(`ready; requests ${appendPluginRecord ? 'are' : 'are NOT'} recorded in the session log; files go to ${baseDir}, one folder per workspace`)
  })

  /** DSH's workspace registry, when this DSH has one (looked up, not required). */
  const registry = () => {
    try {
      return ctx.get?.('workspaceRegistry') ?? null
    } catch {
      return null
    }
  }

  /** The registry's record for a workspace folder, if any. */
  const registryEntry = (space) => {
    if (!space.path) return null
    try {
      return registry()?.list?.().find((w) => canonicalPath(w.path) === space.canon) ?? null
    } catch {
      return null
    }
  }

  /**
   * The workspace a session belongs to: the folder it was started in (DSH
   * only admits a session into the workspace whose path matches its cwd).
   */
  const spaceOf = (session) => spaceFor(session.header?.cwd ?? '')

  /** The state of the workspace at this folder, made on first use. */
  const spaceFor = (path) => {
    const key = workspaceKey(path)
    let space = spaces.get(key)
    if (!space) {
      space = {
        key,
        path,
        canon: path ? canonicalPath(path) : '',
        dir: join(baseDir, key),
        app: null, // last app-state.json read
        appMtime: 0,
        handledUpdateNow: undefined, // requestId of the last "Update now" seen
        first: true,
        /** messageId -> { sessionId, turn, role, text }, oldest first */
        messages: new Map(),
      }
      spaces.set(key, space)
      info(`workspace ${folderName(path)}: files in ${space.dir}`)
      // Called from the event listener: read the app's file later, not here.
      setTimeout(() => { if (!disposed) void pollSpace(space) }, 0)
    }
    return space
  }

  const stateOf = (session) => {
    let s = sessions.get(session.id)
    if (!s) {
      s = {
        session,
        space: spaceOf(session),
        title: '',
        turn: null,
        history: [],
        pending: [],
        graph: null,
        queue: Promise.resolve(),
        state: 'idle',
        lastError: '',
        lastRunAt: '',
        lastInputChars: 0,
        turnsSeen: 0,
        lastActive: Date.now(),
      }
      sessions.set(session.id, s)
    }
    s.session = session
    return s
  }

  const enabled = (s) => s.space.app?.controls?.[s.session.id]?.enabled ?? config.enabledByDefault

  // ------------------------------------------------------------ session events

  ctx.on('session/event', (session, event) => {
    if (config.topLevelOnly && (session.header?.delegationDepth ?? 0) > 0) return
    const s = stateOf(session)
    const { type, data = {} } = event
    if (type === 'session/title') {
      if (typeof data.title === 'string' && data.title !== s.title) { s.title = data.title; writeStatusSoon() }
      return
    }
    if (type === 'turn/start') {
      // A turn that never ended (DSH stopped mid-turn) is kept as stopped.
      if (s.turn) endTurn(s, session, s.turn, 'interrupted')
      s.turn = { turn: data.turn, messages: [], tools: [], toolsById: new Map(), messageIds: [] }
      return
    }
    const t = s.turn
    if (!t) return
    if (type === 'user/message') {
      // What a person typed, plus sub-agents' reports. DSH also injects its
      // own context as user messages: those are skipped.
      const kind = data.source?.kind
      const role = kind === 'user' ? 'user' : SUBAGENT_SOURCES.has(kind) ? 'subagent' : null
      const text = role ? contentOf(data.content) : ''
      if (text) {
        const kept = role === 'subagent' ? clip(text, config.subagentChars) : text
        t.messages.push({ role, text: kept })
        t.messageIds.push(data.id)
        remember(s, t.turn, role, data.id, kept)
      }
    } else if (type === 'assistant/message') {
      const text = textOf(data.message?.content)
      if (text) {
        t.messages.push({ role: 'assistant', text })
        t.messageIds.push(data.message.id)
        remember(s, t.turn, 'assistant', data.message.id, text)
      }
    } else if (type === 'tool/call') {
      const tool = { name: data.name ?? '', result: '', isError: false }
      t.toolsById.set(data.callId, tool)
      t.tools.push(tool)
    } else if (type === 'tool/result') {
      const tool = t.toolsById.get(data.message?.toolCallId)
      if (tool) {
        tool.result = clip(contentOf(data.message?.content), config.toolResultChars)
        tool.isError = Boolean(data.message?.isError)
      }
    } else if (type === 'turn/end') {
      s.turn = null
      const kind = data.reason?.kind ?? 'completed'
      endTurn(s, session, t, kind === 'completed' ? null : stoppedReason(data.reason))
    }
  })

  /** Why a turn ended early, in words for the prompt. */
  function stoppedReason(reason) {
    if (reason?.kind === 'aborted') {
      return reason.reason?.kind === 'user' ? 'stopped by the user' : `cancelled (${reason.reason?.kind ?? 'unknown'})`
    }
    if (reason?.kind === 'error') return `failed: ${clip(reason.error?.message ?? 'error', 120)}`
    return reason?.kind ?? 'unknown'
  }

  /**
   * A finished turn goes into the history. A completed turn triggers an
   * update; a turn that was stopped or failed only waits, and goes along with
   * the next completed turn (or "Update now"), so half an answer doesn't cost
   * a request of its own.
   */
  function endTurn(s, session, t, stopped) {
    if (!t.messages.length) return
    delete t.toolsById
    if (stopped) t.stopped = stopped
    s.turnsSeen++
    s.lastActive = Date.now()
    s.history.push(t)
    if (s.history.length > HISTORY_TURNS) s.history.splice(0, s.history.length - HISTORY_TURNS)
    s.pending.push(t)
    if (stopped) {
      writeStatusSoon()
      return
    }
    // Never do work (or append) inside the observer: schedule it. The run
    // checks the on/off switch once the workspace's app file has been read.
    schedule(s, {})
  }

  function remember(s, turn, role, id, text) {
    if (!id) return
    const { messages } = s.space
    messages.delete(id)
    messages.set(id, { sessionId: s.session.id, turn, role, text: text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS)} …` : text })
    while (messages.size > MAX_MESSAGES) messages.delete(messages.keys().next().value)
  }

  function schedule(s, options) {
    s.queue = s.queue.then(() => run(s, options)).catch((err) => {
      const message = err?.message ?? String(err)
      warn(`session ${s.session.id}: update failed:`, message)
      s.state = 'error'
      s.lastError = message
      writeStatusSoon()
    })
  }

  // ------------------------------------------------------------ one update

  /** The graph to build on, and the turns to send. */
  async function baseFor(s, { rebuild }) {
    // Only this session's own workspace: another workspace's graph never counts.
    const app = await readAppState(s.space)
    const id = s.session.id
    if (!rebuild && app && app.linkedSessionId === id && isDocument(app.document)) {
      // The user's real graph: their edits, minus anything they dismissed.
      return { graph: app.document, turns: s.pending.splice(0) }
    }
    if (rebuild || app) {
      // The app shows something else (or nothing): offer a whole new document.
      s.pending.length = 0
      return { graph: null, turns: [...s.history] }
    }
    // No app-state file (app not running the bridge): remember our own graph.
    const turns = s.graph ? s.pending.splice(0) : (s.pending.length = 0, [...s.history])
    return { graph: s.graph, turns }
  }

  async function run(s, { rebuild = false, asked = false }) {
    const session = s.session
    if (!rebuild && !s.pending.length) return
    await readAppState(s.space)
    if (!asked && !enabled(s)) {
      // Switched off: the turns wait for "Update now" or the switch.
      s.state = 'off'
      writeStatusSoon()
      return
    }
    const route = override ?? session.requestContext?.()
    if (!route?.provider || !route?.model) {
      warn(`session ${session.id}: no model route yet; skipped`)
      return
    }
    const { graph: base, turns } = await baseFor(s, { rebuild })
    if (!turns.length) return
    const messageIds = turns.flatMap((t) => t.messageIds)
    const prompt = buildPrompt(turns, base, config.maxInputChars, config.maxGraphChars)

    s.state = 'working'
    s.lastError = ''
    s.lastRunAt = new Date().toISOString()
    s.lastInputChars = prompt.length
    writeStatusSoon()

    let problem = ''
    for (let attempt = 1; attempt <= 2; attempt++) {
      const input = problem ? retryPrompt(prompt, problem) : prompt
      const reply = await callModel(session, route, input)
      try {
        const { proposal, graph, skipped } = makeProposal(parseReply(reply), base, session.id, messageIds, { sessionTitle: s.title })
        s.graph = graph
        s.state = enabled(s) ? 'idle' : 'off'
        if (skipped.length) info(`session ${session.id}: left alone: ${skipped.join(', ')}`)
        if (!proposal) {
          info(`session ${session.id}: no flowchart changes`)
          writeStatusSoon()
          return
        }
        const file = join(s.space.dir, 'latest.json')
        await writeAtomically(file, proposal)
        await record(session, RECORD_PROPOSAL, { proposalId: proposal.id, kind: proposal.kind, summary: proposal.summary, skipped, graph })
        info(`session ${session.id}: wrote ${proposal.kind} proposal "${proposal.summary}" to ${file}`)
        writeStatusSoon()
        return
      } catch (err) {
        if (!(err instanceof ProposalError) || attempt === 2) {
          if (err instanceof ProposalError) err.message = `the model's reply was rejected twice: ${err.message}`
          throw err
        }
        problem = err.message
      }
    }
  }

  async function callModel(session, route, input) {
    const signal = AbortSignal.timeout(config.timeoutMs)
    const call = await ctx.llm.prepareCall(
      { provider: route.provider, model: route.model, maxTokens: config.maxOutputTokens },
      signal,
      leastReasoning,
    )
    const messages = [{ role: 'user', content: [{ type: 'text', text: input }] }]
    // Keep the auxiliary request reconstructable from the session log.
    await record(session, RECORD_REQUEST, {
      route: { provider: route.provider, model: route.model },
      system: SYSTEM_PROMPT,
      input,
      maxTokens: config.maxOutputTokens,
      ...(call.config.reasoningEffort === undefined ? {} : { reasoningEffort: call.config.reasoningEffort }),
    })
    let text = ''
    for await (const chunk of call.stream({
      ...call.config,
      messages,
      system: SYSTEM_PROMPT,
      sessionId: session.id,
      purpose: PURPOSE,
      signal,
    })) {
      if (chunk.type === 'text-delta') text += chunk.text
      else if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        if (kind === 'error' || kind === 'aborted') {
          const err = new Error(chunk.reason.failure?.message ?? `model call ${kind}`)
          err.code = chunk.reason.failure?.code
          throw err
        }
        if (kind === 'max-tokens') throw new Error(`the reply hit maxOutputTokens (${config.maxOutputTokens}); raise it in the plugin config`)
      }
    }
    return text
  }

  async function record(session, type, data) {
    if (appendPluginRecord === undefined) {
      try {
        ;({ appendPluginRecord } = await import('@deepseek-ai/dsh-session'))
      } catch {
        appendPluginRecord = null
        warn('cannot load @deepseek-ai/dsh-session; requests are not recorded in the session log')
      }
    }
    if (!appendPluginRecord) return
    try {
      appendPluginRecord(session, type, data)
    } catch (err) {
      warn(`could not record ${type}:`, err?.message ?? err)
    }
  }

  // ------------------------------------------------------------ app channel

  async function readAppState(space) {
    const file = join(space.dir, 'app-state.json')
    let mtime
    try {
      mtime = (await stat(file)).mtimeMs
    } catch {
      space.app = null
      space.appMtime = 0
      return null
    }
    if (mtime === space.appMtime) return space.app
    try {
      const next = JSON.parse(await readFile(file, 'utf8'))
      space.app = next && typeof next === 'object' ? next : null
      space.appMtime = mtime
    } catch {
      // Half-written or bad file: keep the last good copy, try again next poll.
    }
    return space.app
  }

  async function pollSpace(space) {
    if (space.polling) return
    space.polling = true
    try {
      await pollOnce(space)
    } finally {
      space.polling = false
    }
  }

  async function pollOnce(space) {
    const before = space.app
    const app = await readAppState(space)
    const request = app?.updateNow
    const requestId = request?.requestId
    if (space.first) {
      // Don't replay a click from before this DSH run.
      space.first = false
      space.handledUpdateNow = requestId
      writeStatusSoon()
      return
    }
    if (app === before) return
    if (requestId && requestId !== space.handledUpdateNow) {
      space.handledUpdateNow = requestId
      const s = sessions.get(request.sessionId)
      if (s && s.space === space) {
        s.lastError = ''
        // New turns waiting: send them. Nothing waiting: rebuild from the whole conversation.
        schedule(s, { rebuild: !s.pending.length, asked: true })
      } else if (s) {
        warn(`update now: session ${request.sessionId} belongs to another workspace; ignored`)
      } else {
        warn(`update now: session ${request.sessionId} hasn't been seen since DSH started`)
      }
    }
    // Reflect the on/off switches.
    for (const s of sessions.values()) {
      if (s.space !== space || s.state === 'working') continue
      const on = enabled(s)
      if (!on && s.state !== 'off') s.state = 'off'
      else if (on && s.state === 'off') s.state = 'idle'
    }
    writeStatusSoon()
  }

  let statusTimer = null
  function writeStatusSoon() {
    if (statusTimer || disposed) return
    statusTimer = setTimeout(() => {
      statusTimer = null
      void writeStatus()
    }, 100)
    statusTimer.unref?.()
  }

  /**
   * List DSH's workspaces even before any of their sessions speaks, so the
   * app can offer them and their app-state.json is read from the start.
   * Returns true when a new one was added.
   */
  function addRegistrySpaces() {
    const before = spaces.size
    try {
      for (const w of registry()?.list?.() ?? []) if (w?.path) spaceFor(w.path)
    } catch {
      // No registry in this DSH: workspaces appear as their sessions do.
    }
    return spaces.size > before
  }

  const startedAt = new Date().toISOString()
  const titleOf = (space) => registryEntry(space)?.title || folderName(space.path)

  async function writeStatus() {
    if (disposed) return
    addRegistrySpaces()
    const updatedAt = new Date().toISOString()
    const index = []
    for (const space of spaces.values()) {
      const own = [...sessions.values()].filter((s) => s.space === space).sort((a, b) => b.lastActive - a.lastActive)
      const workspace = { key: space.key, title: titleOf(space), path: space.path }
      const status = {
        schemaVersion: 1,
        updatedAt,
        startedAt,
        workspace,
        route: override ? { ...override, override: true } : { override: false },
        sessions: own.slice(0, MAX_STATUS_SESSIONS).map((s) => ({
          id: s.session.id,
          title: s.title,
          enabled: enabled(s),
          state: s.state,
          lastError: s.lastError,
          lastRunAt: s.lastRunAt,
          lastInputChars: s.lastInputChars,
          turnsSeen: s.turnsSeen,
          pendingTurns: s.pending.length,
        })),
        messages: Object.fromEntries(space.messages),
      }
      const file = join(space.dir, 'status.json')
      try {
        await writeAtomically(file, status)
      } catch (err) {
        warn(`could not write ${file}:`, err?.message ?? err)
      }
      // Every session DSH files under this workspace (so the app can tell
      // where an older graph belongs), plus the ones seen in this run.
      const ids = [...new Set([...own.map((s) => s.session.id), ...(registryEntry(space)?.sessionIds ?? [])])]
      const seen = own.length ? new Date(Math.max(...own.map((s) => s.lastActive))).toISOString() : ''
      index.push({ ...workspace, lastActive: seen || registryEntry(space)?.updatedAt || '', sessionIds: ids.slice(0, MAX_INDEX_SESSIONS) })
    }
    index.sort((a, b) => b.lastActive.localeCompare(a.lastActive))
    try {
      await writeAtomically(indexFile, { schemaVersion: 1, updatedAt, startedAt, workspaces: index })
    } catch (err) {
      warn(`could not write ${indexFile}:`, err?.message ?? err)
    }
  }

  const pollTimer = setInterval(() => {
    // DSH's workspace registry may start after this plugin: pick it up when it does.
    if (addRegistrySpaces()) writeStatusSoon()
    for (const space of spaces.values()) void pollSpace(space)
  }, config.pollMs)
  pollTimer.unref?.()
  const heartbeat = setInterval(writeStatusSoon, HEARTBEAT_MS)
  heartbeat.unref?.()
  writeStatusSoon()

  ctx.on('dispose', () => {
    disposed = true
    clearInterval(pollTimer)
    clearInterval(heartbeat)
    if (statusTimer) clearTimeout(statusTimer)
  })
}

let tmpCounter = 0
async function writeAtomically(file, data) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${tmpCounter++}.tmp`
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}
