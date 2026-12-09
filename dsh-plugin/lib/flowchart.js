// Pure flowchart logic for the DSH plugin: prompt text, reply parsing, and
// turning the model's simple node/edge/operation lists into proposals that
// match the app's contract (src/graph/aiOutput.schema.ts).
//
// No DSH imports, so it can be tested on its own. Ported from
// tools/dsh_backend.py, which still has the older layout (new nodes only).

export const NODE_TYPES = ['process', 'decision', 'input', 'output', 'note']

// Pins per node type, from src/graph/flowAdapter.ts (NODE_PINS).
const SOURCE_PINS = { input: ['bottom'], output: [], process: ['bottom'], decision: ['bottom', 'right', 'left'], note: ['bottom'] }
const TARGET_PINS = { input: [], output: ['top'], process: ['top'], decision: ['top'], note: ['top'] }
const ROW_GAP = 150
const COL_GAP = 240

export class ProposalError extends Error {}

// ---------------------------------------------------------------- prompt

export const SYSTEM_PROMPT = `You turn a conversation between a user and an AI coding assistant into a
flowchart of the process, plan or system being discussed: the steps, the
decisions and their outcomes, inputs and results. Not a log of who said what.

Node types:
- input: where the flow starts (a request, a trigger, data coming in)
- process: a step or action
- decision: a question with branches; label its outgoing edges ("Yes"/"No", ...)
- output: an end result; it has no outgoing edges
- note: a side remark, risk or open question; connect it to the step it is about

Keep labels short (2-6 words) and put detail in "description". Prefer 4-15
nodes. Use the language of the conversation.

Reply with ONE JSON object and nothing else.`

const DOCUMENT_INSTRUCTIONS = `There is no flowchart yet. Make one from the conversation below. Format:

{"summary": "one line on what the flowchart shows",
 "nodes": [{"id": "short-kebab-id", "type": "process", "label": "...", "description": "..."}],
 "edges": [{"source": "node-id", "target": "node-id", "label": "optional"}]}

If the conversation has nothing that fits a flowchart, reply {"summary": "", "nodes": [], "edges": []}.`

const BATCH_INSTRUCTIONS = `Here is the current flowchart, then the new part of the conversation. Change
the flowchart only where the new part adds, corrects or removes something.
Keep what is still right. Format:

{"summary": "one line on what changed",
 "operations": [
   {"op": "add_node", "id": "new-kebab-id", "type": "process", "label": "...", "description": "..."},
   {"op": "update_node", "id": "existing-id", "label": "...", "description": "..."},
   {"op": "delete_node", "id": "existing-id"},
   {"op": "add_edge", "source": "node-id", "target": "node-id", "label": "optional"},
   {"op": "delete_edge", "id": "existing-edge-id"}
 ]}

update_node may change label and/or description only. Deleting a node also
deletes its edges. Nodes and edges marked (keep) were made or locked by the
user: don't update or delete them, but you may connect new steps to them.
If nothing needs to change, reply {"summary": "", "operations": []}.`

/** Made or locked by the user: the AI may connect to it but not change or delete it. */
export const isProtected = (element) => element.origin === 'user' || element.locked === true

/**
 * The graph as text for the prompt, within maxChars. Large graphs lose detail
 * in steps: descriptions first, then edge ids, then everything but the ids.
 */
