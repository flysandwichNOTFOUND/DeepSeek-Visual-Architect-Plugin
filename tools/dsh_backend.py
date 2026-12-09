"""Python backend: DSH conversations -> flowchart proposals (roadmap step 8).

Watches DSH session files (tools/dsh_reader.py). When a turn finishes it asks
DeepSeek what the conversation's flowchart should look like and writes a
proposal to public/ai-output/latest.json, which the app shows in its
"AI proposals" panel. Nothing changes in the app until you click Apply.

- First time it sees a session: proposes a whole graph ("document").
- After that: proposes changes ("batch") to the graph it proposed last.

Setup: put your key in .env (git-ignored) next to package.json:

    DEEPSEEK_API_KEY=sk-...
    # optional
    DEEPSEEK_MODEL=deepseek-flash
    DEEPSEEK_BASE_URL=https://api.deepseek.com/anthropic

Run (Python 3.14+, standard library only):

    python tools/dsh_backend.py                 # watch the newest session
    python tools/dsh_backend.py --once          # handle new turns once, then exit
    python tools/dsh_backend.py --dry-run --once   # show the prompt; no API call, no file
    python tools/dsh_backend.py --reset         # forget sessions; next turn proposes a new graph
    python tools/dsh_backend.py --session session-<uuid>   # follow one session

Sending a turn to DeepSeek sends that conversation text to the DeepSeek API,
the same service DSH itself talks to. Local state (.dsh-backend/) holds the
proposed graphs and the last model reply; it is git-ignored.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dsh_reader  # noqa: E402
from mock_ai import OUTPUT, envelope, short_id, write_atomically  # noqa: E402

PROJECT = Path(__file__).resolve().parent.parent
STATE_DIR = PROJECT / ".dsh-backend"
STATE_FILE = STATE_DIR / "state.json"
LAST_REPLY_FILE = STATE_DIR / "last-reply.txt"

DEFAULT_BASE_URL = "https://api.deepseek.com/anthropic"
DEFAULT_MODEL = "deepseek-flash"
MAX_TRANSCRIPT_CHARS = 60_000  # oldest turns are dropped beyond this
MAX_OUTPUT_TOKENS = 8_000

NODE_TYPES = ("process", "decision", "input", "output", "note")
# Pins per node type, from src/graph/flowAdapter.ts (NODE_PINS).
SOURCE_PINS = {
    "input": ["bottom"], "output": [], "process": ["bottom"],
    "decision": ["bottom", "right", "left"], "note": ["bottom"],
}
TARGET_PINS = {"input": [], "output": ["top"], "process": ["top"], "decision": ["top"], "note": ["top"]}

ROW_GAP, COL_GAP = 150, 240


class ProposalError(ValueError):
    """The model's reply can't be turned into a valid proposal."""


# ======================================================================
# Prompt
# ======================================================================

SYSTEM_PROMPT = """\
You turn a conversation between a user and an AI coding assistant into a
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

Reply with ONE JSON object and nothing else."""

DOCUMENT_INSTRUCTIONS = """\
There is no flowchart yet. Make one from the conversation below. Format:

{"summary": "one line on what the flowchart shows",
 "nodes": [{"id": "short-kebab-id", "type": "process", "label": "...", "description": "..."}],
 "edges": [{"source": "node-id", "target": "node-id", "label": "optional"}]}

