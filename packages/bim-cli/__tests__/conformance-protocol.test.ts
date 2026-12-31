/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 *
 * `mutiny conformance --profile protocol` (#2269): scripted WebSocket peer
 * checking handshake, feature negotiation, tolerant extra-field reads,
 * read round-trip health, and malformed-message error recovery.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { starterModel } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, PROTOCOL_VERSION, serverProtocol } from "@permitzip/bim-sync";
import { runMutiny, type MutinyIo } from "../src/cli";
import {
  CONFORMANCE_SUITE_VERSION,
  PROTOCOL_CONFORMANCE_CHECKS,
  runConformance,
  type ConformanceReport,
} from "../src/conformance";
import { normalizeProtocolTarget, startLoopbackSyncServer } from "../src/conformance-protocol";
import { parseModelFile } from "../src/model-file";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const statusOf = (report: ConformanceReport, id: string) => report.results.find((r) => r.id === id);

async function mutiny(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: MutinyIo = {
    repoRoot: REPO_ROOT,
    readFile: async (f) => new Uint8Array(await readFile(f)),
    readFileIfExists: async (f) => (existsSync(f) ? new Uint8Array(await readFile(f)) : null),
    writeFile: async () => {
      throw new Error("conformance writes no file");
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  const code = await runMutiny(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Minimal RFC 6455 loopback mock server so tests can inject exact protocol regressions. */
async function startMockWsServer(
  onMessage: (raw: string, send: (text: string) => void, close: () => void) => void,
): Promise<{ readonly url: string; close(): Promise<void> }> {
  const sockets = new Set<Duplex>();

  function encodeFrame(opcode: number, payload: Buffer): Buffer {
    const len = payload.length;
    let header: Buffer;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65_536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([header, payload]);
  }

  const server: Server = createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);

    let buf: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
    let closed = false;
    const send = (text: string) => {
      if (!closed && !socket.destroyed && socket.writable) socket.write(encodeFrame(0x1, Buffer.from(text, "utf8")));
    };
    const close = () => {
      if (closed) return;
      closed = true;
      sockets.delete(socket);
      if (!socket.destroyed) socket.destroy();
    };

    const drain = () => {
      while (buf.length >= 2) {
        const b0 = buf[0] ?? 0;
        const b1 = buf[1] ?? 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        const maskSize = masked ? 4 : 0;
        if (buf.length < off + maskSize + len) return;
        let payload = buf.subarray(off + maskSize, off + maskSize + len);
        if (masked) {
          const mask = buf.subarray(off, off + 4);
          const out = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) out[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
          payload = out;
        } else {
          payload = Buffer.from(payload);
        }
        buf = buf.subarray(off + maskSize + len);
        if (opcode === 0x8) {
          close();
          return;
        }
        if (opcode === 0x1) onMessage(payload.toString("utf8"), send, close);
      }
    };

    socket.on("data", (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      drain();
    });
    socket.on("close", close);
    socket.on("error", close);
    if (buf.length > 0) drain();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("mock ws server did not bind a port");

  return {
    url: `ws://127.0.0.1:${addr.port}/sync`,
    async close() {
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function validWelcome(extra: Record<string, unknown> = {}) {
  const model = starterModel("mock-protocol");
  return {
    type: "welcome",
    model,
    durableRevision: model.revision,
    protocol: serverProtocol([PROTOCOL_FEATURES.historyUndoReads]),
    ...extra,
  };
}

describe("conformance: the protocol profile", () => {
  beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it("passes all protocol checks against the built-in ephemeral loopback server", async () => {
    const report = await runConformance({ profile: "protocol", repoRoot: REPO_ROOT });
    expect(report).toMatchObject({
      suite: CONFORMANCE_SUITE_VERSION,
      profile: "protocol",
      passed: PROTOCOL_CONFORMANCE_CHECKS.length,
      failed: 0,
      skipped: 0,
    });
    expect(report.results).toEqual(PROTOCOL_CONFORMANCE_CHECKS.map((id) => ({ id, status: "passed" })));
  });

  it("probes the bare sync server without loading other profiles or a host", async () => {
    const result = await mutiny("conformance", "--profile", "protocol", "--json");
    expect(result.code).toBe(0);
    const loaded = Object.keys(require.cache).map((file) => file.split(path.sep).join("/"));
    expect(loaded.some((file) => file.includes("/bim-sync/src/"))).toBe(true);
    expect(loaded.filter((file) => /\/bim-(?:mcp|first-party|script|ifc|pack-[^/]+)\/src\//.test(file))).toEqual([]);
  });

  it("passes via the real CLI subprocess with --json and exits 0", () => {
    const bin = path.join(REPO_ROOT, "packages/bim-cli/bin/mutiny.mjs");
    const run = spawnSync(process.execPath, [bin, "conformance", "--profile", "protocol", "--json"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(0);
    const report = JSON.parse(run.stdout) as ConformanceReport;
    expect(report).toMatchObject({
      suite: CONFORMANCE_SUITE_VERSION,
      profile: "protocol",
      passed: PROTOCOL_CONFORMANCE_CHECKS.length,
      failed: 0,
      skipped: 0,
    });
  });

  it("passes against an external loopback sync server via ws:// and http:// targets", async () => {
    const server = await startLoopbackSyncServer();
    try {
      const wsResult = await mutiny("conformance", "--profile", "protocol", "--target", server.url, "--json");
      expect(wsResult.code).toBe(0);
      expect(JSON.parse(wsResult.out)).toMatchObject({
        suite: CONFORMANCE_SUITE_VERSION,
        profile: "protocol",
        target: server.url,
        passed: PROTOCOL_CONFORMANCE_CHECKS.length,
        failed: 0,
      });

      const httpTarget = server.url.replace(/^ws:/, "http:");
      const httpReport = await runConformance({ profile: "protocol", target: httpTarget, repoRoot: REPO_ROOT });
      expect(httpReport.failed).toBe(0);
      expect(httpReport.passed).toBe(PROTOCOL_CONFORMANCE_CHECKS.length);
    } finally {
      await server.close();
    }
  });

  it("reassembles multipart welcome_part frames when serving a large model", async () => {
    const base = starterModel("large-protocol-model");
    const paddedElements: Record<string, unknown> = { ...base.elements };
    // Exceed WELCOME_PART_CHARS (256 KiB) so SyncHub sends welcome_part frames to peers advertising model:welcome_parts.
    for (let i = 0; i < 400; i++) {
      paddedElements[`zzlarge-el-${i}`] = {
        id: `zzlarge-el-${i}`,
        kind: "zzlarge.item",
        levelId: "level-1",
        payload: "x".repeat(800),
      };
    }
    const largeModel = parseModelFile(JSON.stringify({ ...base, elements: paddedElements }), "large-protocol-model.model.json");
    const server = await startLoopbackSyncServer({ model: largeModel });
    try {
      const report = await runConformance({ profile: "protocol", target: server.url, repoRoot: REPO_ROOT });
      expect(report.failed).toBe(0);
      expect(report.passed).toBe(PROTOCOL_CONFORMANCE_CHECKS.length);
    } finally {
      await server.close();
    }
  });

  it("filters checks with --only (full id or short name) and rejects empty/unknown selections", async () => {
    const short = await runConformance({
      profile: "protocol",
      only: ["tolerant-extra-fields", "protocol:handshake-hello"],
      repoRoot: REPO_ROOT,
    });
    // Stable suite order regardless of --only flag order.
    expect(short.results).toEqual([
      { id: "protocol:handshake-hello", status: "passed" },
      { id: "protocol:tolerant-extra-fields", status: "passed" },
    ]);

    const empty = await mutiny("conformance", "--profile", "protocol", "--only", " , ");
    expect(empty.code).toBe(2);
    expect(empty.err).toContain("--only needs at least one protocol check name");

    const unknown = await mutiny("conformance", "--profile", "protocol", "--only", "not-a-check");
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("No protocol check named not-a-check");
  });

  it("validates --target URL scheme and reports unreachable endpoints as check failures (exit 1)", async () => {
    expect(normalizeProtocolTarget("ws://127.0.0.1:3366/sync")).toEqual({ url: "ws://127.0.0.1:3366/sync" });
    expect(normalizeProtocolTarget("http://127.0.0.1:3366/sync?model=demo")).toEqual({ url: "ws://127.0.0.1:3366/sync?model=demo", modelId: "demo" });
    expect(normalizeProtocolTarget("https://example.org/sync")).toEqual({ url: "wss://example.org/sync" });

    for (const bad of ["not-a-url", "ftp://127.0.0.1:3366/sync", "file:///tmp/sync", ""]) {
      const res = await mutiny("conformance", "--profile", "protocol", "--target", bad);
      expect(res.code).toBe(2);
      expect(res.err).toMatch(/Invalid --target URL|Unsupported --target URL scheme/);
    }

    // Bind then close an ephemeral port to guarantee an unreachable loopback target.
    const tmp = await startLoopbackSyncServer();
    const deadUrl = tmp.url;
    await tmp.close();

    const failed = await mutiny("conformance", "--profile", "protocol", "--target", deadUrl, "--only", "handshake-hello", "--json");
    expect(failed.code).toBe(1);
    const report = JSON.parse(failed.out) as ConformanceReport;
    expect(report.failed).toBe(1);
    expect(statusOf(report, "protocol:handshake-hello")?.status).toBe("failed");
  });
});

describe("conformance: protocol profile catches broken servers", () => {
  it("fails protocol:tolerant-extra-fields when a server rejects unknown extra fields and exits 1", async () => {
    const mock = await startMockWsServer((raw, send) => {
      const msg = JSON.parse(raw) as Record<string, unknown>;
      if ("_futureHint" in msg || "x_extension" in msg) {
        send(JSON.stringify({ type: "error", code: "invalid_message", message: "Unknown key rejected" }));
        return;
      }
      if (msg.type === "hello") send(JSON.stringify(validWelcome()));
      else if (msg.type === "heartbeat") send(JSON.stringify({ type: "head", revision: 0, sentAt: msg.sentAt, serverTime: Date.now() }));
    });
    try {
      const res = await mutiny("conformance", "--profile", "protocol", "--target", mock.url, "--only", "tolerant-extra-fields", "--json");
      expect(res.code).toBe(1);
      const report = JSON.parse(res.out) as ConformanceReport;
      expect(statusOf(report, "protocol:tolerant-extra-fields")).toMatchObject({
        status: "failed",
        reason: expect.stringContaining("extra unknown fields"),
      });
    } finally {
      await mock.close();
    }
  });

  it("fails protocol:feature-negotiation when a server accepts incompatible protocol version 9999", async () => {
    const mock = await startMockWsServer((raw, send) => {
      const msg = JSON.parse(raw) as Record<string, unknown>;
      if (msg.type === "hello") send(JSON.stringify(validWelcome()));
    });
    try {
      const report = await runConformance({
        profile: "protocol",
        target: mock.url,
        only: ["feature-negotiation"],
        repoRoot: REPO_ROOT,
        protocolOptions: { stepTimeoutMs: 1_500 },
      });
      expect(report.failed).toBe(1);
      expect(statusOf(report, "protocol:feature-negotiation")).toMatchObject({
        status: "failed",
        reason: expect.stringContaining("incompatible protocol version"),
      });
    } finally {
      await mock.close();
    }
  });

  it("fails protocol:feature-negotiation when a server blindly echoes unknown optional features", async () => {
    const mock = await startMockWsServer((raw, send) => {
      const msg = JSON.parse(raw) as { type?: string; protocol?: { version?: number; features?: string[] } };
      if (msg.type === "hello") {
        const echoed = [...serverProtocol().features, ...(msg.protocol?.features ?? [])];
        send(JSON.stringify(validWelcome({ protocol: { version: PROTOCOL_VERSION, features: echoed } })));
      }
    });
    try {
      const report = await runConformance({
        profile: "protocol",
        target: mock.url,
        only: ["feature-negotiation"],
        repoRoot: REPO_ROOT,
        protocolOptions: { stepTimeoutMs: 1_500 },
      });
      expect(report.failed).toBe(1);
      expect(statusOf(report, "protocol:feature-negotiation")).toMatchObject({
        status: "failed",
        reason: expect.stringContaining("echoed unsupported feature"),
      });
    } finally {
      await mock.close();
    }
  });

  it("fails protocol:feature-negotiation when a server sends welcome_part to a peer without model:welcome_parts", async () => {
    const mock = await startMockWsServer((raw, send) => {
      const msg = JSON.parse(raw) as { type?: string; protocol?: { version?: number; features?: string[] } };
      if (msg.type !== "hello") return;
      const version = msg.protocol?.version ?? 1;
      if (version > 1000) {
        send(JSON.stringify({ type: "error", code: "invalid_message", messageType: "hello", message: "bad version" }));
        return;
      }
      const full = JSON.stringify(validWelcome());
      const mid = Math.floor(full.length / 2);
      send(JSON.stringify({ type: "welcome_part", index: 0, count: 2, text: full.slice(0, mid) }));
      send(JSON.stringify({ type: "welcome_part", index: 1, count: 2, text: full.slice(mid) }));
    });
    try {
      const report = await runConformance({
        profile: "protocol",
        target: mock.url,
        only: ["feature-negotiation"],
        repoRoot: REPO_ROOT,
        protocolOptions: { stepTimeoutMs: 1_500 },
      });
      expect(report.failed).toBe(1);
      expect(statusOf(report, "protocol:feature-negotiation")).toMatchObject({
        status: "failed",
        reason: expect.stringContaining("welcome_part"),
      });
    } finally {
      await mock.close();
    }
  });

  it("fails protocol:malformed-message-recovery when a server drops unknown messages or closes the socket", async () => {
    const mock = await startMockWsServer((raw, send, close) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        close();
        return;
      }
      if (msg.type === "hello") {
        send(JSON.stringify(validWelcome()));
      } else {
        // Wrongly closes socket instead of returning structured error.
        close();
      }
    });
    try {
      const report = await runConformance({
        profile: "protocol",
        target: mock.url,
        only: ["malformed-message-recovery"],
        repoRoot: REPO_ROOT,
        protocolOptions: { stepTimeoutMs: 1_500 },
      });
      expect(report.failed).toBe(1);
      expect(statusOf(report, "protocol:malformed-message-recovery")).toMatchObject({
        status: "failed",
        reason: expect.stringContaining("closed connection"),
      });
    } finally {
      await mock.close();
    }
  });

  it("fails protocol:handshake-hello when a server omits protocol metadata from welcome", async () => {
    const mock = await startMockWsServer((raw, send) => {
      const msg = JSON.parse(raw) as Record<string, unknown>;
      if (msg.type === "hello") {
        const { protocol: _omitted, ...legacyWelcome } = validWelcome();
        send(JSON.stringify(legacyWelcome));
      }
    });
    try {
      const report = await runConformance({
        profile: "protocol",
        target: mock.url,
        only: ["handshake-hello"],
        repoRoot: REPO_ROOT,
        protocolOptions: { stepTimeoutMs: 1_500 },
      });
      expect(report.failed).toBe(1);
      expect(statusOf(report, "protocol:handshake-hello")).toMatchObject({
        status: "failed",
        reason: expect.stringContaining("welcome.protocol"),
      });
    } finally {
      await mock.close();
    }
  });

  it("fails protocol:tolerant-read-roundtrip when a server rejects undo_history with extra metadata", async () => {
    const mock = await startMockWsServer((raw, send) => {
      const msg = JSON.parse(raw) as Record<string, unknown>;
      if (msg.type === "hello") send(JSON.stringify(validWelcome()));
      else if (msg.type === "undo_history") send(JSON.stringify({ type: "error", code: "invalid_message", message: "strict reject" }));
      else if (msg.type === "heartbeat") send(JSON.stringify({ type: "head", revision: 0, sentAt: msg.sentAt, serverTime: Date.now() }));
    });
    try {
      const report = await runConformance({
        profile: "protocol",
        target: mock.url,
        only: ["tolerant-read-roundtrip"],
        repoRoot: REPO_ROOT,
        protocolOptions: { stepTimeoutMs: 1_500 },
      });
      expect(report.failed).toBe(1);
      expect(statusOf(report, "protocol:tolerant-read-roundtrip")).toMatchObject({
        status: "failed",
        reason: expect.stringContaining("undo_history_result"),
      });
    } finally {
      await mock.close();
    }
  });
});
