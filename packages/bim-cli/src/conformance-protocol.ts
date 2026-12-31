import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { canonicalJson, type Actor, type ModelState } from "@permitzip/bim-kernel";
import { starterModel } from "@permitzip/bim-mcp/local";
import {
  clientProtocol,
  InMemoryCommitStore,
  PROTOCOL_FEATURES,
  PROTOCOL_VERSION,
  protocolSchema,
  Sequencer,
  SyncHub,
  type HubConnection,
  type HubOptions,
} from "@permitzip/bim-sync";
import { parseModelFile } from "./model-file";
import { UsageError } from "./options";

export const PROTOCOL_CONFORMANCE_CHECKS = [
  "protocol:handshake-hello",
  "protocol:feature-negotiation",
  "protocol:tolerant-extra-fields",
  "protocol:tolerant-read-roundtrip",
  "protocol:malformed-message-recovery",
] as const;

export type ProtocolCheckId = (typeof PROTOCOL_CONFORMANCE_CHECKS)[number];

export interface ProtocolConformanceCheckResult {
  readonly id: ProtocolCheckId;
  readonly status: "passed" | "failed" | "skipped";
  readonly reason?: string;
}

export interface ProtocolProfileOptions {
  /** Per-step response timeout in milliseconds (default 10_000). */
  readonly stepTimeoutMs?: number;
}

const DEFAULT_STEP_TIMEOUT_MS = 10_000;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CONFORMANCE_ACTOR: Actor = { id: "conformance-peer", name: "Conformance peer", kind: "human" };
const FUTURE_OPTIONAL_FEATURE = "future:conformance_probe_v99";
const UNSUPPORTED_PROTOCOL_VERSION = 9999;

/** Unknown add-on probe seeded into the built-in ephemeral server to verify open values survive wire welcome intact. */
const WIRE_PROBE_ADDON_ID = "zzprotocol";
const WIRE_PROBE_RECORD_ID = `${WIRE_PROBE_ADDON_ID}-record-1`;
const WIRE_PROBE_PIN = { id: WIRE_PROBE_ADDON_ID, version: "1.0.0", digest: `sha256:${"d".repeat(64)}`, tier: "data" } as const;
const WIRE_PROBE_RECORD: Record<string, unknown> = {
  id: WIRE_PROBE_RECORD_ID,
  kind: `${WIRE_PROBE_ADDON_ID}.sensor`,
  levelId: "level-1",
  [`${WIRE_PROBE_ADDON_ID}.reading`]: { value: 42, unit: "Pa" },
  values: { [`${WIRE_PROBE_ADDON_ID}.tag`]: "wire-kept" },
};

const ASYNC_CHATTER_TYPES = new Set([
  "presence",
  "left",
  "meeting",
  "meeting_status",
  "cell_held",
  "cell_released",
  "model_access",
  "branch_state",
]);

const pass = (id: ProtocolCheckId): ProtocolConformanceCheckResult => ({ id, status: "passed" });
const fail = (id: ProtocolCheckId, reason: string): ProtocolConformanceCheckResult => ({ id, status: "failed", reason });
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim().slice(0, 600);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates and normalizes `--target` for the protocol profile (`ws://`, `wss://`, `http://`, or `https://`). */
export function normalizeProtocolTarget(target: string): { readonly url: string; readonly modelId?: string } {
  const trimmed = target.trim();
  if (!trimmed) {
    throw new UsageError("Invalid --target URL for the protocol profile: expected a ws://, wss://, http://, or https:// URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UsageError(`Invalid --target URL "${target}" for the protocol profile: expected a ws://, wss://, http://, or https:// URL.`);
  }
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  else if (parsed.protocol === "https:") parsed.protocol = "wss:";
  else if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new UsageError(`Unsupported --target URL scheme "${parsed.protocol}" for the protocol profile: use ws://, wss://, http://, or https://.`);
  }
  const modelId = parsed.searchParams.get("model") ?? undefined;
  return { url: parsed.toString(), ...(modelId ? { modelId } : {}) };
}

/** Resolves `--only` names (accepting either full `protocol:<name>` or short `<name>`). */
export function resolveProtocolChecks(only: readonly string[] | undefined): readonly ProtocolCheckId[] {
  if (only === undefined) return PROTOCOL_CONFORMANCE_CHECKS;
  if (only.length === 0) throw new UsageError("--only needs at least one protocol check name.");
  const resolved: ProtocolCheckId[] = [];
  const unknown: string[] = [];
  for (const raw of only) {
    const match = PROTOCOL_CONFORMANCE_CHECKS.find((id) => id === raw || id === `protocol:${raw}`);
    if (!match) unknown.push(raw);
    else if (!resolved.includes(match)) resolved.push(match);
  }
  if (unknown.length > 0) {
    throw new UsageError(`No protocol check named ${unknown.join(", ")}. Available checks: ${PROTOCOL_CONFORMANCE_CHECKS.join(", ")}.`);
  }
  return PROTOCOL_CONFORMANCE_CHECKS.filter((id) => resolved.includes(id));
}