export function describeGraph(doc, maxChars = 8_000) {
  const keep = (el) => (isProtected(el) ? ' (keep)' : '')
  const render = ({ descriptions, edgeIds }) => {
    const lines = ['Nodes:']
    for (const n of doc.nodes) {
      const desc = descriptions && n.description ? ` -- ${n.description}` : ''
      lines.push(`- ${n.id} [${n.type}] ${n.label}${keep(n)}${desc}`)
    }
    lines.push('Edges:')
    for (const e of doc.edges) {
      const label = e.label ? ` (${e.label})` : ''
      lines.push(`- ${edgeIds ? `${e.id}: ` : ''}${e.source} -> ${e.target}${label}${keep(e)}`)
    }
    return lines.join('\n')
  }
  const tiers = [
    { descriptions: true, edgeIds: true },
    { descriptions: false, edgeIds: true },
    { descriptions: false, edgeIds: false },
  ]
  for (const tier of tiers) {
    const text = render(tier)
    if (text.length <= maxChars) return text
  }
  // Still too big: ids only, with a note so the model knows it's a summary.
  const keepIds = doc.nodes.filter(isProtected).map((n) => n.id)
  const text = [
    `(Large flowchart, ${doc.nodes.length} nodes and ${doc.edges.length} edges: ids only.)`,
    `Node ids: ${doc.nodes.map((n) => n.id).join(', ')}`,
    keepIds.length ? `Keep: ${keepIds.join(', ')}` : '',
    `Edges: ${doc.edges.map((e) => `${e.source}->${e.target}`).join(', ')}`,
  ].filter(Boolean).join('\n')
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 8)} … (cut)`
}

/** turns: [{ turn, messages: [{ role, text }], tools: [{ name, result, isError }] }] */
const ROLE_LABELS = { user: 'user', assistant: 'assistant', subagent: 'sub-agent result' }

export function conversationText(turns, maxChars) {
  const parts = turns.map((t) => {
    const lines = t.messages.map((m) => `[${ROLE_LABELS[m.role] ?? m.role}] ${m.text}`)
    for (const tool of t.tools) lines.push(`[tool ${tool.name}${tool.isError ? ' (error)' : ''}] ${tool.result}`)
    // A turn the user stopped (or that failed) may hold a half-finished answer.
    const stopped = t.stopped ? ` (stopped early: ${t.stopped}; the answer may be incomplete)` : ''
    return `--- Turn ${t.turn}${stopped} ---\n${lines.join('\n\n')}`
  })
  while (parts.length > 1 && parts.reduce((n, p) => n + p.length, 0) > maxChars) parts.shift()
  const text = parts.join('\n\n')
  return text.length > maxChars ? text.slice(-maxChars) : text
}

export function buildPrompt(turns, graph, maxChars = 20_000, graphChars = 8_000) {
  const convo = conversationText(turns, maxChars)
  if (!graph) return `${DOCUMENT_INSTRUCTIONS}\n\nConversation:\n${convo}`
  return `${BATCH_INSTRUCTIONS}\n\nCurrent flowchart:\n${describeGraph(graph, graphChars)}\n\nNew conversation:\n${convo}`
}

export function retryPrompt(prompt, problem) {
  return `${prompt}\n\nYour previous reply was rejected: ${problem}\nReply again with corrected JSON.`
}

// ---------------------------------------------------------------- reply

export function parseReply(text) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new ProposalError('no JSON object in the reply')
  let data
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch (err) {
    throw new ProposalError(`invalid JSON: ${err.message}`)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ProposalError('reply is not a JSON object')
  return data
}

function text(value, what, required = true) {
  if ((value === undefined || value === null) && !required) return ''
  if (typeof value !== 'string' || (required && !value.trim())) throw new ProposalError(`${what} must be a non-empty string`)
  return value.trim()
}

function nodeType(value, where) {
  if (!NODE_TYPES.includes(value)) throw new ProposalError(`${where}: type must be one of ${NODE_TYPES.join(', ')}`)
  return value
}

export function slug(value) {
  const s = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return s.slice(0, 40) || 'node'
}

function uniqueId(base, taken) {
  let candidate = base
  for (let n = 2; taken.has(candidate); n++) candidate = `${base}-${n}`
  taken.add(candidate)
  return candidate
}

const clone = (value) => JSON.parse(JSON.stringify(value))

/** Applies the model's simple operations to a copy of a graph, keeping it valid. */
class GraphBuilder {
  constructor(doc, messageIds) {
    this.doc = clone(doc)
    this.ids = [...messageIds]
    this.ops = []
    this.idMap = new Map()
    this.newNodes = []
    /** Changes the model asked for on the user's own or locked elements, left out. */
    this.skipped = []
    /** Ids of edges added in this change (only these get their pins checked). */
    this.addedEdges = new Set()
  }

  /** True (and noted) when the model tries to change something the user owns. */
  protect(element, what) {
    if (!isProtected(element)) return false
    this.skipped.push(`${what} "${element.label ?? `${element.source} → ${element.target}`}"`)
    return true
  }

  node(id) {
    return this.doc.nodes.find((n) => n.id === id)
  }

  resolve(modelId, where) {
    const id = typeof modelId === 'string' ? (this.idMap.get(modelId) ?? modelId) : undefined
    const found = (id && this.node(id)) || (typeof modelId === 'string' ? this.node(slug(modelId)) : undefined)
    if (!found) throw new ProposalError(`${where}: unknown node ${JSON.stringify(modelId)}`)
    return found
  }

  allIds() {
    return new Set([...this.doc.nodes.map((n) => n.id), ...this.doc.edges.map((e) => e.id)])
  }

  add_node(item, where) {
    const modelId = text(item.id || item.label, `${where}.id`)
    const node = {
      id: uniqueId(slug(modelId), this.allIds()),
      type: nodeType(item.type, where),
      label: text(item.label, `${where}.label`),
      position: { x: 0, y: 0 },
      origin: 'ai',
      locked: false,
      sourceMessageIds: [...this.ids],
    }
    const desc = text(item.description, `${where}.description`, false)
    if (desc) node.description = desc
    this.idMap.set(modelId, node.id)
    this.doc.nodes.push(node)
    this.newNodes.push(node.id)
  }

  update_node(item, where) {
    const node = this.resolve(item.id, where)
    if (this.protect(node, 'change')) return
    const patch = {}
    if ('label' in item) patch.label = text(item.label, `${where}.label`)
    if (item.description !== undefined && item.description !== null) {
      patch.description = text(item.description, `${where}.description`, false) || null
    }
    for (const key of Object.keys(patch)) if ((node[key] ?? null) === patch[key]) delete patch[key]
    if (!Object.keys(patch).length) return
    patch.sourceMessageIds = [...new Set([...(node.sourceMessageIds ?? []), ...this.ids])].sort()
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete node[key]
      else node[key] = value
    }
    if (!this.newNodes.includes(node.id)) this.ops.push({ type: 'update_node', id: node.id, patch })
  }

  delete_node(item, where) {
    const node = this.resolve(item.id, where)
    if (this.protect(node, 'delete')) return
    this.doc.nodes = this.doc.nodes.filter((n) => n !== node)
    this.doc.edges = this.doc.edges.filter((e) => e.source !== node.id && e.target !== node.id)
    const touches = (o) => o.type === 'add_edge' && (o.edge.source === node.id || o.edge.target === node.id)
    this.ops = this.ops.filter((o) => !touches(o))
    if (this.newNodes.includes(node.id)) this.newNodes = this.newNodes.filter((id) => id !== node.id)
    else this.ops.push({ type: 'delete_node', id: node.id })
  }

  add_edge(item, where) {
    const src = this.resolve(item.source, `${where}.source`)
    const tgt = this.resolve(item.target, `${where}.target`)
    if (src === tgt) throw new ProposalError(`${where}: edge from a node to itself`)
    // Keep edges drawable: outputs have no outgoing pin, inputs no incoming one.
    for (const [node, pins] of [[src, SOURCE_PINS], [tgt, TARGET_PINS]]) {
      if (!pins[node.type].length) {
        if (!this.newNodes.includes(node.id)) throw new ProposalError(`${where}: a ${node.type} node can't be connected this way`)
        node.type = 'process'
      }
    }
    if (this.doc.edges.some((e) => e.source === src.id && e.target === tgt.id)) return
    const used = new Set(this.doc.edges.filter((e) => e.source === src.id).map((e) => e.sourceHandle))
    const pins = SOURCE_PINS[src.type]
    const edge = {
      id: uniqueId(`e-${src.id}-${tgt.id}`.slice(0, 60), this.allIds()),
      source: src.id,
      target: tgt.id,
      sourceHandle: pins.find((p) => !used.has(p)) ?? pins[0],
      targetHandle: TARGET_PINS[tgt.type][0],
      origin: 'ai',
      locked: false,
      sourceMessageIds: [...this.ids],
    }
    const label = text(item.label, `${where}.label`, false)
    if (label) edge.label = label
    this.doc.edges.push(edge)
    this.addedEdges.add(edge.id)
    this.ops.push({ type: 'add_edge', edge })
  }

  delete_edge(item, where) {
    let edge = this.doc.edges.find((e) => e.id === item.id)
    if (!edge && item.source && item.target) {
      const s = this.idMap.get(item.source) ?? item.source
      const t = this.idMap.get(item.target) ?? item.target
      edge = this.doc.edges.find((e) => e.source === s && e.target === t)
    }
    if (!edge) throw new ProposalError(`${where}: unknown edge ${JSON.stringify(item.id)}`)
    if (this.protect(edge, 'delete')) return
    this.doc.edges = this.doc.edges.filter((e) => e !== edge)
    const added = (o) => o.type === 'add_edge' && o.edge.id === edge.id
    if (this.ops.some(added)) this.ops = this.ops.filter((o) => !added(o))
    else this.ops.push({ type: 'delete_edge', id: edge.id })
  }

  apply(items) {
    if (!Array.isArray(items)) throw new ProposalError('operations must be a list')
    const handlers = ['add_node', 'update_node', 'delete_node', 'add_edge', 'delete_edge']
    // Nodes first, so edges may refer to nodes added later in the list.
    const ordered = items.map((item, i) => [i, item])
      .sort(([, a], [, b]) => (a?.op === 'add_node' ? 0 : 1) - (b?.op === 'add_node' ? 0 : 1))
    for (const [i, item] of ordered) {
      const where = `operations[${i}]`
      if (!item || typeof item !== 'object' || !handlers.includes(item.op)) {
        throw new ProposalError(`${where}: op must be one of ${handlers.join(', ')}`)
      }
      this[item.op](item, where)
    }
  }

  finish() {
    const moved = layout(this.doc, this.newNodes)
    choosePins(this.doc, this.addedEdges)
    for (const id of moved) {
      const position = { ...this.node(id).position }
      const update = this.ops.find((o) => o.type === 'update_node' && o.id === id)
      if (update) update.patch.position = position
      else this.ops.push({ type: 'update_node', id, patch: { position } })
    }
    const adds = this.newNodes.map((id) => ({ type: 'add_node', node: this.node(id) }))
    return [
      ...this.ops.filter((o) => o.type !== 'add_edge'),
      ...adds,
      ...this.ops.filter((o) => o.type === 'add_edge'),
    ]
  }
}

