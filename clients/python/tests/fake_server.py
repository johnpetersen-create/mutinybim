# SPDX-License-Identifier: Apache-2.0
"""A small stand-in for the core tool server, for the client's tests.

It answers the way the real server does: initialize with a session, tools as
JSON text, errors as `isError` text, and an approval question
(`elicitation/create`) inside a `bim_apply_output` call. It serves Streamable
HTTP with server-sent events, or stdio when run as a script.
"""

from __future__ import annotations

import json
import queue
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, Iterator, List, Optional

Json = Dict[str, Any]

TOOLS = [
    {"name": "bim_script_reference", "inputSchema": {"type": "object", "properties": {"example": {"type": "string"}}}},
    {"name": "bim_run_script", "inputSchema": {"type": "object", "properties": {"script": {}}, "required": ["script"]}},
    {"name": "bim_apply_output", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "bim_model_summary", "inputSchema": {"type": "object", "properties": {"model_id": {"type": "string"}}}},
]

APPROVE_SCHEMA = {"type": "object", "properties": {"approve": {"type": "boolean"}}, "required": ["approve"]}


def text(value: Any, is_error: bool = False) -> Json:
    body: Json = {"content": [{"type": "text", "text": value if isinstance(value, str) else json.dumps(value)}]}
    if is_error:
        body["isError"] = True
    return body


class Model:
    """The fake server's state: one model's revision, and every call it was sent."""

    def __init__(self) -> None:
        self.revision = 0
        self.calls: List[Json] = []
        #: How many more times a saved apply answers pending before its ending (0: answer at once).
        self.slow_saves = 0
        self.pending: Dict[str, int] = {}


def tool_call(model: Model, name: str, args: Json, ask: Callable[[str], Json]) -> Json:
    """One tool call. `ask` sends an approval question to the client and returns its answer."""
    model.calls.append({"name": name, "arguments": args})
    if name == "bim_model_summary":
        if not args.get("model_id"):
            return text("MCP error -32602: Input validation error: model_id is required", is_error=True)
        return text({"modelId": args["model_id"], "revision": model.revision, "elementCount": 1 + 2 * model.revision})
    if name == "bim_script_reference":
        return text({"example": args.get("example"), "source": "export default defineScript({ /* … */ });"})
    if name == "bim_run_script":
        script = args.get("script")
        if not isinstance(script, dict) or not script.get("source"):
            return text("Invalid input at script", is_error=True)
        apply_args = {"model_id": "demo", "base_revision": model.revision, "script": {"id": "scr_1"}, "output_hash": "sha256:x", "label": "Draw two rooms", "steps": 2, "changes": {"creates": 2, "edits": 0, "deletes": 0}, "approval": "session_allowed"}
        return text({"status": "previewed", "label": "Draw two rooms", "changes": apply_args["changes"], "report": [{"label": "2 rooms", "value": 2}], "apply_with": {"tool": "bim_apply_output", "args": apply_args}})
    if name == "bim_apply_output":
        key = json.dumps(args, sort_keys=True)
        if key in model.pending:
            # The same call again reads the apply's ending; it never lands twice.
            model.pending[key] -= 1
            if model.pending[key] > 0:
                return text({"status": "pending", "apply_id": "apply_1", "waiting_for": "saving", "message": "Not finished yet."})
            return text({"status": "saved", "revision": model.revision, "message": f"Saved as Rev {model.revision}."})
        if args.get("base_revision") != model.revision:
            return text(f"Not applied: the model is at revision {model.revision}, not {args.get('base_revision')}.", is_error=True)
        answer = ask(f'MutinyBIM wants to land "{args.get("label")}" in model demo as one undo step: 2 new, 0 changed, 0 deleted')
        result = answer.get("result", {})
        if result.get("action") == "accept" and result.get("content", {}).get("approve") is True:
            model.revision += 1
            if model.slow_saves:
                model.pending[key] = model.slow_saves
                return text({"status": "pending", "apply_id": "apply_1", "waiting_for": "saving", "message": "Not finished yet."})
            return text({"status": "saved", "revision": model.revision, "message": f"Saved as Rev {model.revision}."})
        if result.get("action") == "decline":
            return text({"status": "not_approved", "message": "Not applied: you declined it. Nothing changed.", "nothing_changed": True})
        return text({"status": "not_approved", "message": "Not applied: the approval box closed without an answer. Nothing changed.", "nothing_changed": True})
    return text(f"Unknown tool {name}", is_error=True)


