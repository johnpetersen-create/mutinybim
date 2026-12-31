# SPDX-License-Identifier: Apache-2.0
"""A thin Python client for the MutinyBIM core tool server.

It speaks the Model Context Protocol to the core server (`packages/bim-mcp`),
over Streamable HTTP or stdio, using only the Python standard library. It
carries TypeScript kit scripts as text and returns the tools' own JSON as
plain dicts. It adds no tool and no second schema.

Review the preview and obtain permission before calling `apply`. Configure
`approve` for the server's MCP approval questions. Some servers and branches
can save without asking. Without an approver this client refuses core writes.

    from mutinybim_client import CoreClient

    with CoreClient("http://127.0.0.1:3333/mcp") as bim:
        print(bim.model_summary(model_id="demo"))
"""

from __future__ import annotations

import base64
from dataclasses import dataclass
import hashlib
import hmac
import http.client
import json
import ntpath
import os
import queue
import re
import socket
import stat
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, Iterable, Iterator, List, Mapping, Optional, Sequence, Tuple, Union

__all__ = [
    "CoreClient",
    "ToolError",
    "ProtocolError",
    "ExportError",
    "SavedExport",
    "Approval",
    "ask_in_terminal",
    "exported_files",
    "tool_names",
    "CORE_TOOLS",
]

PROTOCOL_VERSION = "2025-06-18"
CLIENT_INFO = {"name": "mutinybim-python-client", "version": "0.1.0"}

#: The core tools this client has a method for. `call` reaches any tool the server lists.
CORE_TOOLS = (
    "bim_script_reference",
    "bim_check_output",
    "bim_run_script",
    "bim_apply_output",
    "bim_save_part_type",
    "bim_model_summary",
    "bim_query_elements",
    "bim_inspect_network",
    "bim_validation_issues",
)

Json = Dict[str, Any]
#: A script: its TypeScript source as text, or the tools' own script object ({"source": ...}, {"key", "version"} or {"id", "replace"}).
Script = Union[str, Mapping[str, Any], None]


class ProtocolError(Exception):
    """The server's answer was not what the protocol says, or the connection failed."""


class ExportError(ProtocolError):
    """An exported file could not be fetched, verified, or safely written."""


class ToolError(Exception):
    """A tool answered with an error. `text` is the tool's own words."""

    def __init__(self, tool: str, text: str) -> None:
        super().__init__(f"{tool}: {text}")
        self.tool = tool
        self.text = text


@dataclass(frozen=True)
class SavedExport:
    """Metadata for one exported file saved to disk."""

    path: str
    size_bytes: int
    sha384: str
    digest_verified: bool
    format: Optional[str] = None
    file_name: Optional[str] = None
    mime: Optional[str] = None
    digest: str = ""

    def __post_init__(self) -> None:
        if not self.digest:
            object.__setattr__(self, "digest", f"sha384:{self.sha384}")

    def to_dict(self) -> Json:
        """Plain dict representation, convenient for notebooks and JSON logs."""
        return {
            "path": self.path,
            "size_bytes": self.size_bytes,
            "sha384": self.sha384,
            "digest": self.digest,
            "digest_verified": self.digest_verified,
            "format": self.format,
            "file_name": self.file_name,
            "mime": self.mime,
        }


class Approval:
    """What the server asks the person before a change lands: its `message`, and the form it wants."""

    def __init__(self, message: str, requested_schema: Mapping[str, Any]) -> None:
        self.message = message
        self.requested_schema = requested_schema

    def __repr__(self) -> str:
        return f"Approval(message={self.message!r})"


#: Answers an approval: True lands the change, False declines it, None leaves it unanswered.
Approver = Callable[[Approval], Optional[bool]]


def ask_in_terminal(approval: Approval) -> Optional[bool]:
    """An approver that prints the server's question and reads y or n from the terminal."""
    print(approval.message)
    answer = input("Approve this change? [y/N] ").strip().lower()
    return answer in ("y", "yes")


def _check_message(value: Any, where: str) -> Json:
    if not isinstance(value, dict) or value.get("jsonrpc") != "2.0":
        raise ProtocolError(f"{where}: not a JSON-RPC 2.0 message: {str(value)[:200]}")
    return value