/**
 * Lays the graph out top-down after a change and returns the ids of existing
 * nodes it moved.
 *
 * Every step goes at least one row below all of its parents (loop-back edges
 * are ignored, so retries don't push anything down). New nodes are placed
 * under their parents; a decision's left / bottom / right branch goes to that
 * side. Existing nodes keep their place unless something was inserted above
 * them: then the AI's own, unlocked nodes move down with the rest of the flow.
 * Nodes a person added (origin "user") or locked never move.
 */
export function layout(doc, newIds) {
  const nodes = new Map(doc.nodes.map((n) => [n.id, n]))
  const isNew = new Set(newIds.filter((id) => nodes.has(id)))
  const movable = (n) => isNew.has(n.id) || (n.origin === 'ai' && !n.locked)

  // Forward edges only: drop edges that close a loop (found by DFS from roots).
  // Between two steps that are already drawn, an edge pointing up (or
  // sideways) is a loop-back: the picture the user has decides, so an existing
  // flow is never turned upside down.
  const drawnUp = (e) => !isNew.has(e.source) && !isNew.has(e.target)
    && nodes.get(e.target).position.y <= nodes.get(e.source).position.y
  const out = new Map([...nodes.keys()].map((id) => [id, []]))
  for (const e of doc.edges) {
    if (nodes.has(e.source) && nodes.has(e.target) && !drawnUp(e)) out.get(e.source).push(e)
  }
  // Search from the topmost existing step first. For new steps: inputs,
  // then steps nothing points to, then the rest in document order (models
  // list the flow from its start), so a start that a retry loops back to
  // still ends up on top. Notes are side remarks: never a start.
  const incoming = new Set(doc.edges.map((e) => e.target))
  const rank = (id) => {
    const node = nodes.get(id)
    if (!isNew.has(id)) return [0, node.position.y]
    if (node.type === 'note') return [4, 0]
    return [node.type === 'input' ? 1 : incoming.has(id) ? 3 : 2, 0]
  }
  const starts = [...nodes.keys()].sort((a, b) => {
    const [ra, ya] = rank(a)
    const [rb, yb] = rank(b)
    return ra - rb || ya - yb
  })
  const state = new Map() // 1 = on the DFS stack, 2 = done
  const forward = []
  for (const start of starts) {
    if (state.has(start)) continue
    const stack = [[start, 0]]
    state.set(start, 1)
    while (stack.length) {
      const top = stack[stack.length - 1]
      const edges = out.get(top[0])
      if (top[1] >= edges.length) { state.set(top[0], 2); stack.pop(); continue }
      const e = edges[top[1]++]
      const s = state.get(e.target)
      if (s === 1) continue // loop back
      forward.push(e)
      if (s === undefined) { state.set(e.target, 1); stack.push([e.target, 0]) }
    }
  }

  // Topological order over the forward edges (Kahn), document order as tie-break.
  const parents = new Map([...nodes.keys()].map((id) => [id, []]))
  const indegree = new Map([...nodes.keys()].map((id) => [id, 0]))
  for (const e of forward) { parents.get(e.target).push(e); indegree.set(e.target, indegree.get(e.target) + 1) }
  const order = []
  const ready = [...nodes.keys()].filter((id) => indegree.get(id) === 0)
  const children = new Map([...nodes.keys()].map((id) => [id, []]))
  for (const e of forward) children.get(e.source).push(e.target)
  while (ready.length) {
    const id = ready.shift()
    order.push(id)
    for (const c of children.get(id)) {
      indegree.set(c, indegree.get(c) - 1)
      if (indegree.get(c) === 0) ready.push(c)
    }
  }

  const existing = doc.nodes.filter((n) => !isNew.has(n.id))
  const top = existing.length ? Math.min(...existing.map((n) => n.position.y)) : 0
  const side = { left: -COL_GAP, right: COL_GAP }
  const pos = (id) => nodes.get(id).position
  const placed = new Set(existing.map((n) => n.id))
  const clash = (id, x, y) => [...placed].some((other) => other !== id
    && Math.abs(pos(other).x - x) < COL_GAP * 0.8 && Math.abs(pos(other).y - y) < ROW_GAP * 0.6)
  const free = (id, x, y) => {
    for (let step = 1; clash(id, x, y) && step < 50; step++) x += COL_GAP * (step % 2 ? step : -step)
    return x
  }

  // Pass 1: rows. Each node goes below all its parents (a note beside its parent).
  const moved = new Set()
  for (const id of order) {
    const node = nodes.get(id)
    const ps = parents.get(id)
    let y = top
    if (ps.length) y = Math.max(...ps.map((e) => pos(e.source).y)) + (node.type === 'note' ? 0 : ROW_GAP)
    y = Math.round(y)
    if (isNew.has(id)) {
      node.position = { x: 0, y }
    } else if (movable(node) && y > node.position.y + 1) {
      node.position = { x: node.position.x, y }
      moved.add(id)
    }
  }

  // Pass 2: columns for new nodes, one row at a time from the top.
  // - A step goes under its deepest parent (to that side for a decision's
  //   left / right branch). Where branches merge, the main line stays
  //   straight and the other branch joins from the side.
  // - New steps in a row keep the left-to-right order of what they hang
  //   from and are pushed apart, in that order, only as far as needed, so
  //   sibling branches don't swap sides and cross.
  // - Notes go to the right of the step they comment on.
  const leftEdge = existing.length ? Math.min(...existing.map((n) => n.position.x)) - COL_GAP : 0
  const anchorX = (id) => {
    const ps = parents.get(id)
    if (!ps.length) return null
    const deepest = Math.max(...ps.map((e) => pos(e.source).y))
    const main = ps.filter((e) => pos(e.source).y === deepest)
    const e = main.find((m) => !side[m.sourceHandle]) ?? main[0]
    return pos(e.source).x + (side[e.sourceHandle] ?? 0)
  }
  const rows = new Map()
  const notes = []
  for (const id of order) {
    if (!isNew.has(id)) continue
    if (nodes.get(id).type === 'note') { notes.push(id); continue }
    const y = pos(id).y
    if (!rows.has(y)) rows.set(y, [])
    rows.get(y).push(id)
  }
  let rootX = leftEdge
  for (const y of [...rows.keys()].sort((a, b) => a - b)) {
    const want = new Map()
    for (const id of rows.get(y)) {
      let x = anchorX(id)
      if (x === null) { x = rootX; rootX += COL_GAP } // a start: next spot from the left
      want.set(id, x)
    }
    const ids = [...want.keys()].sort((a, b) => want.get(a) - want.get(b))
    let prev = -Infinity
    const xs = ids.map((id) => (prev = Math.max(want.get(id), prev + COL_GAP)))
    // Pushing apart only moves right: centre the row on where it wanted to be.
    const shift = ids.reduce((n, id, i) => n + want.get(id) - xs[i], 0) / ids.length
    ids.forEach((id, i) => {
      nodes.get(id).position = { x: Math.round(free(id, xs[i] + shift, y)), y }
      placed.add(id)
    })
  }
  for (const id of notes) {
    const node = nodes.get(id)
    const ps = parents.get(id)
    const child = forward.find((e) => e.source === id)?.target
    if (ps.length) {
      const p = pos(ps[0].source)
      node.position = { x: Math.round(free(id, p.x + COL_GAP, p.y)), y: p.y }
    } else if (child) {
      // A note pointing at a step: beside that step (notes go on the right).
      const c = pos(child)
      node.position = { x: Math.round(free(id, c.x + COL_GAP, c.y)), y: c.y }
    } else {
      node.position = { x: Math.round(free(id, rootX, top)), y: top }
      rootX += COL_GAP
    }
    placed.add(id)
  }
  return moved
}

