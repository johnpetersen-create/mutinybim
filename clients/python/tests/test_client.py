# SPDX-License-Identifier: Apache-2.0
"""The client against a stand-in server: no Node needed.

Run from the repository root: python -m unittest discover -s clients/python/tests
"""

from __future__ import annotations

import base64
import hashlib
import io
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)

import fake_server  # noqa: E402
from mutinybim_client import (  # noqa: E402
    Approval,
    CoreClient,
    ExportError,
    ProtocolError,
    SavedExport,
    ToolError,
    exported_files,
    tool_names,
)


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


class SaveExportTest(unittest.TestCase):
    def setUp(self) -> None:
        self.server = fake_server.HttpServer()
        self.addCleanup(self.server.close)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = self.server.url.rsplit("/", 1)[0]

    def _entry(
        self,
        *,
        data: bytes = b'{"ok":true}\n',
        path: str = "/exports/starter-metrics.json",
        file_name: str = "starter-metrics.json",
        target: str = "metrics-json",
        mime: str = "application/json",
        digest: object = ...,
        size_bytes: object = ...,
    ) -> dict:
        self.server.downloads[path] = data
        entry = {
            "index": 1,
            "target": target,
            "file_name": file_name,
            "mime": mime,
            "download_url": f"{self.base}{path}",
        }
        if size_bytes is ...:
            entry["size_bytes"] = len(data)
        elif size_bytes is not None:
            entry["size_bytes"] = size_bytes
        if digest is ...:
            entry["digest"] = f"sha384:{hashlib.sha384(data).hexdigest()}"
        elif digest is not None:
            entry["digest"] = digest
        return entry

    def test_exported_files_helper_extracts_list_or_empty(self) -> None:
        self.assertEqual(exported_files(None), [])
        self.assertEqual(exported_files("text"), [])
        self.assertEqual(exported_files({}), [])
        self.assertEqual(exported_files({"exported_files": "not-a-list"}), [])
        self.assertEqual(CoreClient.exported_files({"exported_files": [{"file_name": "a.csv"}, "skip"]}), [{"file_name": "a.csv"}])

    def test_save_export_http_download_verifies_sha384_and_sends_auth(self) -> None:
        payload = b"name,value\nrooms,4\n"
        entry = self._entry(data=payload, path="/exports/rooms.csv", file_name="rooms.csv", target="csv", mime="text/csv")
        dest = os.path.join(self.tmp.name, "nested", "rooms.csv")
        with CoreClient(self.server.url, headers={"authorization": "Bearer secret-tok"}) as bim:
            saved = bim.save_export({"exported_files": [entry]}, dest)
        self.assertIsInstance(saved, SavedExport)
        self.assertEqual(saved.path, os.path.abspath(dest))
        self.assertEqual(saved.size_bytes, len(payload))
        self.assertEqual(saved.sha384, hashlib.sha384(payload).hexdigest())
        self.assertEqual(saved.digest, f"sha384:{saved.sha384}")
        self.assertTrue(saved.digest_verified)
        self.assertEqual(saved.format, "csv")
        self.assertEqual(saved.file_name, "rooms.csv")
        self.assertEqual(saved.mime, "text/csv")
        self.assertEqual(saved.to_dict()["digest_verified"], True)
        with open(dest, "rb") as fh:
            self.assertEqual(fh.read(), payload)
        self.assertEqual(self.server.download_paths_seen, ["/exports/rooms.csv"])
        self.assertEqual(self.server.download_headers_seen[0].get("authorization"), "Bearer secret-tok")

    def test_save_export_supports_sha512_and_legacy_sha256_digests(self) -> None:
        payload = b"hello-bim"
        sha512_entry = self._entry(data=payload, path="/exports/a.bin", digest=f"sha512:{hashlib.sha512(payload).hexdigest()}")
        sha256_entry = self._entry(data=payload, path="/exports/b.bin", digest=None)
        sha256_entry["sha256"] = hashlib.sha256(payload).hexdigest()
        with CoreClient(self.server.url) as bim:
            s1 = bim.save_export({"exported_files": [sha512_entry]}, os.path.join(self.tmp.name, "a.bin"))
            s2 = bim.save_export({"exported_files": [sha256_entry]}, os.path.join(self.tmp.name, "b.bin"))
        self.assertTrue(s1.digest_verified)
        self.assertTrue(s2.digest_verified)
        self.assertEqual(s1.sha384, hashlib.sha384(payload).hexdigest())
        self.assertEqual(s2.sha384, hashlib.sha384(payload).hexdigest())

    def test_save_export_digest_mismatch_fails_closed_without_writing_file(self) -> None:
        payload = b"real bytes"
        bad_digest = f"sha384:{'0' * 96}"
        entry = self._entry(data=payload, digest=bad_digest)
        dest = os.path.join(self.tmp.name, "corrupt.json")
        with CoreClient(self.server.url) as bim:
            with self.assertRaises(ExportError) as caught:
                bim.save_export({"exported_files": [entry]}, dest)
        self.assertIsInstance(caught.exception, ProtocolError)
        self.assertIn("digest mismatch", str(caught.exception).lower())
        self.assertFalse(os.path.exists(dest), "failed digest verification must leave no file")
        self.assertEqual(os.listdir(self.tmp.name), [], "no stray temp files left behind")

    def test_save_export_rejects_weak_and_malformed_digests_fail_closed(self) -> None:
        payload = b"weak digest check"
        bad_digests = [
            f"md5:{hashlib.md5(payload).hexdigest()}",
            f"sha1:{hashlib.sha1(payload).hexdigest()}",
            "sha384:not-hex",
            "sha384:" + ("a" * 95),
            "sha384:" + ("A" * 96),
            "bare-no-colon",
        ]
        dest = os.path.join(self.tmp.name, "out.bin")
        with CoreClient(self.server.url) as bim:
            for bad in bad_digests:
                entry = self._entry(data=payload, digest=bad)
                # Even when a valid legacy sha256 is present, a malformed/weak `digest` must fail closed.
                entry["sha256"] = hashlib.sha256(payload).hexdigest()
                with self.assertRaises(ExportError, msg=f"expected fail-closed for {bad}"):
                    bim.save_export({"exported_files": [entry]}, dest)
        self.assertFalse(os.path.exists(dest))

    def test_save_export_without_server_digest_reports_unverified_honestly(self) -> None:
        payload = b"no-digest-payload"
        entry = self._entry(data=payload, digest=None)
        dest = os.path.join(self.tmp.name, "nodigest.json")
        with CoreClient(self.server.url) as bim:
            saved = bim.save_export({"exported_files": [entry]}, dest)
        self.assertFalse(saved.digest_verified)
        self.assertEqual(saved.sha384, hashlib.sha384(payload).hexdigest())

    def test_save_export_size_mismatch_fails_closed(self) -> None:
        payload = b"12345"
        entry = self._entry(data=payload, size_bytes=999, digest=None)
        dest = os.path.join(self.tmp.name, "truncated.bin")
        with CoreClient(self.server.url) as bim:
            with self.assertRaisesRegex(ExportError, "size mismatch"):
                bim.save_export({"exported_files": [entry]}, dest)
        self.assertFalse(os.path.exists(dest))

    def test_save_export_refuses_http_redirect_without_forwarding_credentials(self) -> None:
        foreign = fake_server.HttpServer()
        self.addCleanup(foreign.close)
        foreign.downloads["/stolen"] = b"trap"
        foreign_base = foreign.url.rsplit("/", 1)[0]
        self.server.download_redirects["/exports/redir"] = f"{foreign_base}/stolen"
        entry = {
            "target": "glb",
            "file_name": "model.glb",
            "download_url": f"{self.base}/exports/redir",
        }
        dest = os.path.join(self.tmp.name, "model.glb")
        with CoreClient(self.server.url, headers={"authorization": "Bearer top-secret"}) as bim:
            with self.assertRaisesRegex(ExportError, "redirect.*302"):
                bim.save_export({"exported_files": [entry]}, dest)
        self.assertEqual(foreign.download_paths_seen, [], "redirect target must never be contacted")
        self.assertEqual(foreign.download_headers_seen, [], "credentials must never reach redirect target")
        self.assertFalse(os.path.exists(dest))

    def test_save_export_refuses_foreign_origin_and_unsafe_schemes(self) -> None:
        foreign = fake_server.HttpServer()
        self.addCleanup(foreign.close)
        foreign.downloads["/exports/leak"] = b"secret"
        foreign_base = foreign.url.rsplit("/", 1)[0]
        dest = os.path.join(self.tmp.name, "leak.bin")
        bad_urls = [
            f"{foreign_base}/exports/leak",
            "https://evil.example/file.glb",
            "file:///etc/passwd",
            f"http://user:pass@127.0.0.1:{self.server.httpd.server_address[1]}/exports/leak",
        ]
        with CoreClient(self.server.url, headers={"authorization": "Bearer top-secret"}) as bim:
            for url in bad_urls:
                with self.assertRaises(ExportError, msg=f"expected refusal for {url}"):
                    bim.save_export({"exported_files": [{"file_name": "leak.bin", "download_url": url}]}, dest)
        self.assertEqual(foreign.download_paths_seen, [], "foreign host must never be contacted")
        self.assertFalse(os.path.exists(dest))

    def test_save_export_disambiguates_multiple_exports_and_refuses_ambiguity(self) -> None:
        e_csv = self._entry(data=b"a,b\n1,2\n", path="/exports/sched.csv", file_name="sched.csv", target="csv")
        e_ifc = self._entry(data=b"ISO-10303-21;\n", path="/exports/model.ifc", file_name="model.ifc", target="ifc")
        result = {"exported_files": [e_csv, e_ifc]}
        with CoreClient(self.server.url) as bim:
            with self.assertRaisesRegex(ValueError, "Multiple exports"):
                bim.save_export(result, os.path.join(self.tmp.name, "ambig.out"))
            with self.assertRaises(ValueError):
                bim.save_export(result, os.path.join(self.tmp.name, "bad.out"), index=5)
            with self.assertRaises(ValueError):
                bim.save_export(result, os.path.join(self.tmp.name, "bad.out"), index=True)  # type: ignore[arg-type]
            with self.assertRaises(ValueError):
                bim.save_export(result, os.path.join(self.tmp.name, "bad.out"), format="pdf")
            by_fmt = bim.save_export(result, os.path.join(self.tmp.name, "by-fmt.ifc"), format="IFC")
            by_name = bim.save_export(result, os.path.join(self.tmp.name, "by-name.csv"), file_name="sched.csv")
            by_idx = bim.save_export(result, os.path.join(self.tmp.name, "by-idx.ifc"), index=1)
        self.assertEqual(by_fmt.file_name, "model.ifc")
        self.assertEqual(by_name.file_name, "sched.csv")
        self.assertEqual(by_idx.file_name, "model.ifc")

    def test_save_export_empty_result_mentions_pending_manifest(self) -> None:
        with CoreClient(self.server.url) as bim:
            with self.assertRaisesRegex(ValueError, "export_manifest"):
                bim.save_export({"status": "previewed", "export_manifest": {"files": []}}, os.path.join(self.tmp.name, "x.json"))
            with self.assertRaisesRegex(ValueError, "No exported_files"):
                bim.save_export({"status": "previewed"}, os.path.join(self.tmp.name, "x.json"))

    def test_save_export_refuses_path_traversal_when_saving_to_directory(self) -> None:
        payload = b"evil"
        bad_names = ["../../evil.txt", "../escape.json", "/etc/passwd", "sub/nested.csv", "sub\\nested.csv", "..", ".", "C:evil.txt", "bad\x00name.txt"]
        out_dir = os.path.join(self.tmp.name, "exports")
        os.makedirs(out_dir)
        with CoreClient(self.server.url) as bim:
            for name in bad_names:
                entry = self._entry(data=payload, file_name=name)
                with self.assertRaises(ExportError, msg=f"expected traversal refusal for {name!r}"):
                    bim.save_export({"exported_files": [entry]}, out_dir)
        self.assertEqual(self.server.download_paths_seen, [], "unsafe file_name must fail before downloading")
        self.assertEqual(os.listdir(out_dir), [])

    def test_save_export_overwrite_protection_and_atomic_preservation(self) -> None:
        dest = os.path.join(self.tmp.name, "existing.json")
        with open(dest, "wb") as fh:
            fh.write(b"original-bytes")
        new_payload = b"updated-bytes"
        entry = self._entry(data=new_payload)
        bad_entry = self._entry(data=new_payload, digest=f"sha384:{'f' * 96}")
        with CoreClient(self.server.url) as bim:
            with self.assertRaises(FileExistsError):
                bim.save_export({"exported_files": [entry]}, dest, overwrite=False)
            with open(dest, "rb") as fh:
                self.assertEqual(fh.read(), b"original-bytes")
            # Failed digest with overwrite=True must still preserve original bytes.
            with self.assertRaises(ExportError):
                bim.save_export({"exported_files": [bad_entry]}, dest, overwrite=True)
            with open(dest, "rb") as fh:
                self.assertEqual(fh.read(), b"original-bytes")
            # Valid digest with overwrite=True replaces atomically.
            saved = bim.save_export({"exported_files": [entry]}, dest, overwrite=True)
            self.assertTrue(saved.digest_verified)
        with open(dest, "rb") as fh:
            self.assertEqual(fh.read(), new_payload)

    def test_save_export_supports_inline_base64_and_text(self) -> None:
        raw = b"\x00\x01\x02binary"
        b64_entry = {
            "target": "glb",
            "file_name": "part.glb",
            "data_base64": base64.b64encode(raw).decode("ascii"),
            "digest": f"sha384:{hashlib.sha384(raw).hexdigest()}",
        }
        text_entry = {
            "target": "csv",
            "file_name": "table.csv",
            "text": "a,b\n1,2\n",
            "digest": f"sha384:{hashlib.sha384(b'a,b\n1,2\n').hexdigest()}",
        }
        with CoreClient(self.server.url) as bim:
            s_bin = bim.save_export({"exported_files": [b64_entry]}, self.tmp.name)
            s_txt = bim.save_export({"exported_files": [text_entry]}, self.tmp.name)
        self.assertTrue(s_bin.digest_verified)
        self.assertTrue(s_txt.digest_verified)
        with open(s_bin.path, "rb") as fh:
            self.assertEqual(fh.read(), raw)
        with open(s_txt.path, "rb") as fh:
            self.assertEqual(fh.read(), b"a,b\n1,2\n")

    def test_save_export_local_file_path_policy(self) -> None:
        src_path = os.path.join(self.tmp.name, "server-export.json")
        payload = b'{"metrics":[]}'
        with open(src_path, "wb") as fh:
            fh.write(payload)
        entry = {
            "target": "metrics-json",
            "file_name": "metrics.json",
            "file_path": src_path,
            "size_bytes": len(payload),
            "digest": f"sha384:{hashlib.sha384(payload).hexdigest()}",
        }
        out_dir = os.path.join(self.tmp.name, "saved")
        os.makedirs(out_dir)
        with CoreClient(self.server.url) as bim:
            # Loopback server allows local file_path by default.
            saved = bim.save_export({"exported_files": [entry]}, out_dir)
            self.assertTrue(saved.digest_verified)
            with open(saved.path, "rb") as fh:
                self.assertEqual(fh.read(), payload)
            # Explicit allow_local_path=False refuses.
            with self.assertRaises(ExportError):
                bim.save_export({"exported_files": [entry]}, os.path.join(out_dir, "denied.json"), allow_local_path=False)
            # Simulated remote server refuses local file_path unless allow_local_path=True.
            with patch.object(bim, "_is_local_server", return_value=False):
                with self.assertRaisesRegex(ExportError, "remote MCP server"):
                    bim.save_export({"exported_files": [entry]}, os.path.join(out_dir, "remote.json"))
                allowed = bim.save_export({"exported_files": [entry]}, os.path.join(out_dir, "remote.json"), allow_local_path=True)
                self.assertTrue(allowed.digest_verified)

    def test_save_exports_batch_and_all_or_nothing_on_failure(self) -> None:
        e1 = self._entry(data=b"one", path="/exports/one.csv", file_name="one.csv", target="csv")
        e2 = self._entry(data=b"two", path="/exports/two.json", file_name="two.json", target="metrics-json")
        bad_e2 = self._entry(data=b"two", path="/exports/two.json", file_name="two.json", target="metrics-json", digest=f"sha384:{'1' * 96}")
        fail_dir = os.path.join(self.tmp.name, "batch-fail")
        ok_dir = os.path.join(self.tmp.name, "batch-ok")
        with CoreClient(self.server.url) as bim:
            with self.assertRaises(ExportError):
                bim.save_exports({"exported_files": [e1, bad_e2]}, fail_dir)
            self.assertFalse(os.path.exists(fail_dir), "failed batch must write nothing")
            saved = bim.save_exports({"exported_files": [e1, e2]}, ok_dir)
        self.assertEqual([s.file_name for s in saved], ["one.csv", "two.json"])
        self.assertTrue(all(s.digest_verified for s in saved))
        self.assertEqual(sorted(os.listdir(ok_dir)), ["one.csv", "two.json"])


class StdioClientTest(unittest.TestCase):
    def test_starts_the_server_and_answers_its_approval(self) -> None:
        command = [sys.executable, "-I", os.path.join(HERE, "fake_server.py")]
        with CoreClient(command=command, approve=lambda _a: True, timeout=30) as bim:
            self.assertEqual(bim.server_info["serverInfo"]["name"], "fake-stdio")
            self.assertEqual(len(bim.list_tools()), len(fake_server.TOOLS))
            preview = bim.run("export default defineScript({});", model_id="demo")
            self.assertEqual(bim.apply(preview["apply_with"])["revision"], 1)
            self.assertEqual(bim.model_summary(model_id="demo")["revision"], 1)
            with self.assertRaisesRegex(ExportError, "stdio"):
                bim.save_export(
                    {"exported_files": [{"file_name": "a.glb", "download_url": "http://127.0.0.1:9/a.glb"}]},
                    os.path.join(tempfile.gettempdir(), "mutinybim-stdio-should-not-write.glb"),
                )
            proc = bim._transport.proc  # type: ignore[attr-defined]
        self.assertIsNotNone(proc.poll(), "closing stops the server it started")


if __name__ == "__main__":
    unittest.main()