If the conversation has nothing that fits a flowchart, reply {"summary": "", "nodes": [], "edges": []}."""

BATCH_INSTRUCTIONS = """\
Here is the current flowchart, then the new part of the conversation. Change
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
deletes its edges. If nothing needs to change, reply {"summary": "", "operations": []}."""


def describe_graph(doc: dict) -> str:
    lines = ["Nodes:"]
    for n in doc["nodes"]:
        desc = f" -- {n['description']}" if n.get("description") else ""
        lines.append(f"- {n['id']} [{n['type']}] {n['label']}{desc}")
    lines.append("Edges:")
    for e in doc["edges"]:
        label = f" ({e['label']})" if e.get("label") else ""
        lines.append(f"- {e['id']}: {e['source']} -> {e['target']}{label}")
    return "\n".join(lines)


def conversation_text(turns: list[dsh_reader.Turn]) -> str:
    """Transcript of the given turns, dropping the oldest ones past the limit."""
    parts = [f"--- Turn {t.turn} ---\n{t.transcript()}" for t in turns]
    while len(parts) > 1 and sum(map(len, parts)) > MAX_TRANSCRIPT_CHARS:
        parts.pop(0)
    text = "\n\n".join(parts)
    return text[-MAX_TRANSCRIPT_CHARS:]


def build_prompt(turns: list[dsh_reader.Turn], graph: dict | None) -> str:
    convo = conversation_text(turns)
    if graph is None:
        return f"{DOCUMENT_INSTRUCTIONS}\n\nConversation:\n{convo}"
    return f"{BATCH_INSTRUCTIONS}\n\nCurrent flowchart:\n{describe_graph(graph)}\n\nNew conversation:\n{convo}"


# ======================================================================
# DeepSeek call (Anthropic Messages-compatible endpoint, as DSH uses)
# ======================================================================

def load_env_file(path: Path = PROJECT / ".env") -> None:
    """Minimal .env reader: KEY=VALUE lines; real environment variables win."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def call_deepseek(prompt: str, *, retry_note: str = "") -> str:
    key = os.environ.get("DEEPSEEK_API_KEY")
    if not key:
        raise SystemExit("DEEPSEEK_API_KEY is not set. Add it to .env (see the top of this file).")
    base = os.environ.get("DEEPSEEK_BASE_URL", DEFAULT_BASE_URL).rstrip("/")
    url = base + ("/messages" if base.endswith("/v1") else "/v1/messages")
    messages = [{"role": "user", "content": prompt}]
    if retry_note:
        messages[0]["content"] += f"\n\nYour previous reply was rejected: {retry_note}\nReply again with corrected JSON."
    body = {
        "model": os.environ.get("DEEPSEEK_MODEL", DEFAULT_MODEL),
        "max_tokens": MAX_OUTPUT_TOKENS,
        "system": SYSTEM_PROMPT,
        "messages": messages,
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "content-type": "application/json",
            "anthropic-version": "2023-06-01",
            "x-api-key": key,
            "authorization": f"Bearer {key}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            data = json.load(resp)
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"DeepSeek API error {err.code}: {detail}") from None
    except urllib.error.URLError as err:
        raise RuntimeError(f"Cannot reach DeepSeek API at {url}: {err.reason}") from None
    text = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")
    STATE_DIR.mkdir(exist_ok=True)
    LAST_REPLY_FILE.write_text(text, encoding="utf-8")
    return text


def parse_reply(text: str) -> dict:
    """Pulls the JSON object out of the reply (tolerates ```json fences)."""
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < start:
        raise ProposalError("no JSON object in the reply")
    try:
        data = json.loads(text[start:end + 1])
    except json.JSONDecodeError as err:
        raise ProposalError(f"invalid JSON: {err}") from None
    if not isinstance(data, dict):
        raise ProposalError("reply is not a JSON object")
    return data


# ======================================================================
# Model reply -> graph contract (ids, handles, layout, validation)
# ======================================================================

def _text(value: object, what: str, *, required: bool = True) -> str:
    if value is None and not required:
        return ""
    if not isinstance(value, str) or (required and not value.strip()):
        raise ProposalError(f"{what} must be a non-empty string")
    return value.strip()


def _node_type(value: object, where: str) -> str:
    if value not in NODE_TYPES:
        raise ProposalError(f"{where}: type must be one of {', '.join(NODE_TYPES)}")
    return value  # type: ignore[return-value]


def slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:40] or "node"


def unique_id(base: str, taken: set[str]) -> str:
    candidate, n = base, 2
    while candidate in taken:
        candidate = f"{base}-{n}"
        n += 1
    taken.add(candidate)
    return candidate