class _Transport:
    """Sends one JSON-RPC message, and yields the messages that come back for a request."""

    def request(self, message: Json) -> Iterator[Json]:
        raise NotImplementedError

    def notify(self, message: Json) -> None:
        raise NotImplementedError

    def answer(self, message: Json) -> None:
        """Sends the client's answer to a request the server made."""
        raise NotImplementedError

    def listen(self, serve: Callable[[Json], Json]) -> None:
        """Starts answering requests the server sends outside any call of ours (stdio has one channel: nothing to do)."""

    def close(self) -> None:
        raise NotImplementedError


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """The configured MCP endpoint alone may receive credentials or session headers."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


class _HttpTransport(_Transport):
    """Streamable HTTP: each request is a POST, answered with JSON or a stream of server-sent events."""

    def __init__(self, url: str, headers: Optional[Mapping[str, str]], timeout: float) -> None:
        self.url = url
        self.headers = dict(headers or {})
        self.opener = urllib.request.build_opener(_NoRedirect())
        self.timeout = timeout
        self.session_id: Optional[str] = None
        self.protocol_version: Optional[str] = None
        self.listening: Optional[threading.Thread] = None
        self.closed = threading.Event()

    def _headers(self, accept: str) -> Dict[str, str]:
        headers = {"accept": accept, **self.headers}
        if self.session_id:
            headers["mcp-session-id"] = self.session_id
        if self.protocol_version:
            headers["mcp-protocol-version"] = self.protocol_version
        return headers

    def listen(self, serve: Callable[[Json], Json]) -> None:
        """Opens the session's own event stream (a GET). The server sends its approval questions there."""

        def run() -> None:
            failures = 0
            while not self.closed.is_set() and failures < 3:
                req = urllib.request.Request(self.url, headers=self._headers("text/event-stream"), method="GET")
                try:
                    with self.opener.open(req, timeout=self.timeout) as res:
                        for got in _read_events(res):
                            if self.closed.is_set():
                                return
                            failures = 0
                            if "method" in got and "id" in got:
                                reply = serve(got)
                                if not self.closed.is_set():
                                    self.answer(reply)
                        failures += 1  # Even a successful GET can end without an event.
                except urllib.error.HTTPError as err:
                    err.close()
                    if err.code in (400, 404, 405):
                        return  # This server has no stream for the session: it asks inside calls only.
                    failures += 1
                except socket.timeout:
                    continue  # An idle approval stream can be quiet for a whole request timeout.
                except (urllib.error.URLError, OSError, ProtocolError, ValueError):
                    failures += 1
                if not self.closed.is_set():
                    self.closed.wait(0.5 * failures)

        self.listening = threading.Thread(target=run, name="mutinybim-session-stream", daemon=True)
        self.listening.start()

    def _post(self, message: Json) -> Any:
        headers = {"content-type": "application/json", **self._headers("application/json, text/event-stream")}
        req = urllib.request.Request(self.url, data=json.dumps(message).encode("utf-8"), headers=headers, method="POST")
        try:
            res = self.opener.open(req, timeout=self.timeout)
        except urllib.error.HTTPError as err:
            body = err.read().decode("utf-8", "replace")
            raise ProtocolError(f"POST {self.url} answered {err.code}: {_error_text(body)}") from None
        except urllib.error.URLError as err:
            raise ProtocolError(f"Could not reach {self.url}: {err.reason}") from None
        session = res.headers.get("mcp-session-id")
        if session and not self.session_id:
            self.session_id = session
        return res

    def request(self, message: Json) -> Iterator[Json]:
        try:
            yield from self._receive(message)
        except (OSError, http.client.HTTPException, UnicodeError) as err:
            raise ProtocolError(f"Could not read the server response: {err}") from None

    def _receive(self, message: Json) -> Iterator[Json]:
        res = self._post(message)
        with res:
            kind = (res.headers.get("content-type") or "").split(";")[0].strip().lower()
            if kind == "text/event-stream":
                yield from _read_events(res)
            elif kind == "application/json":
                try:
                    body = json.loads(res.read().decode("utf-8"))
                except ValueError:
                    raise ProtocolError("The server returned invalid JSON.") from None
                for one in body if isinstance(body, list) else [body]:
                    yield _check_message(one, self.url)
            else:
                raise ProtocolError(f"{self.url} answered with content type {kind or 'none'}, not JSON or an event stream.")

    def notify(self, message: Json) -> None:
        self._post(message).close()

    def answer(self, message: Json) -> None:
        self._post(message).close()

    def close(self) -> None:
        self.closed.set()
        if self.session_id:
            req = urllib.request.Request(self.url, headers=self._headers("application/json"), method="DELETE")
            try:
                self.opener.open(req, timeout=self.timeout).close()
            except (urllib.error.URLError, OSError):
                pass  # The session ends with the server either way.
            self.session_id = None
        if self.listening is not None:
            self.listening.join(timeout=5)
            # The reader owns the response. Closing it here can block on its readline lock.


def _error_text(body: str) -> str:
    try:
        parsed = json.loads(body)
        if isinstance(parsed, dict) and isinstance(parsed.get("error"), dict):
            return str(parsed["error"].get("message", body))
    except ValueError:
        pass
    return body[:500]


def _read_events(res: Any) -> Iterator[Json]:
    """Reads server-sent events and yields each JSON-RPC message in them."""
    data: List[str] = []
    while True:
        raw = res.readline()
        if not raw:
            break
        line = raw.decode("utf-8").rstrip("\r\n")
        if line == "":
            if data:
                text = "\n".join(data)
                data = []
                try:
                    yield _check_message(json.loads(text), "event stream")
                except ValueError:
                    raise ProtocolError(f"An event was not JSON: {text[:200]}") from None
            continue
        if line.startswith(":"):
            continue
        field, _, value = line.partition(":")
        if value.startswith(" "):
            value = value[1:]
        if field == "data":
            data.append(value)
    if data:
        try:
            yield _check_message(json.loads("\n".join(data)), "event stream")
        except ValueError:
            raise ProtocolError("The last event was not JSON.") from None


