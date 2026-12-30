# SPDX-License-Identifier: Apache-2.0
"""The client against a stand-in server: no Node needed.

Run from the repository root: python -m unittest discover -s clients/python/tests
"""

from __future__ import annotations

import io
import os
import sys
import unittest
from unittest.mock import patch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)

import fake_server  # noqa: E402
from mutinybim_client import Approval, CoreClient, ProtocolError, ToolError, tool_names  # noqa: E402


class HttpClientTest(unittest.TestCase):
    def setUp(self) -> None:
        self.server = fake_server.HttpServer()
        self.addCleanup(self.server.close)

    def test_does_not_forward_session_headers_on_redirect(self) -> None:
        url = self.server.url.rsplit("/", 1)[0] + "/redirect"
        with self.assertRaisesRegex(ProtocolError, "302"):
            CoreClient(url, headers={"authorization": "Bearer example"})

    def test_connects_and_lists_tools(self) -> None:
        with CoreClient(self.server.url, headers={"authorization": "Bearer t0ken"}) as bim:
            self.assertEqual(bim.server_info["serverInfo"]["name"], "fake")
            self.assertIn("bim_run_script", tool_names(bim.list_tools()))
        later = self.server.headers_seen[1:]
        self.assertTrue(later and all(h.get("mcp-session-id") for h in later), "every request after initialize names the session")
        self.assertTrue(all(h.get("mcp-protocol-version") == "2025-06-18" for h in later))
        self.assertTrue(all(h.get("authorization") == "Bearer t0ken" for h in self.server.headers_seen), "the token header goes on every request")
        self.assertEqual(len(self.server.deleted), 1, "closing ends the session")

    def test_tool_answers_are_plain_dicts(self) -> None:
        with CoreClient(self.server.url) as bim:
            self.assertEqual(bim.model_summary(model_id="demo"), {"modelId": "demo", "revision": 0, "elementCount": 1})

    def test_a_tool_error_raises_with_its_words(self) -> None:
        with CoreClient(self.server.url) as bim:
            with self.assertRaises(ToolError) as caught:
                bim.model_summary()
        self.assertEqual(caught.exception.tool, "bim_model_summary")
        self.assertIn("model_id is required", caught.exception.text)

    def test_run_sends_source_text_and_only_previews(self) -> None:
        with CoreClient(self.server.url) as bim:
            preview = bim.run("export default defineScript({});", values={"rooms": 2}, model_id="demo")
            self.assertEqual(preview["status"], "previewed")
            self.assertEqual(bim.model_summary(model_id="demo")["revision"], 0, "a preview saves nothing")
        run = self.server.model.calls[0]
        self.assertEqual(run["name"], "bim_run_script")
        self.assertEqual(run["arguments"], {"model_id": "demo", "script": {"source": "export default defineScript({});"}, "values": {"rooms": 2}})
        self.assertNotIn("bim_apply_output", [c["name"] for c in self.server.model.calls], "run never applies")

    def test_apply_lands_only_when_the_person_approves(self) -> None:
        asked = []

        def approve(approval: Approval) -> bool:
            asked.append(approval)
            return True

        with CoreClient(self.server.url, approve=approve) as bim:
            preview = bim.run("export default defineScript({});", model_id="demo")
            landed = bim.apply(preview["apply_with"])
            self.assertEqual(landed, {"status": "saved", "revision": 1, "message": "Saved as Rev 1."})
        self.assertEqual(len(asked), 1)
        self.assertEqual(self.server.streams_opened, 1, "the question came on the session's own stream")
        self.assertIn('land "Draw two rooms"', asked[0].message)
        self.assertEqual(asked[0].requested_schema["required"], ["approve"])
        apply = self.server.model.calls[-1]
        self.assertEqual(apply["arguments"], preview["apply_with"]["args"], "apply sends the preview's own apply_with")

    def test_without_an_approver_no_core_write_reaches_the_server(self) -> None:
        # A local auto server or a branch rule can save without sending a question.
        with CoreClient(self.server.url) as bim:
            preview = bim.run("export default defineScript({});", model_id="demo")
            with self.assertRaises(ValueError):
                bim.apply(preview["apply_with"])
            with self.assertRaises(ValueError):
                bim.save_part_type()
            with self.assertRaises(ValueError):
                bim.call("bim_apply_output", preview["apply_with"]["args"])
        self.assertEqual([c["name"] for c in self.server.model.calls], ["bim_run_script"])
        self.assertEqual(self.server.model.revision, 0)

    def test_only_explicit_true_approves(self) -> None:
        with CoreClient(self.server.url, approve=lambda _: "no") as bim:  # type: ignore[arg-type]
            preview = bim.run("export default defineScript({});", model_id="demo")
            self.assertEqual(bim.apply(preview["apply_with"])["status"], "not_approved")
            self.assertEqual(bim.model_summary(model_id="demo")["revision"], 0)

    def test_explicit_decline_reaches_the_server(self) -> None:
        with CoreClient(self.server.url, approve=lambda _: False) as bim:
            preview = bim.run("export default defineScript({});", model_id="demo")
            answer = bim.apply(preview["apply_with"])
            self.assertEqual(answer["status"], "not_approved")
            self.assertIn("declined", answer["message"])
            self.assertEqual(bim.model_summary(model_id="demo")["revision"], 0)
            self.assertEqual(len(bim.approvals), 1, "the question is kept for the record")

    def test_an_unanswered_approval_lands_nothing_and_declines_nothing(self) -> None:
        with CoreClient(self.server.url, approve=lambda _a: None) as bim:
            preview = bim.run("export default defineScript({});", model_id="demo")
            answer = bim.apply(preview["apply_with"])
        self.assertEqual(answer["status"], "not_approved")
        self.assertIn("without an answer", answer["message"])
        self.assertEqual(self.server.model.revision, 0)

    def test_a_pending_apply_is_read_again_with_the_same_call(self) -> None:
        self.server.model.slow_saves = 2
        asked = []
        with CoreClient(self.server.url, approve=lambda a: asked.append(a) or True, poll_s=0.01) as bim:
            preview = bim.run("export default defineScript({});", model_id="demo")
            landed = bim.apply(preview["apply_with"])
        self.assertEqual(landed["status"], "saved")
        applies = [c for c in self.server.model.calls if c["name"] == "bim_apply_output"]
        self.assertEqual(len(applies), 3, "asked once, then read twice")
        self.assertTrue(all(c["arguments"] == preview["apply_with"]["args"] for c in applies), "every read sends exactly the same call")
        self.assertEqual(len(asked), 1, "the person is asked once")
        self.assertEqual(self.server.model.revision, 1, "it lands once")

    def test_pending_retries_snapshot_the_json_before_asking(self) -> None:
        self.server.model.slow_saves = 1

        def approve(_: Approval) -> bool:
            preview["apply_with"]["args"]["script"]["id"] = "changed_later"
            return True

        with CoreClient(self.server.url, approve=approve, poll_s=0.01) as bim:
            preview = bim.run("export default defineScript({});", model_id="demo")
            self.assertEqual(bim.apply(preview["apply_with"])["status"], "saved")
        applies = [c["arguments"] for c in self.server.model.calls if c["name"] == "bim_apply_output"]
        self.assertEqual([a["script"]["id"] for a in applies], ["scr_1", "scr_1"])
        self.assertEqual(self.server.model.revision, 1)

    def test_apply_rejects_a_changed_target_and_incomplete_envelopes(self) -> None:
        with CoreClient(self.server.url, approve=lambda _: True) as bim:
            envelope = bim.run("export default defineScript({});", model_id="demo")["apply_with"]
            with self.assertRaises(TypeError):
                bim.apply(envelope, model_id="other")
            for invalid in ({"args": envelope["args"]}, {"tool": "bim_apply_output"}, {**envelope, "args": None}):
                with self.assertRaises(ValueError):
                    bim.apply(invalid)
        self.assertEqual([c["name"] for c in self.server.model.calls], ["bim_run_script"])

    def test_poll_interval_cannot_extend_the_wait_budget(self) -> None:
        self.server.model.slow_saves = 1
        with CoreClient(self.server.url, approve=lambda _: True, wait_s=0.01, poll_s=0.02) as bim:
            preview = bim.run("export default defineScript({});", model_id="demo")
            self.assertEqual(bim.apply(preview["apply_with"])["status"], "pending")
        self.assertEqual(len([c for c in self.server.model.calls if c["name"] == "bim_apply_output"]), 1)

    def test_bad_json_and_closed_sessions_raise_protocol_errors(self) -> None:
        with CoreClient(self.server.url) as bim:
            for kind, data in (("application/json", b"{"), ("text/event-stream", b"data: {")):
                response = io.BytesIO(data)
                response.headers = {"content-type": kind}  # type: ignore[attr-defined]
                with patch.object(bim._transport, "_post", return_value=response):
                    with self.assertRaises(ProtocolError):
                        bim.model_summary(model_id="demo")
            with patch.object(bim._transport, "_post", side_effect=TimeoutError("timed out")):
                with self.assertRaises(ProtocolError):
                    bim.model_summary(model_id="demo")
        count = len(self.server.headers_seen)
        with self.assertRaises(ProtocolError):
            bim.model_summary(model_id="demo")
        self.assertEqual(len(self.server.headers_seen), count, "no new request after close")

    def test_wait_false_returns_the_pending_answer(self) -> None:
        self.server.model.slow_saves = 1
        with CoreClient(self.server.url, approve=lambda _a: True) as bim:
            preview = bim.run("export default defineScript({});", model_id="demo")
            self.assertEqual(bim.apply(preview["apply_with"], wait=False)["status"], "pending")

    def test_apply_refuses_anything_but_a_preview(self) -> None:
        with CoreClient(self.server.url, approve=lambda _a: True) as bim:
            with self.assertRaises(ValueError):
                bim.apply({"model_id": "demo"})
            with self.assertRaises(ValueError):
                bim.apply({"tool": "bim_save_part_type", "args": {}})
        self.assertEqual(self.server.model.calls, [])

    def test_plain_json_answers_work_too(self) -> None:
        server = fake_server.HttpServer(json_responses=True)
        self.addCleanup(server.close)
        with CoreClient(server.url) as bim:
            self.assertEqual(bim.reference(example="print-proof")["example"], "print-proof")

    def test_an_unknown_address_says_so(self) -> None:
        with self.assertRaises(ProtocolError) as caught:
            CoreClient(self.server.url.replace("/mcp", "/nope"))
        self.assertIn("/nope", str(caught.exception))

    def test_url_or_command_not_both(self) -> None:
        with self.assertRaises(ValueError):
            CoreClient()
        with self.assertRaises(ValueError):
            CoreClient(self.server.url, command=["node"])


class StdioClientTest(unittest.TestCase):
    def test_starts_the_server_and_answers_its_approval(self) -> None:
        command = [sys.executable, "-I", os.path.join(HERE, "fake_server.py")]
        with CoreClient(command=command, approve=lambda _a: True, timeout=30) as bim:
            self.assertEqual(bim.server_info["serverInfo"]["name"], "fake-stdio")
            self.assertEqual(len(bim.list_tools()), len(fake_server.TOOLS))
            preview = bim.run("export default defineScript({});", model_id="demo")
            self.assertEqual(bim.apply(preview["apply_with"])["revision"], 1)
            self.assertEqual(bim.model_summary(model_id="demo")["revision"], 1)
            proc = bim._transport.proc  # type: ignore[attr-defined]
        self.assertIsNotNone(proc.poll(), "closing stops the server it started")


if __name__ == "__main__":
    unittest.main()