/**
 * Picks the pins of a decision's new branches from where their targets ended
 * up: below → bottom, to the left / right → that side. A branch that skips
 * down several rows in the same column (e.g. "No" straight to the end) leaves
 * from the side with fewer steps in the way, so it doesn't cut through or
 * cross the other branches.
 */
function choosePins(doc, newEdgeIds) {
  const nodes = new Map(doc.nodes.map((n) => [n.id, n]))
  const bySource = new Map()
  for (const e of doc.edges) {
    if (!newEdgeIds.has(e.id) || nodes.get(e.source)?.type !== 'decision') continue
    if (!bySource.has(e.source)) bySource.set(e.source, [])
    bySource.get(e.source).push(e)
  }
  for (const [sourceId, edges] of bySource) {
    const d = nodes.get(sourceId).position
    const used = new Set(doc.edges.filter((e) => e.source === sourceId && !newEdgeIds.has(e.id)).map((e) => e.sourceHandle))
    const between = (t) => doc.nodes.filter((n) => n.id !== sourceId && n.position.y > d.y && n.position.y < t.y)
    // Next to the decision in its own row: a branch leaving that side would run into it.
    const besides = doc.nodes.filter((n) => n.id !== sourceId && n.position.y === d.y && Math.abs(n.position.x - d.x) <= COL_GAP * 1.5)
    edges.sort((a, b) => nodes.get(a.target).position.y - nodes.get(b.target).position.y)
    for (const e of edges) {
      const t = nodes.get(e.target).position
      const dx = t.x - d.x
      let pin
      if (Math.abs(dx) >= COL_GAP / 2) pin = dx < 0 ? 'left' : 'right'
      else if (!used.has('bottom') && !between(t).some((n) => Math.abs(n.position.x - d.x) < COL_GAP / 2)) pin = 'bottom'
      else {
        const inWay = [...between(t), ...besides]
        const right = inWay.filter((n) => n.position.x > d.x + COL_GAP / 4).length + (used.has('right') ? 1 : 0)
        const left = inWay.filter((n) => n.position.x < d.x - COL_GAP / 4).length + (used.has('left') ? 1 : 0)
        pin = left < right ? 'left' : right < left ? 'right' : used.has('right') ? 'left' : 'right'
      }
      e.sourceHandle = pin
      used.add(pin)
    }
  }
}