class _StdioTransport(_Transport):
    """Starts the server as a child process and speaks one JSON message per line on its stdin and stdout."""

    def __init__(self, command: Sequence[str], cwd: Optional[str], timeout: float, stderr: Any) -> None:
        self.timeout = timeout
        self.proc = subprocess.Popen(
            list(command),
            cwd=cwd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=stderr,
        )
        self.inbox: "queue.Queue[Optional[Json]]" = queue.Queue()
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()
        self.lock = threading.Lock()

    def _read(self) -> None:
        assert self.proc.stdout is not None
        for raw in self.proc.stdout:
            line = raw.decode("utf-8").strip()
            if not line:
                continue
            try:
                self.inbox.put(_check_message(json.loads(line), "server stdout"))
            except (ValueError, ProtocolError):
                continue  # Not protocol: the server writes logs to stderr, so this is noise.
        self.inbox.put(None)

    def _send(self, message: Json) -> None:
        assert self.proc.stdin is not None
        with self.lock:
            try:
                self.proc.stdin.write((json.dumps(message) + "\n").encode("utf-8"))
                self.proc.stdin.flush()
            except OSError as err:
                raise ProtocolError(f"The server stopped: {err}") from None

    def request(self, message: Json) -> Iterator[Json]:
        self._send(message)
        while True:
            try:
                got = self.inbox.get(timeout=self.timeout)
            except queue.Empty:
                raise ProtocolError(f"No answer from the server in {self.timeout:g} s.") from None
            if got is None:
                raise ProtocolError(f"The server stopped (exit code {self.proc.poll()}).")
            yield got

    def notify(self, message: Json) -> None:
        self._send(message)

    def answer(self, message: Json) -> None:
        self._send(message)

    def close(self) -> None:
        if self.proc.poll() is None:
            try:
                assert self.proc.stdin is not None
                self.proc.stdin.close()
                self.proc.wait(timeout=10)
            except (OSError, subprocess.TimeoutExpired):
                self.proc.kill()
                self.proc.wait()
        self.reader.join(timeout=5)
        if self.proc.stdout is not None:
            self.proc.stdout.close()


