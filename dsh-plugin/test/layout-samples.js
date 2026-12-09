// Sample flows for layout checks: shared by plugin-check.js and the scratch measurer.
export const SAMPLES = {
  diamond: `{"nodes": [
    {"id": "start", "type": "input", "label": "Order"},
    {"id": "paid", "type": "decision", "label": "Paid?"},
    {"id": "ship", "type": "process", "label": "Ship"},
    {"id": "invoice", "type": "process", "label": "Send invoice"},
    {"id": "close", "type": "output", "label": "Close order"}],
   "edges": [
    {"source": "start", "target": "paid"},
    {"source": "paid", "target": "ship", "label": "Yes"},
    {"source": "paid", "target": "invoice", "label": "No"},
    {"source": "ship", "target": "close"},
    {"source": "invoice", "target": "close"}]}`,
  reset: `{"nodes": [
    {"id": "risk", "type": "note", "label": "Enumeration risk"},
    {"id": "request", "type": "input", "label": "User requests reset"},
    {"id": "exists", "type": "decision", "label": "Account exists?"},
    {"id": "email", "type": "process", "label": "Email reset link"},
    {"id": "valid", "type": "decision", "label": "Token valid?"},
    {"id": "again", "type": "process", "label": "Request a new link"},
    {"id": "set", "type": "process", "label": "Set new password"},
    {"id": "update", "type": "process", "label": "Update password"},
    {"id": "confirm", "type": "output", "label": "Confirm"}],
   "edges": [
    {"source": "risk", "target": "exists"},
    {"source": "request", "target": "exists"},
    {"source": "exists", "target": "email", "label": "Yes"},
    {"source": "exists", "target": "confirm", "label": "No (same message)"},
    {"source": "email", "target": "valid"},
    {"source": "valid", "target": "set", "label": "Yes"},
    {"source": "valid", "target": "again", "label": "No"},
    {"source": "again", "target": "request", "label": "Retry"},
    {"source": "set", "target": "update"},
    {"source": "update", "target": "confirm"}]}`,
  fan: `{"nodes": [
    {"id": "in", "type": "input", "label": "Ticket"},
    {"id": "kind", "type": "decision", "label": "Kind?"},
    {"id": "bug", "type": "process", "label": "Triage bug"},
    {"id": "feat", "type": "process", "label": "Log feature"},
    {"id": "q", "type": "process", "label": "Answer question"},
    {"id": "fix", "type": "process", "label": "Fix"},
    {"id": "notify", "type": "process", "label": "Notify reporter"},
    {"id": "done", "type": "output", "label": "Closed"}],
   "edges": [
    {"source": "in", "target": "kind"},
    {"source": "kind", "target": "bug", "label": "Bug"},
    {"source": "kind", "target": "feat", "label": "Feature"},
    {"source": "kind", "target": "q", "label": "Question"},
    {"source": "bug", "target": "fix"},
    {"source": "fix", "target": "notify"},
    {"source": "feat", "target": "notify"},
    {"source": "q", "target": "notify"},
    {"source": "notify", "target": "done"}]}`,
}

/** Edges whose straight lines (centre to centre) cross, ignoring loop-backs (target not below). */
export function crossings(doc) {
  const pos = new Map(doc.nodes.map((n) => [n.id, n.position]))
  const segs = doc.edges.map((e) => [pos.get(e.source), pos.get(e.target), e]).filter(([a, b]) => b.y > a.y)
  const cross = (p1, p2, p3, p4) => {
    const d = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
    const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4)
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  }
  const found = []
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const [a, b, e] = segs[i], [c, d, f] = segs[j]
    if (e.source === f.source || e.target === f.target || e.target === f.source || e.source === f.target) continue
    if (cross(a, b, c, d)) found.push(`${e.source}->${e.target} x ${f.source}->${f.target}`)
  }
  return found
}

/**
 * Edges drawn straight down through a node they don't belong to. An edge that
 * leaves a decision from a side pin towards the same column is routed down a
 * side lane, not straight, so it doesn't count.
 */
export function overlaps(doc) {
  const pos = new Map(doc.nodes.map((n) => [n.id, n.position]))
  const found = []
  for (const e of doc.edges) {
    const a = pos.get(e.source), b = pos.get(e.target)
    if (b.y <= a.y) continue
    if ((e.sourceHandle === 'left' || e.sourceHandle === 'right') && Math.abs(b.x - a.x) < 120) continue
    for (const n of doc.nodes) {
      if (n.id === e.source || n.id === e.target) continue
      const p = n.position
      if (p.y <= a.y || p.y >= b.y) continue
      const x = a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y)
      if (Math.abs(x - p.x) < 80) found.push(`${e.source}->${e.target} through ${n.id}`)
    }
  }
  return found
}