/**
 * Same rules the app enforces (validateGraph.ts and the schemas). Pins are
 * checked only on edges the AI adds (`checkPins`): people may connect any dot
 * to any other in the app.
 */
export function checkGraph(doc, checkPins = () => true) {
  const ids = new Set()
  for (const n of doc.nodes) {
    if (ids.has(n.id)) throw new ProposalError(`duplicate id "${n.id}"`)
    ids.add(n.id)
    if (!NODE_TYPES.includes(n.type) || !n.label.trim()) throw new ProposalError(`bad node "${n.id}"`)
    if (!Number.isFinite(n.position.x) || !Number.isFinite(n.position.y)) throw new ProposalError(`bad position on "${n.id}"`)
  }
  const types = new Map(doc.nodes.map((n) => [n.id, n.type]))
  for (const e of doc.edges) {
    if (ids.has(e.id)) throw new ProposalError(`duplicate id "${e.id}"`)
    ids.add(e.id)
    if (!types.has(e.source) || !types.has(e.target)) throw new ProposalError(`edge "${e.id}" points at a missing node`)
    if (!checkPins(e)) continue
    if (e.sourceHandle !== undefined && !SOURCE_PINS[types.get(e.source)].includes(e.sourceHandle)) {
      throw new ProposalError(`edge "${e.id}" uses a pin its source doesn't have`)
    }
    if (e.targetHandle !== undefined && !TARGET_PINS[types.get(e.target)].includes(e.targetHandle)) {
      throw new ProposalError(`edge "${e.id}" uses a pin its target doesn't have`)
    }
  }
}