// ---------------------------------------------------------------- minimal RFC 6455 loopback server (zero external deps)

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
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

function attachWsFraming(
  socket: Duplex,
  initial: Buffer,
  handlers: { onMessage(text: string): void; onClose(): void },
): { send(text: string): void; close(): void } {
  let buffer: Buffer = initial.length > 0 ? Buffer.from(initial) : Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let closed = false;

  const finish = () => {
    if (closed) return;
    closed = true;
    handlers.onClose();
  };

  const processBuffer = () => {
    while (buffer.length >= 2) {
      const b0 = buffer[0] ?? 0;
      const b1 = buffer[1] ?? 0;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskSize = masked ? 4 : 0;
      if (buffer.length < offset + maskSize + length) return;
      let payload = buffer.subarray(offset + maskSize, offset + maskSize + length);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(length);
        for (let i = 0; i < length; i++) unmasked[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
        payload = unmasked;
      } else {
        payload = Buffer.from(payload);
      }
      buffer = buffer.subarray(offset + maskSize + length);
      if (opcode === 0x8) {
        if (!socket.destroyed) socket.end(encodeWsFrame(0x8, Buffer.alloc(0)));
        finish();
        return;
      }
      if (opcode === 0x9) {
        if (!socket.destroyed) socket.write(encodeWsFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(fragments).toString("utf8");
          fragments = [];
          handlers.onMessage(text);
        }
      }
    }
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    processBuffer();
  });
  socket.on("close", finish);
  socket.on("end", finish);
  socket.on("error", finish);
  if (buffer.length > 0) processBuffer();

  return {
    send(text: string) {
      if (!closed && !socket.destroyed && socket.writable) {
        socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
      }
    },
    close() {
      if (closed) return;
      closed = true;
      if (!socket.destroyed) {
        if (socket.writable) socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        socket.destroy();
      }
      handlers.onClose();
    },
  };
}

export interface LoopbackSyncServer {
  readonly url: string;
  readonly model: ModelState;
  close(): Promise<void>;
}

function defaultProtocolProbeModel(): ModelState {
  const base = starterModel("conformance-protocol");
  return parseModelFile(
    JSON.stringify({
      ...base,
      elements: { ...base.elements, [WIRE_PROBE_RECORD_ID]: WIRE_PROBE_RECORD },
      settings: { ...base.settings, packs: [...(base.settings.packs ?? []), WIRE_PROBE_PIN] },
    }),
    "conformance-protocol.model.json",
  );
}

/**
 * Starts an ephemeral loopback `@permitzip/bim-sync` WebSocket server on `127.0.0.1:0` (`/sync`).
 * Uses only Node's built-in `node:http` and `node:crypto` so `mutiny conformance --profile protocol`
 * works offline with zero extra runtime dependencies.
 */
