"""Read DSH (DeepSeek Harness) conversations from its session files on disk.

First half of the Python backend (roadmap step 8): finds DSH sessions, decodes
them, and turns each finished turn into a clean transcript. The next piece
sends those turns to the model and writes proposals (see tools/mock_ai.py for
the output side). File format: docs/dsh-session-format.md.

Needs Python 3.14+ (built-in zstd). On older Python, `pip install zstandard`.

    python tools/dsh_reader.py --list              # sessions, newest first
    python tools/dsh_reader.py --dump              # finished turns of the newest session
    python tools/dsh_reader.py --dump --json       # same, as JSON
    python tools/dsh_reader.py --watch             # print each new finished turn
    python tools/dsh_reader.py --watch --reset     # forget what was already shown

Conversation text stays on this machine: it is printed, never saved. The
watch cursor (.dsh-reader-state.json) only stores session ids and numbers.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

try:  # Python 3.14+
    from compression.zstd import ZstdDecompressor as _Decompressor

    def _new_decompressor():
        return _Decompressor()

except ImportError:  # pragma: no cover - older Python
    try:
        import zstandard

        def _new_decompressor():
            return zstandard.ZstdDecompressor().decompressobj()

    except ImportError:
        sys.exit("Needs Python 3.14+ or `pip install zstandard` to read DSH sessions.")

PROJECT = Path(__file__).resolve().parent.parent
STATE_FILE = PROJECT / ".dsh-reader-state.json"
SESSION_FILE = "session.v4.jsonl.zstd"
SUPPORTED_VERSION = 4
TOOL_RESULT_PREVIEW = 300  # characters of each tool result kept in a transcript


# ---------------------------------------------------------------- locating

def dsh_home() -> Path:
    """Same order DSH uses: DSH_HOME, then ~/.dsh."""
    return Path(os.environ.get("DSH_HOME") or Path.home() / ".dsh")


def find_sessions(home: Path | None = None) -> list[Path]:
    """All session files, most recently changed first."""
    root = (home or dsh_home()) / "sessions"
    files = root.glob(f"*/session-*/{SESSION_FILE}")
    return sorted(files, key=lambda p: p.stat().st_mtime, reverse=True)


# ---------------------------------------------------------------- decoding

def decode_complete_frames(raw: bytes) -> bytes:
    """Decode the zstd frames DSH appended, stopping before an unfinished one.

    DSH appends one frame per save. While it is writing, the last frame can be
    cut short; that part is skipped and read on the next poll.
    """
    out = bytearray()
    rest = raw
    while rest:
        d = _new_decompressor()
        chunk = d.decompress(rest)
        if not d.eof:
            break  # incomplete last frame
        out += chunk
        rest = d.unused_data
    return bytes(out)


def read_events(path: Path) -> tuple[dict, list[dict]]:
    """Return (header, events). Raises ValueError on an unsupported file."""
    text = decode_complete_frames(path.read_bytes()).decode("utf-8", errors="replace")
    lines = text.split("\n")
    if not text.endswith("\n"):
        lines = lines[:-1]  # last line not finished yet
    records = []
    for line in lines:
        if not line.strip():
            continue
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            continue  # damaged line: skip it rather than lose the session
    if not records or records[0].get("type") != "session":
        raise ValueError(f"{path}: no session header")
    header = records[0]
    if header.get("version") != SUPPORTED_VERSION:
        raise ValueError(
            f"{path}: session format version {header.get('version')}, "
            f"this reader supports {SUPPORTED_VERSION}"
        )
    return header, records[1:]


# ---------------------------------------------------------------- turns

@dataclass
class Message:
    id: str
    role: str  # "user" or "assistant"
    text: str


@dataclass
class ToolUse:
    call_id: str
    name: str
    arguments: str
    result: str = ""
    is_error: bool = False


@dataclass
class Turn:
    session_id: str
    turn: int
    end_reason: str
    start_seq: int
    end_seq: int
    started_at: int  # Unix ms
    ended_at: int
    title: str = ""
    messages: list[Message] = field(default_factory=list)
    tools: list[ToolUse] = field(default_factory=list)

    @property
    def message_ids(self) -> list[str]:
        """Use these for sourceMessageIds in proposals."""
        return [m.id for m in self.messages]

    def transcript(self) -> str:
        """Plain-text version to hand to the model."""
        parts = [f"[{m.role}] {m.text}" for m in self.messages]
        for t in self.tools:
            status = " (error)" if t.is_error else ""
            parts.append(f"[tool {t.name}{status}] {t.result}")
        return "\n\n".join(parts)


def _text_of(blocks: list[dict] | None) -> str:
    """Joins `text` blocks; skips reasoning and tool-call blocks."""
    return "\n".join(
        b.get("text", "") for b in blocks or [] if b.get("type") == "text"
    ).strip()


def build_turns(header: dict, events: list[dict], *, only_finished: bool = True) -> list[Turn]:
    """Group events into turns. Unfinished turns are left out unless asked for."""
    turns: list[Turn] = []
    current: Turn | None = None
    tools_by_id: dict[str, ToolUse] = {}
    title = ""

    for ev in events:
        kind, data, seq = ev.get("type"), ev.get("data") or {}, ev.get("seq", -1)

        if kind == "session/title":
            title = data.get("title") or title
            if current:
                current.title = title
            continue

        if kind == "turn/start":
            current = Turn(
                session_id=header["id"], turn=data.get("turn", len(turns) + 1),
                end_reason="", start_seq=seq, end_seq=-1,
                started_at=ev.get("time", 0), ended_at=0, title=title,
            )
            tools_by_id = {}
            continue

        if current is None:
            continue  # events before the first turn (settings)

        if kind == "user/message":
            # Only messages a person typed; DSH injects context as user messages too.
            if (data.get("source") or {}).get("kind") == "user":
                text = _text_of(data.get("content"))
                if text:
                    current.messages.append(Message(data.get("id", ""), "user", text))

        elif kind == "assistant/message":
            msg = data.get("message") or {}
            text = _text_of(msg.get("content"))
            if text:
                current.messages.append(Message(msg.get("id", ""), "assistant", text))

        elif kind == "tool/call":
            use = ToolUse(data.get("callId", ""), data.get("name", ""), data.get("arguments", ""))
            tools_by_id[use.call_id] = use
            current.tools.append(use)

        elif kind == "tool/result":
            msg = data.get("message") or {}
            use = tools_by_id.get(msg.get("toolCallId", ""))
            if use:
                result = _text_of(msg.get("content"))
                if len(result) > TOOL_RESULT_PREVIEW:
                    result = result[:TOOL_RESULT_PREVIEW] + " …"
                use.result = result
                use.is_error = bool(msg.get("isError"))

        elif kind == "turn/end":
            current.end_seq = seq
            current.ended_at = ev.get("time", 0)
            current.end_reason = (data.get("reason") or {}).get("kind", "unknown")
            current.title = title
            turns.append(current)
            current = None

    if current is not None and not only_finished:
        turns.append(current)
    return turns


def read_turns(path: Path, *, only_finished: bool = True) -> list[Turn]:
    header, events = read_events(path)
    return build_turns(header, events, only_finished=only_finished)


# ---------------------------------------------------------------- watching

def load_state() -> dict[str, int]:
    """session id -> seq of the last turn/end already handled."""
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_state(state: dict[str, int]) -> None:
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    os.replace(tmp, STATE_FILE)


def new_turns(state: dict[str, int], home: Path | None = None) -> list[Turn]:
    """Finished turns not handled yet, oldest first. Updates `state` in place."""
    found: list[Turn] = []
    for path in find_sessions(home):
        try:
            turns = read_turns(path)
        except (OSError, ValueError) as err:
            print(f"skipped: {err}", file=sys.stderr)
            continue
        for t in turns:
            if t.end_seq > state.get(t.session_id, -1):
                found.append(t)
                state[t.session_id] = t.end_seq
    return sorted(found, key=lambda t: t.ended_at)


def watch(interval: float, home: Path | None = None) -> None:
    state = load_state()
    print(f"Watching {dsh_home() / 'sessions'} (Ctrl+C to stop)", flush=True)
    stamps: dict[Path, tuple[float, int]] = {}
    while True:
        changed = False
        for path in find_sessions(home):
            st = path.stat()
            stamp = (st.st_mtime, st.st_size)
            if stamps.get(path) != stamp:
                stamps[path] = stamp
                changed = True
        if changed:
            for t in new_turns(state, home):
                print_turn(t)
            save_state(state)
        time.sleep(interval)


# ---------------------------------------------------------------- output

def print_turn(t: Turn) -> None:
    when = time.strftime("%Y-%m-%d %H:%M", time.localtime(t.ended_at / 1000))
    print(f"=== {t.session_id} turn {t.turn} ({t.end_reason}, {when}) {t.title}")
    print(t.transcript())
    print(flush=True)


def turn_json(t: Turn) -> dict:
    return {**asdict(t), "messageIds": t.message_ids}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--list", action="store_true", help="list sessions, newest first")
    g.add_argument("--dump", nargs="?", const="", metavar="SESSION",
                   help="print finished turns (newest session, or a session id)")
    g.add_argument("--watch", action="store_true", help="print new finished turns as they happen")
    p.add_argument("--json", action="store_true", help="with --dump: print JSON")
    p.add_argument("--interval", type=float, default=2.0, help="watch poll seconds (default 2)")
    p.add_argument("--reset", action="store_true", help="with --watch: forget handled turns")
    args = p.parse_args()

    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8")

    sessions = find_sessions()
    if args.list:
        if not sessions:
            print(f"No sessions in {dsh_home() / 'sessions'}")
        for path in sessions:
            try:
                header, _ = read_events(path)
                turns = read_turns(path, only_finished=False)
                title = turns[-1].title if turns else ""
                print(f"{header['id']}  {len(turns)} turn(s)  {title}")
            except (OSError, ValueError) as err:
                print(f"skipped: {err}", file=sys.stderr)
        return

    if args.watch:
        if args.reset and STATE_FILE.exists():
            STATE_FILE.unlink()
        watch(args.interval)
        return

    if not sessions:
        sys.exit(f"No sessions in {dsh_home() / 'sessions'}")
    path = sessions[0]
    if args.dump:
        matches = [s for s in sessions if s.parent.name == args.dump]
        if not matches:
            sys.exit(f"No session named {args.dump}")
        path = matches[0]
    turns = read_turns(path)
    if args.json:
        print(json.dumps([turn_json(t) for t in turns], indent=2, ensure_ascii=False))
    else:
        for t in turns:
            print_turn(t)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