class CoreClient:
    """One session with the core tool server.

    Give a URL for Streamable HTTP (`CoreClient("http://127.0.0.1:3333/mcp")`,
    with `headers` for a token if the server needs one), or a command to start
    the server on stdio (`CoreClient(command=["node", "packages/bim-mcp/bin/mutinybim-mcp.mjs"])`).

    `approve` answers the server's approval questions. Without it, the client
    refuses to send a core apply or part save. A host can save without asking.

    `timeout` bounds one request's wait for the server, in seconds. `wait_s`
    bounds how long `run` and `apply` keep reading a `pending` answer (the
    server gives a person 30 minutes to approve), polling every `poll_s`.
    """

    def __init__(
        self,
        url: Optional[str] = None,
        *,
        command: Optional[Sequence[str]] = None,
        cwd: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        approve: Optional[Approver] = None,
        timeout: float = 300.0,
        wait_s: float = 1800.0,
        poll_s: float = 2.0,
        stderr: Any = subprocess.DEVNULL,
    ) -> None:
        if (url is None) == (command is None):
            raise ValueError("Give either url (Streamable HTTP) or command (stdio), not both or neither.")
        self._closed = False
        self.approve = approve
        self.wait_s = wait_s
        self.poll_s = poll_s
        self._next_id = 0
        self.approvals: List[Approval] = []
        if url is not None:
            self._transport: _Transport = _HttpTransport(url, headers, timeout)
        else:
            assert command is not None
            self._transport = _StdioTransport(command, cwd, timeout, stderr)
        try:
            self.server_info = self._initialize()
        except BaseException:
            self._transport.close()
            raise

    # The session.

    def __enter__(self) -> "CoreClient":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:
        """Ends the session (and stops a stdio server this client started)."""
        if not self._closed:
            self._closed = True
            self._transport.close()

    def _initialize(self) -> Json:
        result = self._request(
            "initialize",
            {"protocolVersion": PROTOCOL_VERSION, "capabilities": {"elicitation": {}}, "clientInfo": CLIENT_INFO},
        )
        version = result.get("protocolVersion")
        if not isinstance(version, str):
            raise ProtocolError(f"initialize answered without a protocol version: {str(result)[:200]}")
        if isinstance(self._transport, _HttpTransport):
            self._transport.protocol_version = version
        self._transport.notify({"jsonrpc": "2.0", "method": "notifications/initialized"})
        self._transport.listen(self._serve)
        return result

    def _request(self, method: str, params: Optional[Json] = None) -> Json:
        if self._closed:
            raise ProtocolError("This session is closed.")
        self._next_id += 1
        mine = self._next_id
        message: Json = {"jsonrpc": "2.0", "id": mine, "method": method}
        if params is not None:
            message["params"] = params
        for got in self._transport.request(message):
            if "method" in got and "id" in got:
                self._transport.answer(self._serve(got))
            elif "method" in got:
                continue  # A notification (progress, logs): nothing to answer.
            elif got.get("id") == mine:
                if "error" in got:
                    err = got["error"] if isinstance(got["error"], dict) else {}
                    raise ProtocolError(f"{method} failed: {err.get('message', got['error'])}")
                result = got.get("result")
                if not isinstance(result, dict):
                    raise ProtocolError(f"{method} answered without a result object.")
                return result
        raise ProtocolError(f"The server closed the stream before answering {method}.")

    def _serve(self, request: Json) -> Json:
        """Answers a request the server makes during a call: an approval question, or a ping."""
        rid = request["id"]
        method = request["method"]
        if method == "ping":
            return {"jsonrpc": "2.0", "id": rid, "result": {}}
        if method == "elicitation/create":
            params = request.get("params") if isinstance(request.get("params"), dict) else {}
            approval = Approval(str(params.get("message", "")), params.get("requestedSchema") or {})
            self.approvals.append(approval)
            try:
                answer = self.approve(approval) if self.approve is not None else False
            except Exception:  # noqa: BLE001 - an approver that fails has not said yes.
                answer = None
            if answer is True:
                result: Json = {"action": "accept", "content": {"approve": True}}
            elif answer is False:
                result = {"action": "decline"}
            else:
                result = {"action": "cancel"}
            return {"jsonrpc": "2.0", "id": rid, "result": result}
        return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": f"This client does not answer {method}."}}

    # Any tool.

    def list_tools(self) -> List[Json]:
        """The tools the server lists, each with its name, description and input schema."""
        tools: List[Json] = []
        cursor: Optional[str] = None
        while True:
            page = self._request("tools/list", {"cursor": cursor} if cursor else {})
            tools.extend(t for t in page.get("tools", []) if isinstance(t, dict))
            cursor = page.get("nextCursor")
            if not cursor:
                return tools

    def call(self, tool: str, arguments: Optional[Mapping[str, Any]] = None, **more: Any) -> Any:
        """Calls one tool and returns its answer: the JSON it sends, parsed, or its text if it isn't JSON.

        A tool that answers with an error raises `ToolError` with its words.
        """
        if tool in ("bim_apply_output", "bim_save_part_type") and not callable(self.approve):
            raise ValueError("Core writes need an approve callback. Obtain permission before sending the request.")
        args = {**(arguments or {}), **{k: v for k, v in more.items() if v is not None}}
        result = self._request("tools/call", {"name": tool, "arguments": args})
        texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
        first = texts[0] if texts else ""
        if result.get("isError"):
            raise ToolError(tool, "\n".join(texts) or "the tool failed without saying why")
        if "structuredContent" in result:
            return result["structuredContent"]
        try:
            return json.loads(first)
        except ValueError:
            return first

    # One method per core tool. Keyword arguments are the tool's own fields, sent as they are.

    def reference(self, **args: Any) -> Any:
        """`bim_script_reference`: the kit's index, or one `topic`, `namespace`, `command` or `example`."""
        return self.call("bim_script_reference", args)

    def check(self, script: Script = None, reads: Optional[Mapping[str, Any]] = None, **args: Any) -> Any:
        """`bim_check_output`: lint and syntax of a script, with line numbers. Runs nothing.

        `script` is the script's TypeScript source as text, or the tool's own script object.
        """
        return self.call("bim_check_output", args, script=_script(script, reads))

    def run(
        self,
        script: Script,
        values: Optional[Mapping[str, Any]] = None,
        reads: Optional[Mapping[str, Any]] = None,
        *,
        wait: bool = True,
        **args: Any,
    ) -> Any:
        """`bim_run_script`: runs a script as a preview. Saves nothing.

        `script` is the script's TypeScript source as text, or the tool's own script
        object. Read the preview, then pass its `apply_with` to `apply` only after a
        person approves. A run that renders or simulates may answer `pending`; with
        `wait` the client sends the same call again until it ends, as the tool asks.
        """
        if script is None:
            raise ValueError("run needs a script.")
        return self._until_done("bim_run_script", {**args, "script": _script(script, reads), **({"values": values} if values is not None else {})}, wait)

    def apply(self, apply_with: Mapping[str, Any], *, wait: bool = True) -> Any:
        """`bim_apply_output`: lands a preview as one undo step.

        `apply_with` is the preview's own `apply_with`. Get consent before calling:
        a server may save without elicitation. An apply still working after 40 s answers
        `pending`; with `wait` the client sends exactly the same call again to read
        its ending, as the tool asks. That joins the same apply: it never lands twice.
        """
        if (not isinstance(apply_with, Mapping) or apply_with.get("tool") != "bim_apply_output"
                or not isinstance(apply_with.get("args"), Mapping) or not apply_with["args"]):
            raise ValueError("apply takes the preview's bim_apply_output apply_with, as run returned it.")
        return self._until_done("bim_apply_output", apply_with["args"], wait)

    def _until_done(self, tool: str, args: Mapping[str, Any], wait: bool) -> Any:
        """Calls a tool, and while it answers `pending`, sends exactly the same call again."""
        # The approver or notebook can still edit nested objects during a pending call.
        args = json.loads(json.dumps(dict(args)))
        answer = self.call(tool, args)
        deadline = time.monotonic() + self.wait_s
        while wait and isinstance(answer, dict) and answer.get("status") == "pending":
            if time.monotonic() >= deadline:
                return answer
            time.sleep(min(self.poll_s, max(0, deadline - time.monotonic())))
            if time.monotonic() >= deadline:
                return answer
            answer = self.call(tool, args)
        return answer

    def save_part_type(self, **args: Any) -> Any:
        """`bim_save_part_type`: obtain permission before saving part types to the library."""
        return self.call("bim_save_part_type", args)

    def model_summary(self, **args: Any) -> Any:
        """`bim_model_summary`: counts by kind, levels, zones, systems, open issues and the revision read."""
        return self.call("bim_model_summary", args)

    def query_elements(self, **args: Any) -> Any:
        """`bim_query_elements`: elements by kind, class, area and discipline."""
        return self.call("bim_query_elements", args)

    def inspect_network(self, **args: Any) -> Any:
        """`bim_inspect_network`: one element's connected system, up to its equipment."""
        return self.call("bim_inspect_network", args)

    def validation_issues(self, **args: Any) -> Any:
        """`bim_validation_issues`: open validation issues with the elements involved."""
        return self.call("bim_validation_issues", args)

    # Export helpers.

    @staticmethod
    def exported_files(result: Any) -> List[Json]:
        """Extracts the structured `exported_files` list from a `run` or `apply` result."""
        return exported_files(result)

    def _is_local_server(self) -> bool:
        if isinstance(self._transport, _StdioTransport):
            return True
        if isinstance(self._transport, _HttpTransport):
            return _origin(self._transport.url)[1] in ("127.0.0.1", "localhost", "::1")
        return False

    def _download_export(self, url: str) -> bytes:
        if self._closed:
            raise ProtocolError("This session is closed.")
        if not isinstance(self._transport, _HttpTransport):
            raise ExportError("Cannot download an HTTP export URL on a stdio session without a trusted HTTP origin.")
        target_origin = _origin(url)
        server_origin = _origin(self._transport.url)
        if target_origin != server_origin:
            raise ExportError(
                f"Refusing cross-origin export download URL {url!r}: origin does not match MCP endpoint {self._transport.url!r}."
            )
        req = urllib.request.Request(url, headers=dict(self._transport.headers), method="GET")
        try:
            with self._transport.opener.open(req, timeout=self._transport.timeout) as res:
                return res.read()
        except urllib.error.HTTPError as err:
            body = err.read().decode("utf-8", "replace")
            err.close()
            if err.code in (301, 302, 303, 307, 308):
                raise ExportError(f"Refusing redirect ({err.code}) while downloading export from {url}.") from None
            raise ExportError(f"GET {url} answered {err.code}: {_error_text(body)}") from None
        except (urllib.error.URLError, OSError, http.client.HTTPException) as err:
            reason = err.reason if isinstance(err, urllib.error.URLError) else err
            raise ExportError(f"Could not download export from {url}: {reason}") from None

    def _read_export_bytes(self, entry: Mapping[str, Any], *, allow_local_path: Optional[bool]) -> bytes:
        download_url = _first_str(entry, "download_url", "downloadUrl")
        if download_url is not None:
            return self._download_export(download_url)

        for key in ("data_base64", "content_base64", "base64"):
            if key in entry and entry[key] is not None:
                return _decode_base64(entry[key], key)

        for key in ("data", "content"):
            if key in entry and entry[key] is not None:
                value = entry[key]
                if isinstance(value, (bytes, bytearray)):
                    return bytes(value)
                if isinstance(value, str):
                    encoding = str(entry.get("encoding") or "").strip().lower()
                    if encoding == "base64":
                        return _decode_base64(value, key)
                    if encoding and encoding not in ("utf-8", "utf8", "text"):
                        raise ExportError(f"Unsupported inline export encoding: {encoding!r}")
                    return value.encode("utf-8")
                raise ExportError(f"Export field {key!r} must be bytes or str.")

        if "text" in entry and entry["text"] is not None:
            if not isinstance(entry["text"], str):
                raise ExportError("Export field 'text' must be str.")
            return entry["text"].encode("utf-8")

        file_path = _first_str(entry, "file_path", "filePath")
        if file_path is not None:
            if self._closed:
                raise ProtocolError("This session is closed.")
            if allow_local_path is False:
                raise ExportError("Refusing local file_path export because allow_local_path=False.")
            if allow_local_path is None and not self._is_local_server():
                raise ExportError(
                    "Refusing server-supplied local file_path from a remote MCP server; "
                    "pass allow_local_path=True only if the server shares this filesystem."
                )
            if not os.path.isabs(file_path):
                raise ExportError(f"Refusing non-absolute server file_path: {file_path!r}")
            try:
                st = os.stat(file_path)
                if not stat.S_ISREG(st.st_mode):
                    raise ExportError(f"Refusing non-regular export file_path: {file_path!r}")
                with open(file_path, "rb") as fh:
                    return fh.read()
            except ExportError:
                raise
            except OSError as err:
                raise ExportError(f"Could not read local export file {file_path!r}: {err}") from None

        raise ExportError("Export entry has no download_url, inline content, or file_path.")

    def save_export(
        self,
        result: Mapping[str, Any],
        destination: Union[str, os.PathLike[str]],
        *,
        format: Optional[str] = None,
        file_name: Optional[str] = None,
        index: Optional[int] = None,
        overwrite: bool = False,
        verify_digest: bool = True,
        allow_local_path: Optional[bool] = None,
    ) -> SavedExport:
        """Saves one file from a script result's `exported_files` to `destination`.

        `destination` may be a file path or an existing directory (or a path ending
        with a separator); when saving into a directory, the server-supplied
        `file_name` is strictly validated against path traversal.

        When the result contains multiple exports, pass `format`, `file_name`, or
        0-based `index` to disambiguate. By default (`verify_digest=True`), any
        digest supplied by the server (`sha384:`, `sha512:`, or legacy `sha256:`)
        is verified before anything is written; weak (`md5`/`sha1`) or mismatched
        digests fail closed with `ExportError`.
        """
        entry = _select_export(result, format=format, file_name=file_name, index=index)
        target_path, parent_dir = _resolve_target_path(destination, entry, treat_as_dir=False)
        _preflight_destination(target_path, overwrite=overwrite)
        data = self._read_export_bytes(entry, allow_local_path=allow_local_path)
        actual_sha384, digest_verified = _verify_export_bytes(entry, data, verify_digest=verify_digest)
        _write_atomic(target_path, parent_dir, data, overwrite=overwrite)
        return SavedExport(
            path=target_path,
            size_bytes=len(data),
            sha384=actual_sha384,
            digest_verified=digest_verified,
            format=_entry_format(entry),
            file_name=_entry_file_name(entry),
            mime=_entry_mime(entry),
        )

    def save_exports(
        self,
        result: Mapping[str, Any],
        directory: Union[str, os.PathLike[str]],
        *,
        overwrite: bool = False,
        verify_digest: bool = True,
        allow_local_path: Optional[bool] = None,
    ) -> List[SavedExport]:
        """Saves every file in `exported_files(result)` into `directory`.

        All filenames, collisions, downloads, and digests are validated before any
        file is written so a failure leaves the target directory untouched.
        """
        entries = exported_files(result)
        if not entries:
            raise ValueError(_no_exports_message(result))

        planned: List[Tuple[Json, str, str]] = []
        seen_paths: Dict[str, str] = {}
        for entry in entries:
            target_path, parent_dir = _resolve_target_path(directory, entry, treat_as_dir=True)
            key = os.path.normcase(target_path)
            if key in seen_paths:
                raise ExportError(f"Duplicate export file name in batch: {_entry_file_name(entry)!r}")
            seen_paths[key] = target_path
            _preflight_destination(target_path, overwrite=overwrite)
            planned.append((entry, target_path, parent_dir))

        verified: List[Tuple[Json, str, str, bytes, str, bool]] = []
        for entry, target_path, parent_dir in planned:
            data = self._read_export_bytes(entry, allow_local_path=allow_local_path)
            actual_sha384, digest_verified = _verify_export_bytes(entry, data, verify_digest=verify_digest)
            verified.append((entry, target_path, parent_dir, data, actual_sha384, digest_verified))

        saved: List[SavedExport] = []
        for entry, target_path, parent_dir, data, actual_sha384, digest_verified in verified:
            _write_atomic(target_path, parent_dir, data, overwrite=overwrite)
            saved.append(
                SavedExport(
                    path=target_path,
                    size_bytes=len(data),
                    sha384=actual_sha384,
                    digest_verified=digest_verified,
                    format=_entry_format(entry),
                    file_name=_entry_file_name(entry),
                    mime=_entry_mime(entry),
                )
            )
        return saved