export async function startLoopbackSyncServer(options: { readonly model?: ModelState; readonly hubOptions?: HubOptions } = {}): Promise<LoopbackSyncServer> {
  const model = options.model ?? defaultProtocolProbeModel();
  const store = new InMemoryCommitStore(model);
  const sequencer = await Sequencer.start(store);
  const hub = new SyncHub(sequencer, options.hubOptions);
  const sockets = new Set<Duplex>();

  const server: Server = createServer((_req, res) => {
    res.statusCode = 404;
    res.end("Not Found");
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const key = req.headers["sec-websocket-key"];
    if (reqUrl.pathname !== "/sync" || typeof key !== "string" || req.headers.upgrade?.toLowerCase() !== "websocket") {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.add(socket);
    let queue: Promise<void> = Promise.resolve();
    let conn: HubConnection | null = null;
    const framing = attachWsFraming(socket, head, {
      onMessage(raw) {
        if (!conn) return;
        const active = conn;
        queue = queue.then(() => hub.handle(active, raw)).catch(() => {});
      },
      onClose() {
        sockets.delete(socket);
        if (!conn) return;
        const active = conn;
        conn = null;
        queue = queue.then(() => hub.leave(active)).catch(() => {});
      },
    });
    conn = { id: randomUUID(), send: (data) => framing.send(data) };
    hub.join(conn);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new Error("Loopback sync server did not bind a TCP port.");
  }

  return {
    url: `ws://127.0.0.1:${addr.port}/sync`,
    model,
    async close() {
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// ---------------------------------------------------------------- scripted WebSocket peer

interface RawFrame {
  readonly raw: string;
  readonly parsed: Record<string, unknown> | null;
}

type PeerEvent =
  | { readonly kind: "frame"; readonly frame: RawFrame }
  | { readonly kind: "closed"; readonly reason: string };

type WelcomeOutcome =
  | { readonly kind: "welcome"; readonly welcome: Record<string, unknown>; readonly usedParts: boolean }
  | { readonly kind: "denied"; readonly reason: string }
  | { readonly kind: "error"; readonly message: Record<string, unknown>; readonly raw: string }
  | { readonly kind: "closed"; readonly reason: string }
  | { readonly kind: "timeout" }
  | { readonly kind: "invalid"; readonly reason: string };

class ScriptedPeer {
  private readonly events: PeerEvent[] = [];
  private readonly waiters: Array<(event: PeerEvent) => void> = [];
  private isClosed = false;
  private closeReason = "closed";

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const raw = typeof event.data === "string" ? event.data : String(event.data);
      let parsed: Record<string, unknown> | null = null;
      try {
        const value: unknown = JSON.parse(raw);
        if (isRecord(value)) parsed = value;
      } catch {
        parsed = null;
      }
      this.push({ kind: "frame", frame: { raw, parsed } });
    });
    ws.addEventListener("close", (event) => {
      if (this.isClosed) return;
      this.isClosed = true;
      this.closeReason = event.reason || `closed (${event.code})`;
      this.push({ kind: "closed", reason: this.closeReason });
    });
    ws.addEventListener("error", () => {
      if (this.isClosed) return;
      this.isClosed = true;
      this.closeReason = "connection error";
      this.push({ kind: "closed", reason: this.closeReason });
    });
  }

  static connect(url: string, timeoutMs: number): Promise<ScriptedPeer> {
    const Ctor = globalThis.WebSocket;
    if (typeof Ctor !== "function") {
      return Promise.reject(new Error("This Node runtime has no built-in WebSocket client."));
    }
    return new Promise<ScriptedPeer>((resolve, reject) => {
      const ws = new Ctor(url);
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error(`Timed out connecting to ${url} after ${timeoutMs} ms.`));
      }, timeoutMs);
      ws.addEventListener("open", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(new ScriptedPeer(ws));
      }, { once: true });
      ws.addEventListener("error", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Could not connect to ${url}.`));
      }, { once: true });
      ws.addEventListener("close", (event) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Connection to ${url} closed before opening (${event.code}${event.reason ? `: ${event.reason}` : ""}).`));
      }, { once: true });
    });
  }

  private push(event: PeerEvent): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(event);
    else this.events.push(event);
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  sendJson(message: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(message));
  }

  nextEvent(timeoutMs: number): Promise<PeerEvent | null> {
    const queued = this.events.shift();
    if (queued) return Promise.resolve(queued);
    if (this.isClosed) return Promise.resolve({ kind: "closed", reason: this.closeReason });
    return new Promise<PeerEvent | null>((resolve) => {
      const onEvent = (event: PeerEvent) => {
        clearTimeout(timer);
        resolve(event);
      };
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onEvent);
        if (idx >= 0) this.waiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      this.waiters.push(onEvent);
    });
  }

  async nextRelevantFrame(timeoutMs: number): Promise<PeerEvent | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      const event = await this.nextEvent(remaining);
      if (event === null || event.kind === "closed") return event;
      const type = event.frame.parsed?.type;
      if (typeof type === "string" && ASYNC_CHATTER_TYPES.has(type)) continue;
      return event;
    }
  }

  async receiveWelcome(timeoutMs: number, options: { readonly allowParts?: boolean } = {}): Promise<WelcomeOutcome> {
    const allowParts = options.allowParts ?? true;
    const deadline = Date.now() + timeoutMs;
    let transfer: { count: number; chunks: string[] } | null = null;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { kind: "timeout" };
      const event = await this.nextRelevantFrame(remaining);
      if (event === null) return { kind: "timeout" };
      if (event.kind === "closed") return { kind: "closed", reason: event.reason };
      const { parsed, raw } = event.frame;
      if (!parsed || typeof parsed.type !== "string") {
        return { kind: "invalid", reason: `Server sent a non-object or untyped frame: ${raw.slice(0, 120)}` };
      }
      if (parsed.type === "welcome") {
        if (transfer) return { kind: "invalid", reason: "Server sent a welcome frame in the middle of an incomplete welcome_part sequence." };
        return { kind: "welcome", welcome: parsed, usedParts: false };
      }
      if (parsed.type === "welcome_part") {
        if (!allowParts) {
          return { kind: "invalid", reason: "Server sent welcome_part even though the peer did not advertise model:welcome_parts." };
        }
        const index = parsed.index;
        const count = parsed.count;
        const text = parsed.text;
        if (typeof index !== "number" || typeof count !== "number" || !Number.isSafeInteger(count) || count < 2 || typeof text !== "string" || text.length === 0) {
          return { kind: "invalid", reason: "Server sent a malformed welcome_part frame." };
        }
        if (index === 0) {
          if (transfer) return { kind: "invalid", reason: "Server restarted welcome_part before finishing the previous transfer." };
          transfer = { count, chunks: [text] };
        } else {
          if (!transfer || count !== transfer.count || index !== transfer.chunks.length) {
            return { kind: "invalid", reason: `Server sent out-of-order welcome_part (${index}/${count}).` };
          }
          transfer.chunks.push(text);
        }
        if (transfer.chunks.length === transfer.count) {
          let whole: unknown;
          try {
            whole = JSON.parse(transfer.chunks.join(""));
          } catch {
            return { kind: "invalid", reason: "Reassembled welcome_part payload is not valid JSON." };
          }
          if (!isRecord(whole) || whole.type !== "welcome") {
            return { kind: "invalid", reason: "Reassembled welcome_part payload is not a welcome message." };
          }
          return { kind: "welcome", welcome: whole, usedParts: true };
        }
        continue;
      }
      if (parsed.type === "denied") {
        return { kind: "denied", reason: typeof parsed.reason === "string" ? parsed.reason : "denied" };
      }
      if (parsed.type === "error") {
        return { kind: "error", message: parsed, raw };
      }
      return { kind: "invalid", reason: `Expected welcome, denied, or error; received "${parsed.type}".` };
    }
  }

  close(): void {
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
    } catch {
      /* ignore */
    }
  }
}