// ---------------------------------------------------------------- proposals

const shortId = (prefix) => `${prefix}-${Math.random().toString(16).slice(2, 10)}`

export function envelope(kind, summary, payload, now = new Date()) {
  return {
    schemaVersion: 1,
    id: shortId('proposal'),
    createdAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    summary,
    kind,
    ...payload,
  }
}

export function emptyDocument(sessionId) {
  return { schemaVersion: 1, id: `dsh-${sessionId.replace(/^session-/, '').slice(0, 8)}`, revision: 0, nodes: [], edges: [] }
}

/**
 * Turns a parsed model reply into { proposal, graph }. `proposal` is null when
 * nothing changes; `graph` is what the plugin should remember as the current graph.
 */
export function makeProposal(reply, graph, sessionId, messageIds, { sessionTitle } = {}) {
  const summary = typeof reply.summary === 'string' ? reply.summary : ''
  const session = { sessionId, ...(sessionTitle ? { sessionTitle } : {}) }
  if (!graph) {
    const builder = new GraphBuilder(emptyDocument(sessionId), messageIds)
    const { nodes, edges = [] } = reply
    if (!Array.isArray(nodes) || !Array.isArray(edges)) throw new ProposalError('nodes and edges must be lists')
    builder.apply([
      ...nodes.map((n) => (n && typeof n === 'object' ? { ...n, op: 'add_node' } : n)),
      ...edges.map((e) => (e && typeof e === 'object' ? { ...e, op: 'add_edge' } : e)),
    ])
    builder.finish()
    checkGraph(builder.doc, (e) => builder.addedEdges.has(e.id))
    if (!builder.doc.nodes.length) return { proposal: null, graph: null, skipped: [] }
    return {
      proposal: envelope('document', summary || 'Flowchart from the DSH conversation', { ...session, document: builder.doc }),
      graph: builder.doc,
      skipped: [],
    }
  }
  const builder = new GraphBuilder(graph, messageIds)
  builder.apply(reply.operations ?? [])
  const operations = builder.finish()
  checkGraph(builder.doc, (e) => builder.addedEdges.has(e.id))
  const skipped = builder.skipped
  if (!operations.length) return { proposal: null, graph, skipped }
  const batch = { id: shortId('batch'), baseRevision: graph.revision, operations }
  const kept = skipped.length ? ` (left your ${skipped.length} protected item${skipped.length > 1 ? 's' : ''} alone)` : ''
  return {
    proposal: envelope('batch', `${summary || 'Update from the DSH conversation'}${kept}`, { ...session, batch }),
    graph: { ...builder.doc, revision: graph.revision + 1 },
    skipped,
  }
}