_DIGEST_HEX_LEN: Mapping[str, int] = {"sha384": 96, "sha512": 128, "sha256": 64}
_LOWER_HEX_RE = re.compile(r"^[0-9a-f]+$")


def exported_files(result: Any) -> List[Json]:
    """Extracts the structured `exported_files` entries from a `run` or `apply` result, or `[]` when absent."""
    if not isinstance(result, Mapping):
        return []
    raw = result.get("exported_files")
    if not isinstance(raw, list):
        return []
    return [dict(item) for item in raw if isinstance(item, Mapping)]


def _first_str(entry: Mapping[str, Any], *keys: str) -> Optional[str]:
    for key in keys:
        value = entry.get(key)
        if isinstance(value, str) and value != "":
            return value
    return None


def _entry_format(entry: Mapping[str, Any]) -> Optional[str]:
    return _first_str(entry, "target", "format")


def _entry_file_name(entry: Mapping[str, Any]) -> Optional[str]:
    return _first_str(entry, "file_name", "fileName")


def _entry_mime(entry: Mapping[str, Any]) -> Optional[str]:
    return _first_str(entry, "mime", "mimeType")


def _entry_size_bytes(entry: Mapping[str, Any]) -> Optional[int]:
    for key in ("size_bytes", "sizeBytes"):
        if key in entry and entry[key] is not None:
            value = entry[key]
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ExportError(f"Export field {key!r} must be a non-negative integer.")
            return value
    return None