async function withPeer<T>(url: string, timeoutMs: number, fn: (peer: ScriptedPeer) => Promise<T>): Promise<T> {
  const peer = await ScriptedPeer.connect(url, timeoutMs);
  try {
    return await fn(peer);
  } finally {
    peer.close();
  }
}

function helloMessage(
  modelId: string | undefined,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  // Keep "type": "hello" first on the wire; devserver's fast path inspects the JSON prefix.
  return {
    type: "hello",
    actor: CONFORMANCE_ACTOR,
    lastRevision: -1,
    ...(modelId ? { modelId } : {}),
    protocol: clientProtocol(),
    ...extra,
  };
}

function validateWelcomeModel(welcome: Record<string, unknown>): { readonly ok: true; readonly revision: number; readonly model: Record<string, unknown> } | { readonly ok: false; readonly reason: string } {
  const model = welcome.model;
  if (!isRecord(model)) return { ok: false, reason: "welcome.model is missing or not an object." };
  if (typeof model.modelId !== "string" || model.modelId.length === 0) return { ok: false, reason: "welcome.model.modelId is missing or empty." };
  if (typeof model.revision !== "number" || !Number.isInteger(model.revision) || model.revision < 0) {
    return { ok: false, reason: `welcome.model.revision must be a non-negative integer, got ${String(model.revision)}.` };
  }
  if (!isRecord(model.elements)) return { ok: false, reason: "welcome.model.elements is missing or not an object." };
  if (!Array.isArray(model.connections)) return { ok: false, reason: "welcome.model.connections is missing or not an array." };
  if (!isRecord(model.settings)) return { ok: false, reason: "welcome.model.settings is missing or not an object." };
  if (welcome.durableRevision !== undefined) {
    if (typeof welcome.durableRevision !== "number" || !Number.isInteger(welcome.durableRevision) || welcome.durableRevision < 0 || welcome.durableRevision > model.revision) {
      return { ok: false, reason: `welcome.durableRevision (${String(welcome.durableRevision)}) must be an integer between 0 and model.revision (${model.revision}).` };
    }
  }
  return { ok: true, revision: model.revision, model };
}

function validateServerProtocol(welcome: Record<string, unknown>): { readonly ok: true; readonly version: number; readonly features: readonly string[] } | { readonly ok: false; readonly reason: string } {
  const parsed = protocolSchema.safeParse(welcome.protocol);
  if (!parsed.success) {
    return { ok: false, reason: `welcome.protocol is missing or malformed (${parsed.error.issues[0]?.message ?? "invalid"}).` };
  }
  if (parsed.data.version < PROTOCOL_VERSION) {
    return { ok: false, reason: `welcome.protocol.version is ${parsed.data.version}; expected at least ${PROTOCOL_VERSION}.` };
  }
  const missing = [PROTOCOL_FEATURES.unknownMessageAck, PROTOCOL_FEATURES.recordSchemaVersion].filter((f) => !parsed.data.features.includes(f));
  if (missing.length > 0) {
    return { ok: false, reason: `welcome.protocol.features is missing required baseline features: ${missing.join(", ")}.` };
  }
  return { ok: true, version: parsed.data.version, features: parsed.data.features };
}

