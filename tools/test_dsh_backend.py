"""Offline tests for tools/dsh_backend.py (no API calls).

    python -m unittest discover -s tools
"""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dsh_backend as b  # noqa: E402
import dsh_reader  # noqa: E402

FIRST_REPLY = """Here you go:
```json
{"summary": "Checking whether the DSH web app is running",
 "nodes": [
   {"id": "ask", "type": "input", "label": "User asks: is it running?"},
   {"id": "Check Port", "type": "process", "label": "Check port 3080", "description": "Get-NetTCPConnection"},
   {"id": "listening", "type": "decision", "label": "Port listening?"},
   {"id": "yes", "type": "output", "label": "Report: running"},
   {"id": "no", "type": "output", "label": "Report: not running"},
   {"id": "risk", "type": "note", "label": "Port may be another app"}
 ],
 "edges": [
   {"source": "ask", "target": "Check Port"},
   {"source": "Check Port", "target": "listening"},
   {"source": "listening", "target": "yes", "label": "Yes"},
   {"source": "listening", "target": "no", "label": "No"},
   {"source": "Check Port", "target": "risk"}
 ]}
```"""


def first_graph():
    reply = b.parse_reply(FIRST_REPLY)
    return b.make_proposal(reply, None, "session-826a2316-xyz", ["m1", "m2"])


class DocumentProposal(unittest.TestCase):
    def test_builds_valid_document(self):
        proposal, graph = first_graph()
        self.assertEqual(proposal["kind"], "document")
        doc = proposal["document"]
        self.assertEqual(doc["revision"], 0)
        self.assertEqual(len(doc["nodes"]), 6)
        self.assertEqual(len(doc["edges"]), 5)
        ids = {n["id"] for n in doc["nodes"]}
        self.assertIn("check-port", ids)  # slugged
        self.assertTrue(all(n["origin"] == "ai" and n["sourceMessageIds"] == ["m1", "m2"] for n in doc["nodes"]))
        b.check_graph(doc)
        self.assertEqual(graph, doc)

    def test_decision_branches_use_different_pins(self):
        proposal, _ = first_graph()
        pins = [e["sourceHandle"] for e in proposal["document"]["edges"] if e["source"] == "listening"]
        self.assertEqual(sorted(pins), ["bottom", "right"])

    def test_layout_has_no_overlaps_and_flows_down(self):
        proposal, _ = first_graph()
        pos = {n["id"]: n["position"] for n in proposal["document"]["nodes"]}
        coords = [(p["x"], p["y"]) for p in pos.values()]
        self.assertEqual(len(coords), len(set(coords)))
        self.assertLess(pos["ask"]["y"], pos["check-port"]["y"])
        self.assertLess(pos["listening"]["y"], pos["yes"]["y"])

    def test_empty_reply_means_no_proposal(self):
        proposal, _ = b.make_proposal({"summary": "", "nodes": [], "edges": []}, None, "session-x", [])
        self.assertIsNone(proposal)

    def test_edge_from_output_turns_new_node_into_process(self):
        reply = {"nodes": [{"id": "a", "type": "output", "label": "A"}, {"id": "b", "type": "output", "label": "B"}],
                 "edges": [{"source": "a", "target": "b"}]}
        proposal, _ = b.make_proposal(reply, None, "session-x", [])
        types = {n["id"]: n["type"] for n in proposal["document"]["nodes"]}
        self.assertEqual(types, {"a": "process", "b": "output"})

    def test_bad_replies_are_rejected(self):
        for bad in ["no json here", '{"nodes": "x"}', '{"nodes": [{"id": "a", "type": "blob", "label": "A"}]}',
                    '{"nodes": [{"id": "a", "type": "process", "label": ""}]}',
                    '{"nodes": [{"id": "a", "type": "process", "label": "A"}], "edges": [{"source": "a", "target": "zz"}]}']:
            with self.subTest(bad=bad), self.assertRaises(b.ProposalError):
                b.make_proposal(b.parse_reply(bad), None, "session-x", [])


class BatchProposal(unittest.TestCase):
    def test_batch_against_previous_graph(self):
        _, graph = first_graph()
        reply = {"summary": "Add a restart step", "operations": [
            {"op": "add_edge", "source": "restart", "target": "Check Port", "label": "Retry"},
            {"op": "add_node", "id": "restart", "type": "process", "label": "Restart DSH"},
            {"op": "update_node", "id": "no", "label": "Report: down", "description": "Then offer a restart"},
            {"op": "delete_node", "id": "risk"},
        ]}
        proposal, new_graph = b.make_proposal(reply, graph, "session-x", ["m3"])
        batch = proposal["batch"]
        self.assertEqual(batch["baseRevision"], 0)
        self.assertEqual(new_graph["revision"], 1)
        kinds = [o["type"] for o in batch["operations"]]
        self.assertEqual(kinds, ["update_node", "delete_node", "add_node", "add_edge"])
        upd = batch["operations"][0]
        self.assertEqual(upd["patch"]["label"], "Report: down")
        self.assertEqual(upd["patch"]["sourceMessageIds"], ["m1", "m2", "m3"])
        self.assertNotIn("risk", {n["id"] for n in new_graph["nodes"]})
        self.assertFalse(any("risk" in (e["source"], e["target"]) for e in new_graph["edges"]))
        b.check_graph(new_graph)

    def test_unknown_ids_rejected(self):
        _, graph = first_graph()
        with self.assertRaises(b.ProposalError):
            b.make_proposal({"operations": [{"op": "delete_node", "id": "nope"}]}, graph, "s", [])
        with self.assertRaises(b.ProposalError):
            b.make_proposal({"operations": [{"op": "rename", "id": "ask"}]}, graph, "s", [])

    def test_no_change_means_no_proposal(self):
        _, graph = first_graph()
        proposal, same = b.make_proposal({"summary": "", "operations": []}, graph, "s", [])
        self.assertIsNone(proposal)
        self.assertIs(same, graph)
        proposal, _ = b.make_proposal({"operations": [{"op": "update_node", "id": "ask", "label": "User asks: is it running?"}]},
                                      graph, "s", [])
        self.assertIsNone(proposal)

    def test_cannot_draw_edge_out_of_existing_output(self):
        _, graph = first_graph()
        with self.assertRaises(b.ProposalError):
            b.make_proposal({"operations": [{"op": "add_edge", "source": "yes", "target": "ask"}]}, graph, "s", [])

    def test_locked_nodes_are_left_alone(self):
        _, graph = first_graph()
        graph = json.loads(json.dumps(graph))
        next(n for n in graph["nodes"] if n["id"] == "ask")["locked"] = True
        with self.assertRaises(b.ProposalError):
            b.make_proposal({"operations": [{"op": "delete_node", "id": "ask"}]}, graph, "s", [])


class Prompt(unittest.TestCase):
    def test_prompt_contains_transcript_and_graph(self):
        turn = dsh_reader.Turn("session-x", 1, "completed", 0, 5, 0, 0,
                               messages=[dsh_reader.Message("m1", "user", "check if running")])
        self.assertIn("check if running", b.build_prompt([turn], None))
        _, graph = first_graph()
        prompt = b.build_prompt([turn], graph)
        self.assertIn("listening [decision] Port listening?", prompt)
        self.assertIn("e-listening-yes", prompt)


if __name__ == "__main__":
    unittest.main()