def _no_exports_message(result: Any) -> str:
    if isinstance(result, Mapping) and result.get("export_manifest"):
        return "No exported_files in result (this preview has a pending export_manifest; approve and apply first, or run a read-only export script)."
    note = result.get("export_note") if isinstance(result, Mapping) else None
    if isinstance(note, str) and note.strip():
        return f"No exported_files in result: {note.strip()}"
    return "No exported_files found in result."


def _describe_exports(entries: Sequence[Mapping[str, Any]]) -> str:
    parts = []
    for i, item in enumerate(entries):
        fmt = _entry_format(item) or "?"
        name = _entry_file_name(item) or "?"
        parts.append(f"[{i}] {name} ({fmt})")
    return ", ".join(parts)


def _select_export(
    result: Any,
    *,
    format: Optional[str],
    file_name: Optional[str],
    index: Optional[int],
) -> Json:
    entries = exported_files(result)
    if not entries:
        raise ValueError(_no_exports_message(result))

    if index is not None:
        if isinstance(index, bool) or not isinstance(index, int):
            raise ValueError("Export index must be a 0-based integer.")
        if index < 0 or index >= len(entries):
            raise ValueError(f"Export index {index} is out of range (0..{len(entries) - 1}).")
        candidates: List[Json] = [entries[index]]
    else:
        candidates = list(entries)

    if format is not None:
        want_fmt = format.strip().lower()
        candidates = [e for e in candidates if (_entry_format(e) or "").strip().lower() == want_fmt]

    if file_name is not None:
        candidates = [e for e in candidates if _entry_file_name(e) == file_name]

    if not candidates:
        raise ValueError(f"No export matched the selector. Available exports: {_describe_exports(entries)}.")
    if len(candidates) > 1:
        raise ValueError(
            f"Multiple exports matched ({len(candidates)}). Pass format, file_name, or 0-based index to choose one. "
            f"Available exports: {_describe_exports(entries)}."
        )
    return candidates[0]