async function expectHeartbeatHead(
  peer: ScriptedPeer,
  minRevision: number,
  sentAt: number,
  timeoutMs: number,
  extraFields: Record<string, unknown> = {},
): Promise<{ readonly ok: true; readonly revision: number } | { readonly ok: false; readonly reason: string }> {
  peer.sendJson({
    type: "heartbeat",
    lastRevision: minRevision,
    sentAt,
    ...extraFields,
  });
  const event = await peer.nextRelevantFrame(timeoutMs);
  if (event === null) return { ok: false, reason: `Timed out waiting for head reply to heartbeat (sentAt=${sentAt}).` };
  if (event.kind === "closed") return { ok: false, reason: `Server closed connection before answering heartbeat (${event.reason}).` };
  const msg = event.frame.parsed;
  if (!msg || msg.type !== "head") {
    return { ok: false, reason: `Expected head reply to heartbeat, got ${msg ? JSON.stringify(msg).slice(0, 180) : event.frame.raw.slice(0, 180)}.` };
  }
  if (typeof msg.revision !== "number" || !Number.isInteger(msg.revision) || msg.revision < minRevision) {
    return { ok: false, reason: `head.revision (${String(msg.revision)}) must be an integer >= ${minRevision}.` };
  }
  if (msg.sentAt !== sentAt) {
    return { ok: false, reason: `head.sentAt (${String(msg.sentAt)}) did not echo heartbeat sentAt (${sentAt}).` };
  }
  if (msg.serverTime !== undefined && (typeof msg.serverTime !== "number" || !Number.isFinite(msg.serverTime))) {
    return { ok: false, reason: `head.serverTime (${String(msg.serverTime)}) must be a finite number.` };
  }
  if (msg.durable !== undefined && (typeof msg.durable !== "number" || !Number.isInteger(msg.durable) || msg.durable < 0 || msg.durable > msg.revision)) {
    return { ok: false, reason: `head.durable (${String(msg.durable)}) must be an integer between 0 and head.revision (${msg.revision}).` };
  }
  return { ok: true, revision: msg.revision };
}

// ---------------------------------------------------------------- individual checks

async function checkHandshakeHello(url: string, modelId: string | undefined, timeoutMs: number): Promise<ProtocolConformanceCheckResult> {
  const id: ProtocolCheckId = "protocol:handshake-hello";
  try {
    return await withPeer(url, timeoutMs, async (peer) => {
      peer.sendJson(helloMessage(modelId));
      const outcome = await peer.receiveWelcome(timeoutMs);
      if (outcome.kind !== "welcome") {
        return fail(id, `Handshake did not complete with welcome (${outcome.kind}${"reason" in outcome ? `: ${outcome.reason}` : ""}).`);
      }
      const modelCheck = validateWelcomeModel(outcome.welcome);
      if (!modelCheck.ok) return fail(id, modelCheck.reason);
      const protoCheck = validateServerProtocol(outcome.welcome);
      if (!protoCheck.ok) return fail(id, protoCheck.reason);
      return pass(id);
    });
  } catch (err) {
    return fail(id, errMsg(err));
  }
}

