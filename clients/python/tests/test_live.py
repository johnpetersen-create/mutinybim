# SPDX-License-Identifier: Apache-2.0
"""The client against the real core tool server, started from this repository.

Needs Node and the repository's install. Runs only with MUTINYBIM_LIVE=1:

    MUTINYBIM_LIVE=1 python -m unittest discover -s clients/python/tests

MUTINYBIM_LIVE_PORT picks the server's port (default: any free port).
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from typing import List, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "examples"))

from mutinybim_client import CORE_TOOLS, Approval, CoreClient, exported_files, tool_names  # noqa: E402
import preview_print_proof as example  # noqa: E402
from preview_print_proof import preview_print_proof  # noqa: E402
from save_export import run_and_save_metrics_export  # noqa: E402

LIVE = os.environ.get("MUTINYBIM_LIVE") == "1"
MODEL = "demo"


class Server:
    """The core tool server on Streamable HTTP, with an in-memory model server."""

    def __init__(self) -> None:
        node = shutil.which("node")
        if node is None:
            raise unittest.SkipTest("Node is not on PATH.")
        port = os.environ.get("MUTINYBIM_LIVE_PORT", "0")
        self.proc = subprocess.Popen(
            [node, "packages/bim-mcp/bin/mutinybim-mcp.mjs", "--http", "--port", port, "--model", MODEL],
            cwd=REPO,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        self.log: List[str] = []
        found = threading.Event()
        self.url: Optional[str] = None

        def read() -> None:
            assert self.proc.stderr is not None
            for raw in self.proc.stderr:
                line = raw.decode("utf-8", "replace").rstrip()
                self.log.append(line)
                match = re.search(r"serving streamable HTTP at (http://\S+?);", line)
                if match:
                    self.url = match.group(1)
                    found.set()
            found.set()

        threading.Thread(target=read, daemon=True).start()
        if not found.wait(timeout=240) or self.url is None:
            self.close()
            raise RuntimeError("The tool server did not start:\n" + "\n".join(self.log[-20:]))

    def close(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        if self.proc.stderr is not None:
            self.proc.stderr.close()


class ExampleTest(unittest.TestCase):
    def test_terminal_apply_requires_a_server_that_will_ask(self) -> None:
        for policy in ({"approval_asks": "not_asked"}, {"approval_asks": "every_time", "lands_without_approval": True}):
            preview = {**policy, "apply_with": {"tool": "bim_apply_output", "args": {"model_id": "demo"}}}
            with patch.object(example, "CoreClient") as client, patch.object(example, "preview_print_proof", return_value=preview):
                with patch.object(sys, "argv", ["preview_print_proof.py", "--apply"]):
                    with self.assertRaisesRegex(SystemExit, "interactive approval"):
                        example.main()
                client.return_value.__enter__.return_value.apply.assert_not_called()


@unittest.skipUnless(LIVE, "set MUTINYBIM_LIVE=1 to run against the real tool server")
class LiveTest(unittest.TestCase):
    server: Server

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = Server()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.close()

    def url(self) -> str:
        assert self.server.url is not None
        return self.server.url

    def test_1_every_core_tool_has_a_method(self) -> None:
        with CoreClient(self.url()) as bim:
            listed = tool_names(bim.list_tools())
        self.assertLessEqual(len(listed), 10, "the core pack stays at ten tools or fewer")
        for name in CORE_TOOLS:
            self.assertIn(name, listed)

    def test_2_a_declined_change_lands_nothing(self) -> None:
        with CoreClient(self.url(), approve=lambda _: False) as bim:  # Exercise an explicit server-side decline.
            before = bim.model_summary(model_id=MODEL)["revision"]
            source = bim.reference(example="print-proof")["source"]
            preview = bim.run(source, model_id=MODEL)
            answer = bim.apply(preview["apply_with"])
            self.assertEqual(answer["status"], "not_approved")
            self.assertTrue(answer["nothing_changed"])
            self.assertEqual(len(bim.approvals), 1, "the server asked")
        with CoreClient(self.url()) as fresh:
            self.assertEqual(fresh.model_summary(model_id=MODEL)["revision"], before)

    def test_3_check_preview_approve_and_read_back(self) -> None:
        asked: List[Approval] = []

        def approve(approval: Approval) -> bool:
            asked.append(approval)
            return True

        with CoreClient(self.url(), approve=approve) as bim:
            before = bim.model_summary(model_id=MODEL)
            printed = io.StringIO()
            with contextlib.redirect_stdout(printed):
                preview = preview_print_proof(bim, MODEL)
            out = printed.getvalue()
            self.assertIn("Would create 12, edit 0, delete 0", out)
            self.assertIn("- Sheet A-901: 2 label collision(s), 3 note overhang(s)", out)
            self.assertEqual(bim.model_summary(model_id=MODEL)["revision"], before["revision"], "a preview saves nothing")
            self.assertEqual(asked, [], "nothing is asked before apply")
            landed = bim.apply(preview["apply_with"])
            self.assertEqual(landed["status"], "saved")
            self.assertEqual(landed["verification"]["verdict"], "verified")
            self.assertEqual(len(asked), 1)
            self.assertIn("Print a plan on a sheet and proof it against the model", asked[0].message)
        with CoreClient(self.url()) as fresh:
            after = fresh.model_summary(model_id=MODEL)
            self.assertEqual(after["revision"], landed["revision"])
            self.assertEqual(after["countsByKind"].get("space", 0), before["countsByKind"].get("space", 0) + 2)
            spaces = fresh.query_elements(model_id=MODEL, kinds=["space"])
            self.assertIn("Storage", str(spaces))
            self.assertIsInstance(fresh.validation_issues(model_id=MODEL), (dict, list))

    def test_4_read_only_export_and_save_export(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            dest = os.path.join(tmp_dir, "starter-metrics.json")
            with CoreClient(self.url()) as bim:
                before = bim.model_summary(model_id=MODEL)["revision"]
                printed = io.StringIO()
                with contextlib.redirect_stdout(printed):
                    saved = run_and_save_metrics_export(bim, MODEL, dest)
                self.assertEqual(bim.model_summary(model_id=MODEL)["revision"], before, "read-only export saves no model edit")
                self.assertTrue(saved.digest_verified)
                self.assertEqual(saved.format, "metrics-json")
                self.assertEqual(saved.file_name, "starter-metrics.json")
                with open(saved.path, "rb") as fh:
                    raw = fh.read()
                self.assertEqual(len(raw), saved.size_bytes)
                self.assertEqual(hashlib.sha384(raw).hexdigest(), saved.sha384)
                parsed = json.loads(raw.decode("utf-8"))
                self.assertEqual(parsed["modelId"], MODEL)
                self.assertEqual(parsed["set"]["id"], "starter-metrics")

                # Re-running save_export into an existing path refuses overwrite by default.
                source = bim.reference(example="metrics-package")["source"]
                result = bim.run(source, model_id=MODEL)
                self.assertEqual(len(exported_files(result)), 1)
                with self.assertRaises(FileExistsError):
                    bim.save_export(result, dest, overwrite=False)
                replaced = bim.save_export(result, dest, overwrite=True)
                self.assertTrue(replaced.digest_verified)


if __name__ == "__main__":
    unittest.main()