class GraphBuilder:
    """Applies simple model operations to a copy of a graph, keeping it valid.

    Records the equivalent contract operations so they can be sent as a batch.
    """

    def __init__(self, doc: dict, message_ids: list[str]):
        self.doc = json.loads(json.dumps(doc))  # deep copy
        self.ids = message_ids
        self.ops: list[dict] = []
        self.id_map: dict[str, str] = {}  # model id -> final id (new nodes)
        self.new_nodes: list[str] = []

    # -- lookups
    def node(self, nid: str) -> dict | None:
        return next((n for n in self.doc["nodes"] if n["id"] == nid), None)

    def resolve(self, model_id: object, where: str) -> dict:
        nid = self.id_map.get(model_id, model_id) if isinstance(model_id, str) else None
        found = self.node(nid) if nid else None
        if not found and isinstance(model_id, str):
            found = self.node(slug(model_id))  # e.g. "Check Port" for check-port
        if not found:
            raise ProposalError(f"{where}: unknown node {model_id!r}")
        return found

    def all_ids(self) -> set[str]:
        return {n["id"] for n in self.doc["nodes"]} | {e["id"] for e in self.doc["edges"]}

    # -- operations
    def add_node(self, item: dict, where: str) -> None:
        model_id = _text(item.get("id") or item.get("label"), f"{where}.id")
        node = {
            "id": unique_id(slug(model_id), self.all_ids()),
            "type": _node_type(item.get("type"), where),
            "label": _text(item.get("label"), f"{where}.label"),
            "position": {"x": 0, "y": 0},  # set by layout()
            "origin": "ai",
            "locked": False,
            "sourceMessageIds": list(self.ids),
        }
        desc = _text(item.get("description"), f"{where}.description", required=False)
        if desc:
            node["description"] = desc
        self.id_map[model_id] = node["id"]
        self.doc["nodes"].append(node)
        self.new_nodes.append(node["id"])

    def update_node(self, item: dict, where: str) -> None:
        node = self.resolve(item.get("id"), where)
        if node.get("locked"):
            raise ProposalError(f"{where}: node {node['id']!r} is locked")
        patch: dict = {}
        if "label" in item:
            patch["label"] = _text(item["label"], f"{where}.label")
        if item.get("description") is not None:
            patch["description"] = _text(item["description"], f"{where}.description", required=False) or None
        patch = {k: v for k, v in patch.items() if node.get(k) != v}
        if not patch:
            return
        patch["sourceMessageIds"] = sorted(set(node.get("sourceMessageIds", [])) | set(self.ids))
        for k, v in patch.items():
            if v is None:
                node.pop(k, None)
            else:
                node[k] = v
        if node["id"] in self.new_nodes:
            return  # still part of an add_node in this batch
        self.ops.append({"type": "update_node", "id": node["id"], "patch": patch})

    def delete_node(self, item: dict, where: str) -> None:
        node = self.resolve(item.get("id"), where)
        if node.get("locked"):
            raise ProposalError(f"{where}: node {node['id']!r} is locked")
        self.doc["nodes"].remove(node)
        self.doc["edges"] = [e for e in self.doc["edges"] if node["id"] not in (e["source"], e["target"])]
        if node["id"] in self.new_nodes:
            self.new_nodes.remove(node["id"])
            self.ops = [o for o in self.ops if o.get("edge", {}).get("source") != node["id"]
                        and o.get("edge", {}).get("target") != node["id"]]
        else:
            self.ops = [o for o in self.ops if not (o["type"] == "add_edge"
                        and node["id"] in (o["edge"]["source"], o["edge"]["target"]))]
            self.ops.append({"type": "delete_node", "id": node["id"]})

    def add_edge(self, item: dict, where: str) -> None:
        src = self.resolve(item.get("source"), f"{where}.source")
        tgt = self.resolve(item.get("target"), f"{where}.target")
        if src is tgt:
            raise ProposalError(f"{where}: edge from a node to itself")
        # Keep edges drawable: outputs have no outgoing pin, inputs no incoming one.
        for node, side in ((src, SOURCE_PINS), (tgt, TARGET_PINS)):
            if not side[node["type"]]:
                if node["id"] not in self.new_nodes:
                    raise ProposalError(f"{where}: a {node['type']} node can't be connected this way")
                node["type"] = "process"
        if any(e["source"] == src["id"] and e["target"] == tgt["id"] for e in self.doc["edges"]):
            return  # already connected
        used = {e.get("sourceHandle") for e in self.doc["edges"] if e["source"] == src["id"]}
        pins = SOURCE_PINS[src["type"]]
        edge = {
            "id": unique_id(f"e-{src['id']}-{tgt['id']}"[:60], self.all_ids()),
            "source": src["id"],
            "target": tgt["id"],
            "sourceHandle": next((p for p in pins if p not in used), pins[0]),
            "targetHandle": TARGET_PINS[tgt["type"]][0],
            "origin": "ai",
            "locked": False,
            "sourceMessageIds": list(self.ids),
        }
        label = _text(item.get("label"), f"{where}.label", required=False)
        if label:
            edge["label"] = label
        self.doc["edges"].append(edge)
        self.ops.append({"type": "add_edge", "edge": edge})

    def delete_edge(self, item: dict, where: str) -> None:
        edge = next((e for e in self.doc["edges"] if e["id"] == item.get("id")), None)
        if edge is None and item.get("source") and item.get("target"):
            s = self.id_map.get(item["source"], item["source"])
            t = self.id_map.get(item["target"], item["target"])
            edge = next((e for e in self.doc["edges"] if e["source"] == s and e["target"] == t), None)
        if edge is None:
            raise ProposalError(f"{where}: unknown edge {item.get('id')!r}")
        if edge.get("locked"):
            raise ProposalError(f"{where}: edge {edge['id']!r} is locked")
        self.doc["edges"].remove(edge)
        if any(o["type"] == "add_edge" and o["edge"]["id"] == edge["id"] for o in self.ops):
            self.ops = [o for o in self.ops if not (o["type"] == "add_edge" and o["edge"]["id"] == edge["id"])]
        else:
            self.ops.append({"type": "delete_edge", "id": edge["id"]})

    def apply(self, items: object) -> None:
        if not isinstance(items, list):
            raise ProposalError("operations must be a list")
        handlers = {
            "add_node": self.add_node, "update_node": self.update_node, "delete_node": self.delete_node,
            "add_edge": self.add_edge, "delete_edge": self.delete_edge,
        }
        # Nodes first, so edges may refer to nodes added later in the list.
        ordered = sorted(enumerate(items), key=lambda p: 0 if isinstance(p[1], dict) and p[1].get("op") == "add_node" else 1)
        for i, item in ordered:
            where = f"operations[{i}]"
            if not isinstance(item, dict) or item.get("op") not in handlers:
                raise ProposalError(f"{where}: op must be one of {', '.join(handlers)}")
            handlers[item["op"]](item, where)

    def finish(self) -> list[dict]:
        """Lays out new nodes, then returns the contract operations (adds first)."""
        layout(self.doc, self.new_nodes)
        adds = [{"type": "add_node", "node": self.node(nid)} for nid in self.new_nodes]
        edge_adds = [o for o in self.ops if o["type"] == "add_edge"]
        others = [o for o in self.ops if o["type"] != "add_edge"]
        return others + adds + edge_adds