async function checkFeatureNegotiation(url: string, modelId: string | undefined, timeoutMs: number): Promise<ProtocolConformanceCheckResult> {
  const id: ProtocolCheckId = "protocol:feature-negotiation";
  try {
    // 1. Optional unknown future feature: server welcomes cleanly and does NOT falsely advertise it.
    const optionalResult = await withPeer(url, timeoutMs, async (peer) => {
      const client = clientProtocol([FUTURE_OPTIONAL_FEATURE]);
      peer.sendJson(helloMessage(modelId, { protocol: client }));
      const outcome = await peer.receiveWelcome(timeoutMs);
      if (outcome.kind !== "welcome") {
        return `Server did not welcome a peer advertising an unknown optional feature (${outcome.kind}${"reason" in outcome ? `: ${outcome.reason}` : ""}).`;
      }
      const protoCheck = validateServerProtocol(outcome.welcome);
      if (!protoCheck.ok) return protoCheck.reason;
      if (protoCheck.features.includes(FUTURE_OPTIONAL_FEATURE)) {
        return `Server echoed unsupported feature "${FUTURE_OPTIONAL_FEATURE}" in welcome.protocol.features.`;
      }
      return null;
    });
    if (optionalResult) return fail(id, optionalResult);

    // 2. Incompatible protocol version (> schema max 1000): server must refuse with structured error/denied, never welcome.
    const refuseResult = await withPeer(url, timeoutMs, async (peer) => {
      peer.sendJson(helloMessage(modelId, { protocol: { version: UNSUPPORTED_PROTOCOL_VERSION, features: [] } }));
      const outcome = await peer.receiveWelcome(timeoutMs);
      if (outcome.kind === "welcome") {
        return `Server welcomed an incompatible protocol version (${UNSUPPORTED_PROTOCOL_VERSION}) instead of refusing it.`;
      }
      if (outcome.kind === "timeout") {
        return `Server timed out without answering an incompatible protocol version (${UNSUPPORTED_PROTOCOL_VERSION}).`;
      }
      if (outcome.kind === "closed") {
        return `Server dropped the socket without a structured error for incompatible protocol version (${UNSUPPORTED_PROTOCOL_VERSION}): ${outcome.reason}.`;
      }
      if (outcome.kind === "invalid") return outcome.reason;
      if (outcome.kind === "error") {
        if (typeof outcome.message.message !== "string" || outcome.message.message.length === 0) {
          return "Error reply to incompatible protocol version has no message.";
        }
        if (outcome.message.code !== undefined && outcome.message.code !== "invalid_message") {
          return `Expected error code "invalid_message" for incompatible protocol version, got "${String(outcome.message.code)}".`;
        }
      }
      return null;
    });
    if (refuseResult) return fail(id, refuseResult);

    // 3. Minimal peer without model:welcome_parts: server must never send welcome_part (either single welcome or structured denied).
    const minimalResult = await withPeer(url, timeoutMs, async (peer) => {
      peer.sendJson(helloMessage(modelId, { protocol: { version: 1, features: [] } }));
      const outcome = await peer.receiveWelcome(timeoutMs, { allowParts: false });
      if (outcome.kind === "welcome") {
        const modelCheck = validateWelcomeModel(outcome.welcome);
        return modelCheck.ok ? null : modelCheck.reason;
      }
      if (outcome.kind === "denied") {
        return outcome.reason.length > 0 ? null : "Server denied minimal peer with an empty reason.";
      }
      return `Minimal peer without model:welcome_parts expected an unsplit welcome or structured denied, got ${outcome.kind}${"reason" in outcome ? `: ${outcome.reason}` : ""}.`;
    });
    if (minimalResult) return fail(id, minimalResult);

    return pass(id);
  } catch (err) {
    return fail(id, errMsg(err));
  }
}

async function checkTolerantExtraFields(url: string, modelId: string | undefined, timeoutMs: number): Promise<ProtocolConformanceCheckResult> {
  const id: ProtocolCheckId = "protocol:tolerant-extra-fields";
  try {
    return await withPeer(url, timeoutMs, async (peer) => {
      peer.sendJson({
        type: "hello",
        actor: { ...CONFORMANCE_ACTOR, _futureActorTag: "v99" },
        lastRevision: -1,
        ...(modelId ? { modelId } : {}),
        protocol: { ...clientProtocol(), _futureProtocolHint: true },
        _futureHint: "conformance-tolerant-hello",
        x_extension: { version: 99, nested: ["a", "b"] },
      });
      const outcome = await peer.receiveWelcome(timeoutMs);
      if (outcome.kind !== "welcome") {
        return fail(id, `Server rejected or dropped hello with extra unknown fields (${outcome.kind}${"reason" in outcome ? `: ${outcome.reason}` : ""}).`);
      }
      const modelCheck = validateWelcomeModel(outcome.welcome);
      if (!modelCheck.ok) return fail(id, modelCheck.reason);

      const first = await expectHeartbeatHead(peer, modelCheck.revision, 1_700_000_000_001, timeoutMs, {
        _futureHint: "conformance-tolerant-heartbeat",
        x_extension: { version: 99 },
      });
      if (!first.ok) return fail(id, `Heartbeat with extra unknown fields failed: ${first.reason}`);

      const followup = await expectHeartbeatHead(peer, first.revision, 1_700_000_000_002, timeoutMs);
      if (!followup.ok) return fail(id, `Follow-up heartbeat after tolerant read failed: ${followup.reason}`);
      return pass(id);
    });
  } catch (err) {
    return fail(id, errMsg(err));
  }
}