def _origin(url: str) -> Tuple[str, str, int]:
    parsed = urllib.parse.urlsplit(url)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise ExportError(f"Unsupported URL scheme {parsed.scheme!r}: only http and https are allowed.")
    if parsed.username is not None or parsed.password is not None:
        raise ExportError("Refusing URL with embedded credentials.")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ExportError(f"URL has no host: {url!r}")
    try:
        port = parsed.port
    except ValueError as err:
        raise ExportError(f"URL has an invalid port: {err}") from None
    if port is None:
        port = 443 if scheme == "https" else 80
    return (scheme, host, port)


def _decode_base64(value: Any, field: str) -> bytes:
    if not isinstance(value, (str, bytes, bytearray)):
        raise ExportError(f"Export field {field!r} must be base64 text or bytes.")
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, TypeError) as err:
        raise ExportError(f"Export field {field!r} is not valid base64: {err}") from None


def _parse_expected_digest(entry: Mapping[str, Any]) -> Optional[Tuple[str, str]]:
    if "digest" in entry and entry["digest"] is not None:
        raw = entry["digest"]
        if not isinstance(raw, str):
            raise ExportError(f"Malformed export digest: {raw!r}")
        alg, sep, hex_part = raw.partition(":")
        alg_lower = alg.lower()
        expected_len = _DIGEST_HEX_LEN.get(alg_lower)
        if not sep or expected_len is None or len(hex_part) != expected_len or not _LOWER_HEX_RE.match(hex_part):
            raise ExportError(f"Unsupported or malformed export digest: {raw!r}")
        return (alg_lower, hex_part)

    for alg in ("sha384", "sha512", "sha256"):
        if alg in entry and entry[alg] is not None:
            raw = entry[alg]
            if not isinstance(raw, str):
                raise ExportError(f"Malformed export {alg} digest: {raw!r}")
            prefix = f"{alg}:"
            hex_part = raw[len(prefix):] if raw.lower().startswith(prefix) else raw
            expected_len = _DIGEST_HEX_LEN[alg]
            if len(hex_part) != expected_len or not _LOWER_HEX_RE.match(hex_part):
                raise ExportError(f"Malformed export {alg} digest: {raw!r}")
            return (alg, hex_part)

    return None