def layout(doc: dict, new_ids: list[str]) -> None:
    """Gives new nodes positions: layered top-down, existing nodes stay put."""
    nodes = {n["id"]: n for n in doc["nodes"]}
    new = [nid for nid in new_ids if nid in nodes]
    if not new:
        return
    parents: dict[str, list[str]] = {nid: [] for nid in nodes}
    for e in doc["edges"]:
        if e["target"] in parents and e["source"] in nodes:
            parents[e["target"]].append(e["source"])
    placed = {nid: (nodes[nid]["position"]["x"], nodes[nid]["position"]["y"]) for nid in nodes if nid not in new}

    def free(x: float, y: float) -> tuple[float, float]:
        step = 0
        while any(abs(px - x) < COL_GAP * 0.8 and abs(py - y) < ROW_GAP * 0.6 for px, py in placed.values()):
            step += 1
            x += COL_GAP * (step if step % 2 else -step)
        return x, y

    bottom = max((y for _, y in placed.values()), default=-ROW_GAP)
    pending = list(new)
    for _ in range(len(pending) * 2 + 1):  # parents before children where possible
        progress = False
        for nid in list(pending):
            ps = [p for p in parents[nid] if p in placed]
            if parents[nid] and not ps and any(p in pending for p in parents[nid]):
                continue
            if ps:
                xs = [placed[p][0] for p in ps]
                x, y = sum(xs) / len(xs), max(placed[p][1] for p in ps) + ROW_GAP
                if nodes[nid]["type"] == "note":
                    x, y = x + COL_GAP, y - ROW_GAP
            else:
                x, y = 0.0, bottom + ROW_GAP if placed else 0.0
            placed[nid] = free(x, y)
            bottom = max(bottom, placed[nid][1])
            pending.remove(nid)
            progress = True
        if not pending:
            break
        if not progress:  # cycle among new nodes: place the first one anyway
            nid = pending.pop(0)
            placed[nid] = free(0.0, bottom + ROW_GAP)
            bottom = placed[nid][1]
    for nid in new:
        nodes[nid]["position"] = {"x": round(placed[nid][0]), "y": round(placed[nid][1])}