async function checkTolerantReadRoundtrip(
  url: string,
  modelId: string | undefined,
  timeoutMs: number,
  expectWireProbe: boolean,
): Promise<ProtocolConformanceCheckResult> {
  const id: ProtocolCheckId = "protocol:tolerant-read-roundtrip";
  try {
    return await withPeer(url, timeoutMs, async (peer) => {
      peer.sendJson(helloMessage(modelId));
      const outcome = await peer.receiveWelcome(timeoutMs);
      if (outcome.kind !== "welcome") {
        return fail(id, `Read round-trip handshake failed (${outcome.kind}${"reason" in outcome ? `: ${outcome.reason}` : ""}).`);
      }
      const modelCheck = validateWelcomeModel(outcome.welcome);
      if (!modelCheck.ok) return fail(id, modelCheck.reason);
      const protoCheck = validateServerProtocol(outcome.welcome);
      if (!protoCheck.ok) return fail(id, protoCheck.reason);

      if (expectWireProbe) {
        const elements = modelCheck.model.elements as Record<string, unknown>;
        const receivedProbe = elements[WIRE_PROBE_RECORD_ID];
        if (!receivedProbe || canonicalJson(receivedProbe) !== canonicalJson(WIRE_PROBE_RECORD)) {
          return fail(id, `Unknown add-on record "${WIRE_PROBE_RECORD_ID}" was lost or altered in welcome.`);
        }
        const settings = modelCheck.model.settings as Record<string, unknown>;
        const packs = Array.isArray(settings.packs) ? settings.packs : [];
        const hasPin = packs.some((p) => isRecord(p) && p.id === WIRE_PROBE_ADDON_ID && p.digest === WIRE_PROBE_PIN.digest);
        if (!hasPin) {
          return fail(id, `Unknown add-on pin "${WIRE_PROBE_ADDON_ID}" was lost or altered in welcome.model.settings.packs.`);
        }
      }

      // 1. Send sync catch-up request carrying harmless extra future metadata.
      peer.sendJson({
        type: "sync",
        fromRevision: modelCheck.revision,
        _futureCursor: { token: "opaque-v99" },
      });

      // 2. If server advertises history:undo_reads, exercise a read round-trip with extra future metadata.
      if (protoCheck.features.includes(PROTOCOL_FEATURES.historyUndoReads)) {
        const requestId = "conformance-undo-read-1";
        peer.sendJson({
          type: "undo_history",
          requestId,
          revision: Math.max(1, modelCheck.revision),
          recent: true,
          _futureReadMeta: { trace: "conformance-v99" },
        });
        const reply = await peer.nextRelevantFrame(timeoutMs);
        if (reply === null) return fail(id, "Timed out waiting for undo_history_result.");
        if (reply.kind === "closed") return fail(id, `Connection closed while waiting for undo_history_result (${reply.reason}).`);
        const msg = reply.frame.parsed;
        if (!msg || msg.type !== "undo_history_result" || msg.requestId !== requestId || !Array.isArray(msg.changesets)) {
          return fail(id, `Expected undo_history_result for ${requestId}, got ${msg ? JSON.stringify(msg).slice(0, 180) : reply.frame.raw.slice(0, 180)}.`);
        }
      }

      // 3. Final heartbeat confirms connection stayed healthy and no error frame was emitted.
      const head = await expectHeartbeatHead(peer, modelCheck.revision, 1_700_000_000_003, timeoutMs);
      if (!head.ok) return fail(id, `Connection unhealthy after read round-trip: ${head.reason}`);
      return pass(id);
    });
  } catch (err) {
    return fail(id, errMsg(err));
  }
}

async function expectErrorFrame(
  peer: ScriptedPeer,
  expectedCode: "unknown_message" | "invalid_message" | "invalid_json",
  expectedMessageType: string | null,
  timeoutMs: number,
  label: string,
): Promise<string | null> {
  const event = await peer.nextRelevantFrame(timeoutMs);
  if (event === null) return `Timed out waiting for error reply to ${label}.`;
  if (event.kind === "closed") return `Server closed connection instead of returning a structured error for ${label} (${event.reason}).`;
  const { parsed, raw } = event.frame;
  if (!parsed || parsed.type !== "error") {
    return `Expected error frame for ${label}, got ${parsed ? JSON.stringify(parsed).slice(0, 180) : raw.slice(0, 180)}.`;
  }
  if (!raw.startsWith('{"type":"error"')) {
    return `Error frame for ${label} must put "type":"error" first on the wire; got ${raw.slice(0, 80)}.`;
  }
  if (typeof parsed.message !== "string" || parsed.message.length === 0) {
    return `Error frame for ${label} is missing a human-readable message.`;
  }
  if (parsed.code !== expectedCode) {
    return `Expected error code "${expectedCode}" for ${label}, got "${String(parsed.code)}".`;
  }
  if (expectedMessageType !== null && parsed.messageType !== expectedMessageType) {
    return `Expected error messageType "${expectedMessageType}" for ${label}, got "${String(parsed.messageType)}".`;
  }
  return null;
}