def _verify_export_bytes(entry: Mapping[str, Any], data: bytes, *, verify_digest: bool) -> Tuple[str, bool]:
    actual_sha384 = hashlib.sha384(data).hexdigest()
    if not verify_digest:
        return (actual_sha384, False)

    expected_size = _entry_size_bytes(entry)
    if expected_size is not None and len(data) != expected_size:
        raise ExportError(f"Export size mismatch: expected {expected_size} bytes, got {len(data)}.")

    parsed = _parse_expected_digest(entry)
    if parsed is None:
        return (actual_sha384, False)

    alg, expected_hex = parsed
    actual_hex = actual_sha384 if alg == "sha384" else getattr(hashlib, alg)(data).hexdigest()
    if not hmac.compare_digest(actual_hex, expected_hex):
        raise ExportError(f"Export digest mismatch ({alg}): expected {expected_hex}, got {actual_hex}.")
    return (actual_sha384, True)


def _validate_server_file_name(name: Any) -> str:
    if not isinstance(name, str) or not name or not name.strip():
        raise ExportError("Export entry has no valid file_name for saving into a directory.")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        raise ExportError(f"Refusing unsafe export file_name with control characters: {name!r}")
    if "/" in name or "\\" in name or name in (".", ".."):
        raise ExportError(f"Refusing unsafe export file_name: {name!r}")
    if os.path.splitdrive(name)[0] or ntpath.splitdrive(name)[0]:
        raise ExportError(f"Refusing export file_name with drive prefix: {name!r}")
    if os.path.basename(name) != name or ntpath.basename(name) != name:
        raise ExportError(f"Refusing unsafe export file_name: {name!r}")
    return name


def _resolve_target_path(
    destination: Union[str, os.PathLike[str]],
    entry: Mapping[str, Any],
    *,
    treat_as_dir: bool,
) -> Tuple[str, str]:
    dest_str = os.fspath(destination)
    if not dest_str:
        raise ValueError("Destination path must not be empty.")
    ends_with_sep = dest_str.endswith(os.sep) or (os.altsep is not None and dest_str.endswith(os.altsep))
    if treat_as_dir or os.path.isdir(dest_str) or ends_with_sep:
        if os.path.lexists(dest_str) and not os.path.isdir(dest_str):
            raise ExportError(f"Destination directory is not a directory: {dest_str!r}")
        safe_name = _validate_server_file_name(_entry_file_name(entry))
        dest_dir = os.path.abspath(dest_str)
        target = os.path.join(dest_dir, safe_name)
        real_dir = os.path.realpath(dest_dir)
        real_parent = os.path.realpath(os.path.dirname(target))
        if real_parent != real_dir:
            raise ExportError(f"Refusing export path outside target directory: {safe_name!r}")
        if os.path.islink(target):
            real_target = os.path.realpath(target)
            if os.path.commonpath([real_dir, real_target]) != real_dir:
                raise ExportError(f"Refusing symlink target outside destination directory: {target!r}")
        return (target, dest_dir)

    target = os.path.abspath(dest_str)
    parent = os.path.dirname(target) or "."
    return (target, parent)


def _preflight_destination(target_path: str, *, overwrite: bool) -> None:
    if os.path.isdir(target_path):
        raise IsADirectoryError(f"Destination is a directory: {target_path}")
    if not overwrite and os.path.lexists(target_path):
        raise FileExistsError(f"Destination already exists (pass overwrite=True to replace): {target_path}")


def _write_atomic(target_path: str, parent_dir: str, data: bytes, *, overwrite: bool) -> None:
    _preflight_destination(target_path, overwrite=overwrite)
    os.makedirs(parent_dir, exist_ok=True)
    tmp_path: Optional[str] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            dir=parent_dir,
            prefix=".mutinybim-export-",
            suffix=".tmp",
            delete=False,
        ) as fh:
            tmp_path = fh.name
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        if overwrite:
            os.replace(tmp_path, target_path)
            tmp_path = None
        else:
            try:
                os.link(tmp_path, target_path)
            except FileExistsError:
                raise FileExistsError(f"Destination already exists (pass overwrite=True to replace): {target_path}") from None
            except OSError:
                # Fallback for filesystems that do not support hard links.
                if os.path.lexists(target_path):
                    raise FileExistsError(f"Destination already exists (pass overwrite=True to replace): {target_path}") from None
                os.replace(tmp_path, target_path)
                tmp_path = None
            else:
                os.unlink(tmp_path)
                tmp_path = None
    finally:
        if tmp_path is not None:
            try:
                os.unlink(tmp_path)
            except FileNotFoundError:
                pass


def _script(script: Script, reads: Optional[Mapping[str, Any]]) -> Optional[Mapping[str, Any]]:
    """A script as the tools take it: source text becomes `{"source": text}`; a script object is sent as it is."""
    if script is None:
        if reads is not None:
            raise ValueError("reads needs a script.")
        return None
    if isinstance(script, str):
        return {"source": script, **({"reads": dict(reads)} if reads is not None else {})}
    if reads is not None:
        return {**script, "reads": dict(reads)}
    return script


def tool_names(tools: Iterable[Mapping[str, Any]]) -> List[str]:
    """The names in a `list_tools` answer."""
    return [str(t.get("name")) for t in tools]