def check_graph(doc: dict) -> None:
    """Same rules the app enforces (src/graph/validateGraph.ts and the schemas)."""
    ids: set[str] = set()
    for n in doc["nodes"]:
        if n["id"] in ids:
            raise ProposalError(f"duplicate id {n['id']!r}")
        ids.add(n["id"])
        if n["type"] not in NODE_TYPES or not n["label"].strip():
            raise ProposalError(f"bad node {n['id']!r}")
        if not all(isinstance(n["position"][k], (int, float)) and math.isfinite(n["position"][k]) for k in "xy"):
            raise ProposalError(f"bad position on {n['id']!r}")
    types = {n["id"]: n["type"] for n in doc["nodes"]}
    for e in doc["edges"]:
        if e["id"] in ids:
            raise ProposalError(f"duplicate id {e['id']!r}")
        ids.add(e["id"])
        if e["source"] not in types or e["target"] not in types:
            raise ProposalError(f"edge {e['id']!r} points at a missing node")
        if "sourceHandle" in e and e["sourceHandle"] not in SOURCE_PINS[types[e["source"]]]:
            raise ProposalError(f"edge {e['id']!r} uses a pin its source doesn't have")
        if "targetHandle" in e and e["targetHandle"] not in TARGET_PINS[types[e["target"]]]:
            raise ProposalError(f"edge {e['id']!r} uses a pin its target doesn't have")


def empty_document(session_id: str) -> dict:
    return {"schemaVersion": 1, "id": f"dsh-{session_id.removeprefix('session-')[:8]}",
            "revision": 0, "nodes": [], "edges": []}


def make_proposal(reply: dict, graph: dict | None, session_id: str, message_ids: list[str]) -> tuple[dict | None, dict]:
    """Turns a parsed model reply into (proposal or None if no change, new graph)."""
    summary = reply.get("summary") if isinstance(reply.get("summary"), str) else ""
    if graph is None:
        builder = GraphBuilder(empty_document(session_id), message_ids)
        nodes, edges = reply.get("nodes"), reply.get("edges", [])
        if not isinstance(nodes, list) or not isinstance(edges, list):
            raise ProposalError("nodes and edges must be lists")
        builder.apply([{**n, "op": "add_node"} if isinstance(n, dict) else n for n in nodes]
                      + [{**e, "op": "add_edge"} if isinstance(e, dict) else e for e in edges])
        builder.finish()
        doc = builder.doc
        check_graph(doc)
        if not doc["nodes"]:
            return None, graph or doc
        return envelope("document", summary or "Flowchart from the DSH conversation", document=doc), doc

    builder = GraphBuilder(graph, message_ids)
    builder.apply(reply.get("operations", []))
    ops = builder.finish()
    check_graph(builder.doc)
    if not ops:
        return None, graph
    new_graph = {**builder.doc, "revision": graph["revision"] + 1}
    batch = {"id": short_id("batch"), "baseRevision": graph["revision"], "operations": ops}
    return envelope("batch", summary or "Update from the DSH conversation", batch=batch), new_graph