class HttpServer:
    """Streamable HTTP on 127.0.0.1 with a random port. `url` is its endpoint."""

    def __init__(self, json_responses: bool = False) -> None:
        self.model = Model()
        self.json_responses = json_responses
        #: Each session's answers from the client, and the messages for its own event stream (the GET).
        self.sessions: Dict[str, "queue.Queue[Json]"] = {}
        self.outboxes: Dict[str, "queue.Queue[Optional[Json]]"] = {}
        self.streams_opened = 0
        self.deleted: List[str] = []
        self.headers_seen: List[Dict[str, str]] = []
        self.downloads: Dict[str, bytes] = {}
        self.download_redirects: Dict[str, str] = {}
        self.download_headers_seen: List[Dict[str, str]] = []
        self.download_paths_seen: List[str] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                pass

            def do_GET(self) -> None:
                if self.path in outer.download_redirects:
                    outer.download_paths_seen.append(self.path)
                    outer.download_headers_seen.append({k.lower(): v for k, v in self.headers.items()})
                    self.send_response(302)
                    self.send_header("Location", outer.download_redirects[self.path])
                    self.send_header("content-length", "0")
                    self.end_headers()
                    return
                if self.path in outer.downloads:
                    outer.download_paths_seen.append(self.path)
                    outer.download_headers_seen.append({k.lower(): v for k, v in self.headers.items()})
                    data = outer.downloads[self.path]
                    self.send_response(200)
                    self.send_header("content-type", "application/octet-stream")
                    self.send_header("content-length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                session = self.headers.get("mcp-session-id", "")
                if session not in outer.outboxes or "text/event-stream" not in self.headers.get("accept", ""):
                    return self._error(400, "No such session.")
                outer.streams_opened += 1
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.end_headers()
                self.wfile.write(b": the session's own stream\n\n")
                self.wfile.flush()
                outbox = outer.outboxes[session]
                while True:
                    message = outbox.get()
                    if message is None:
                        return
                    self.wfile.write(f"data: {json.dumps(message)}\n\n".encode())
                    self.wfile.flush()

            def do_DELETE(self) -> None:
                session = self.headers.get("mcp-session-id", "")
                outer.deleted.append(session)
                if session in outer.outboxes:
                    outer.outboxes[session].put(None)
                self.send_response(200)
                self.send_header("content-length", "0")
                self.end_headers()

            def do_POST(self) -> None:
                if self.path == "/redirect":
                    length = int(self.headers.get("content-length") or "0")
                    if length > 0:
                        self.rfile.read(length)
                    self.send_response(302)
                    self.send_header("Location", "/mcp")
                    self.send_header("content-length", "0")
                    self.end_headers()
                    return
                outer.headers_seen.append({k.lower(): v for k, v in self.headers.items()})
                if self.path != "/mcp":
                    return self._error(404, "Not found: the MCP endpoint is /mcp.")
                body = json.loads(self.rfile.read(int(self.headers["content-length"])))
                session = self.headers.get("mcp-session-id")
                if body.get("method") == "initialize":
                    session = str(uuid.uuid4())
                    outer.sessions[session] = queue.Queue()
                    outer.outboxes[session] = queue.Queue()
                    return self._json({"jsonrpc": "2.0", "id": body["id"], "result": {"protocolVersion": body["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "fake", "version": "0"}}}, session)
                if session not in outer.sessions:
                    return self._error(400, "No session: start with an initialize request (or the session ended; reconnect).")
                if "method" not in body:
                    outer.sessions[session].put(body)  # The client's answer to a question we asked.
                    return self._accepted()
                if "id" not in body:
                    return self._accepted()  # A notification.
                if body["method"] == "tools/list":
                    return self._json({"jsonrpc": "2.0", "id": body["id"], "result": {"tools": TOOLS}}, session)
                if body["method"] == "tools/call":
                    return self._stream(body, outer.sessions[session], outer.outboxes[session])
                return self._json({"jsonrpc": "2.0", "id": body["id"], "error": {"code": -32601, "message": "Method not found"}}, session)

            def _accepted(self) -> None:
                self.send_response(202)
                self.send_header("content-length", "0")
                self.end_headers()

            def _error(self, status: int, message: str) -> None:
                data = json.dumps({"jsonrpc": "2.0", "error": {"code": -32000, "message": message}, "id": None}).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _json(self, message: Json, session: Optional[str]) -> None:
                data = json.dumps(message).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                if session:
                    self.send_header("mcp-session-id", session)
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _stream(self, body: Json, answers: "queue.Queue[Json]", outbox: "queue.Queue[Optional[Json]]") -> None:
                params = body["params"]
                if outer.json_responses and params["name"] != "bim_apply_output":
                    result = tool_call(outer.model, params["name"], params.get("arguments", {}), lambda _m: {})
                    return self._json({"jsonrpc": "2.0", "id": body["id"], "result": result}, None)
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("cache-control", "no-cache")
                self.end_headers()

                def event(message: Json) -> None:
                    self.wfile.write(f"event: message\nid: {uuid.uuid4()}\ndata: {json.dumps(message)}\n\n".encode())
                    self.wfile.flush()

                self.wfile.write(b": a comment line the client skips\n\n")
                event({"jsonrpc": "2.0", "method": "notifications/progress", "params": {"progress": 1}})

                def ask(message: str) -> Json:
                    # A request tied to this call comes on its own stream...
                    event({"jsonrpc": "2.0", "id": 900, "method": "ping"})
                    pong = answers.get(timeout=10)
                    assert pong.get("id") == 900 and pong.get("result") == {}, pong
                    # ...and, as on the real server, the approval question on the session's own stream.
                    outbox.put({"jsonrpc": "2.0", "id": 901, "method": "elicitation/create", "params": {"message": message, "requestedSchema": APPROVE_SCHEMA}})
                    return answers.get(timeout=10)

                result = tool_call(outer.model, params["name"], params.get("arguments", {}), ask)
                event({"jsonrpc": "2.0", "id": body["id"], "result": result})

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}/mcp"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self) -> None:
        for outbox in self.outboxes.values():
            outbox.put(None)
        self.httpd.shutdown()
        self.httpd.server_close()


def serve_stdio() -> None:
    """The same answers on stdin and stdout, one JSON message per line."""
    model = Model()
    lines: Iterator[str] = iter(sys.stdin)

    def send(message: Json) -> None:
        sys.stdout.write(json.dumps(message) + "\n")
        sys.stdout.flush()

    def ask(message: str) -> Json:
        send({"jsonrpc": "2.0", "id": 901, "method": "elicitation/create", "params": {"message": message, "requestedSchema": APPROVE_SCHEMA}})
        return json.loads(next(lines))

    sys.stdout.write("not protocol: a stray log line\n")
    for line in lines:
        body = json.loads(line)
        if body.get("method") == "initialize":
            send({"jsonrpc": "2.0", "id": body["id"], "result": {"protocolVersion": body["params"]["protocolVersion"], "capabilities": {}, "serverInfo": {"name": "fake-stdio", "version": "0"}}})
        elif body.get("method") == "tools/list":
            send({"jsonrpc": "2.0", "id": body["id"], "result": {"tools": TOOLS}})
        elif body.get("method") == "tools/call":
            send({"jsonrpc": "2.0", "method": "notifications/message", "params": {"level": "info", "data": "working"}})
            send({"jsonrpc": "2.0", "id": body["id"], "result": tool_call(model, body["params"]["name"], body["params"].get("arguments", {}), ask)})
        elif body.get("method") == "exit-now":
            return


if __name__ == "__main__":
    serve_stdio()