async function checkMalformedMessageRecovery(url: string, modelId: string | undefined, timeoutMs: number): Promise<ProtocolConformanceCheckResult> {
  const id: ProtocolCheckId = "protocol:malformed-message-recovery";
  try {
    const firstConnProblem = await withPeer(url, timeoutMs, async (peer) => {
      peer.sendJson(helloMessage(modelId));
      const outcome = await peer.receiveWelcome(timeoutMs);
      if (outcome.kind !== "welcome") {
        return `Initial handshake failed before malformed-message test (${outcome.kind}${"reason" in outcome ? `: ${outcome.reason}` : ""}).`;
      }
      const modelCheck = validateWelcomeModel(outcome.welcome);
      if (!modelCheck.ok) return modelCheck.reason;

      // 1. Unknown message type -> structured unknown_message error.
      const unknownType = "conformance_unknown_future_msg_v99";
      peer.sendJson({ type: unknownType, payload: { version: 99 } });
      const unknownErr = await expectErrorFrame(peer, "unknown_message", unknownType, timeoutMs, "unknown message type");
      if (unknownErr) return unknownErr;

      // 2. Malformed known message -> structured invalid_message error.
      peer.sendJson({ type: "heartbeat", lastRevision: "not-a-number" });
      const malformedErr = await expectErrorFrame(peer, "invalid_message", "heartbeat", timeoutMs, "malformed heartbeat");
      if (malformedErr) return malformedErr;

      // 3. Invalid JSON -> structured invalid_json error.
      peer.sendRaw("{not valid json");
      const jsonErr = await expectErrorFrame(peer, "invalid_json", null, timeoutMs, "invalid JSON");
      if (jsonErr) return jsonErr;

      // 4. Same connection still processes a valid heartbeat cleanly.
      const head = await expectHeartbeatHead(peer, modelCheck.revision, 1_700_000_000_004, timeoutMs);
      if (!head.ok) return `Connection did not recover after malformed messages: ${head.reason}`;
      return null;
    });
    if (firstConnProblem) return fail(id, firstConnProblem);

    // 5. A fresh subsequent peer connection still handshakes cleanly.
    const freshProblem = await withPeer(url, timeoutMs, async (peer) => {
      peer.sendJson(helloMessage(modelId));
      const outcome = await peer.receiveWelcome(timeoutMs);
      if (outcome.kind !== "welcome") {
        return `Subsequent peer handshake failed after malformed messages (${outcome.kind}${"reason" in outcome ? `: ${outcome.reason}` : ""}).`;
      }
      const modelCheck = validateWelcomeModel(outcome.welcome);
      return modelCheck.ok ? null : modelCheck.reason;
    });
    if (freshProblem) return fail(id, freshProblem);

    return pass(id);
  } catch (err) {
    return fail(id, errMsg(err));
  }
}

// ---------------------------------------------------------------- profile entrypoint

export async function protocolProfile(
  target: string | undefined,
  only: readonly string[] | undefined,
  options: ProtocolProfileOptions = {},
): Promise<ProtocolConformanceCheckResult[]> {
  const checks = resolveProtocolChecks(only);
  const timeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const resolved = target !== undefined ? normalizeProtocolTarget(target) : null;
  const ephemeral = resolved === null ? await startLoopbackSyncServer() : null;
  const url = resolved !== null ? resolved.url : (ephemeral ? ephemeral.url : "");
  const modelId = resolved?.modelId;
  const expectWireProbe = ephemeral !== null;

  try {
    const results: ProtocolConformanceCheckResult[] = [];
    for (const check of checks) {
      switch (check) {
        case "protocol:handshake-hello":
          results.push(await checkHandshakeHello(url, modelId, timeoutMs));
          break;
        case "protocol:feature-negotiation":
          results.push(await checkFeatureNegotiation(url, modelId, timeoutMs));
          break;
        case "protocol:tolerant-extra-fields":
          results.push(await checkTolerantExtraFields(url, modelId, timeoutMs));
          break;
        case "protocol:tolerant-read-roundtrip":
          results.push(await checkTolerantReadRoundtrip(url, modelId, timeoutMs, expectWireProbe));
          break;
        case "protocol:malformed-message-recovery":
          results.push(await checkMalformedMessageRecovery(url, modelId, timeoutMs));
          break;
      }
    }
    return results;
  } finally {
    await ephemeral?.close();
  }
}
