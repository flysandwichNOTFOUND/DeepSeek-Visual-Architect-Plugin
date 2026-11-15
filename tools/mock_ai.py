"""Mock AI backend: writes AI proposals for the flowchart app to pick up.

Stand-in for the future Python backend (scrape -> build graph changes -> write
JSON). It writes public/ai-output/latest.json in the format defined by
src/graph/aiOutput.schema.ts. With "Watch AI output" on, the app shows each new
file as a proposal you can apply or dismiss.

Standard library only. Examples (run from the dsh-live-flowchart folder):

    python tools/mock_ai.py                     # propose changes to the starter graph
    python tools/mock_ai.py --base-revision 3   # same, but made from revision 3
    python tools/mock_ai.py --document examples/checkout-flow.json   # propose a whole graph
    python tools/mock_ai.py --invalid           # write a broken file (to see the errors)
    python tools/mock_ai.py --clear             # remove the file
"""

from __future__ import annotations

import argparse
import json
import os
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
OUTPUT = PROJECT / "public" / "ai-output" / "latest.json"
SCHEMA_VERSION = 1


def short_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def envelope(kind: str, summary: str, **payload: object) -> dict:
    """Fields every AI output file has. `id` must be unique per proposal."""
    return {
        "schemaVersion": SCHEMA_VERSION,
        "id": short_id("proposal"),
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "summary": summary,
        "kind": kind,
        **payload,
    }


def starter_graph_batch(base_revision: int) -> dict:
    """Changes for the app's starter graph: add an error path for invalid input."""
    error_node = short_id("error")
    return envelope(
        "batch",
        "Add an error path for invalid input",
        batch={
            "id": short_id("batch"),
            "baseRevision": base_revision,
            "operations": [
                {
                    "type": "add_node",
                    "node": {
                        "id": error_node,
                        "type": "output",
                        "label": "Return error",
                        "description": "Tells the user what was wrong with the request.",
                        "position": {"x": 260, "y": 300},
                        "origin": "ai",
                        "sourceMessageIds": ["mock-msg-1"],
                    },
                },
                {
                    "type": "add_edge",
                    "edge": {
                        "id": short_id("edge"),
                        "source": "valid",
                        "sourceHandle": "right",
                        "target": error_node,
                        "label": "No",
                        "origin": "ai",
                        "sourceMessageIds": ["mock-msg-1"],
                    },
                },
                {
                    "type": "update_node",
                    "id": "handle",
                    "patch": {"description": "Runs only for valid requests.", "sourceMessageIds": ["mock-msg-1"]},
                },
            ],
        },
    )


def document_proposal(path: Path) -> dict:
    document = json.loads(path.read_text(encoding="utf-8"))
    return envelope("document", f"New graph from {path.name}", document=document)


def write_atomically(data: object) -> None:
    """Write to a temp file, then swap it in, so the app never reads half a file."""
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=OUTPUT.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(data, file, indent=2)
            file.write("\n")
        os.replace(tmp, OUTPUT)
    except BaseException:
        os.unlink(tmp)
        raise


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base-revision", type=int, default=0, help="graph revision the proposal is made from")
    parser.add_argument("--document", type=Path, help="propose this graph document as a whole new graph")
    parser.add_argument("--invalid", action="store_true", help="write a file that breaks the contract")
    parser.add_argument("--clear", action="store_true", help="delete the AI output file")
    args = parser.parse_args()

    if args.clear:
        OUTPUT.unlink(missing_ok=True)
        print(f"Removed {OUTPUT.relative_to(PROJECT)}")
        return

    if args.invalid:
        data: object = {"schemaVersion": 1, "id": short_id("proposal"), "kind": "batch", "batch": {"operations": "oops"}}
    elif args.document:
        data = document_proposal(args.document)
    else:
        data = starter_graph_batch(args.base_revision)

    write_atomically(data)
    print(f"Wrote {OUTPUT.relative_to(PROJECT)} ({data['id'] if isinstance(data, dict) else ''})")


if __name__ == "__main__":
    main()