# ======================================================================
# State and main loop
# ======================================================================

def load_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_state(state: dict) -> None:
    STATE_DIR.mkdir(exist_ok=True)
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, STATE_FILE)


def pick_session(session: str | None) -> Path | None:
    sessions = dsh_reader.find_sessions()
    if session:
        return next((p for p in sessions if p.parent.name == session), None)
    return sessions[0] if sessions else None


def process(path: Path, state: dict, *, dry_run: bool, reply_file: Path | None) -> bool:
    """Handles finished turns not seen yet. Returns True if a proposal was written."""
    turns = dsh_reader.read_turns(path)
    if not turns:
        return False
    session_id = turns[0].session_id
    entry = state.get(session_id, {"cursor": -1, "graph": None})
    fresh = [t for t in turns if t.end_seq > entry["cursor"]]
    if not fresh:
        return False

    graph = entry["graph"]
    prompt = build_prompt(turns if graph is None else fresh, graph)
    message_ids = [mid for t in fresh for mid in t.message_ids]
    print(f"{session_id}: {len(fresh)} new turn(s) -> asking for a {'new graph' if graph is None else 'change'}",
          flush=True)
    if dry_run:
        print("----- system -----\n" + SYSTEM_PROMPT + "\n----- prompt -----\n" + prompt, flush=True)
        return False

    retry_note = ""
    for attempt in (1, 2):
        text = reply_file.read_text(encoding="utf-8") if reply_file else call_deepseek(prompt, retry_note=retry_note)
        try:
            proposal, new_graph = make_proposal(parse_reply(text), graph, session_id, message_ids)
            break
        except ProposalError as err:
            if attempt == 2 or reply_file:
                print(f"  model reply rejected: {err} (saved in {LAST_REPLY_FILE.relative_to(PROJECT)})",
                      file=sys.stderr, flush=True)
                return False
            print(f"  model reply rejected ({err}); asking again", flush=True)
            retry_note = str(err)

    state[session_id] = {"cursor": fresh[-1].end_seq, "graph": new_graph}
    save_state(state)
    if proposal is None:
        print("  no changes proposed", flush=True)
        return False
    write_atomically(proposal)
    detail = (f"{len(proposal['document']['nodes'])} nodes" if proposal["kind"] == "document"
              else f"{len(proposal['batch']['operations'])} change(s)")
    print(f"  wrote {OUTPUT.relative_to(PROJECT)}: {proposal['summary']} ({detail})", flush=True)
    return True


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--once", action="store_true", help="handle new turns once, then exit")
    p.add_argument("--session", help="follow this session id instead of the newest one")
    p.add_argument("--interval", type=float, default=3.0, help="seconds between checks (default 3)")
    p.add_argument("--dry-run", action="store_true", help="print the prompt; no API call, nothing written")
    p.add_argument("--reply-file", type=Path, help="use this file as the model's reply (testing)")
    p.add_argument("--reset", action="store_true", help="forget all sessions and graphs first")
    args = p.parse_args()

    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8")
    load_env_file()
    if args.reset and STATE_FILE.exists():
        STATE_FILE.unlink()
        print("Forgot all sessions; the next turn proposes a new graph.")
    state = {} if args.dry_run else load_state()

    last_stamp = None
    if not args.once:
        print(f"Watching {dsh_reader.dsh_home() / 'sessions'} (Ctrl+C to stop)", flush=True)
    while True:
        path = pick_session(args.session)
        if path is None:
            if args.once:
                sys.exit(f"No DSH session found{' named ' + args.session if args.session else ''}.")
        else:
            st = path.stat()
            stamp = (path, st.st_mtime, st.st_size)
            if stamp != last_stamp:
                last_stamp = stamp
                try:
                    process(path, state, dry_run=args.dry_run, reply_file=args.reply_file)
                except (RuntimeError, OSError, ValueError) as err:
                    print(f"  error: {err}", file=sys.stderr, flush=True)
                    last_stamp = None  # try again next time
        if args.once:
            return
        time.sleep(args.interval)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
