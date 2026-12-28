// SPDX-License-Identifier: Apache-2.0

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import {
  DEFAULT_TIMEOUT_MS,
  detectEnergyPlusBinary,
  readRunRequest,
  runEnergyPlusEpJson,
  type EnergyPlusRunnerOptions,
  type ExecFileFn,
  type ThermalWorkerRunResponse,
} from "./runner";

/**
 * Lightweight stateless HTTP server for "EnergyPlus version 26.1.0" software
 * (permitzip/mutinybim#306).
 *
 * Routes:
 * - `GET  /health` -> `{ ok, service, energyPlusAvailable, energyPlusVersion, engine }`
 * - `POST /v1/run` -> invokes `runEnergyPlusEpJson` (10 MB payload limit)
 */

export const DEFAULT_PORT = 8090;
export const DEFAULT_HOST = "0.0.0.0";
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

export interface ThermalWorkerServerOptions {
  readonly energyPlusBin?: string;
  readonly timeoutMs?: number;
  readonly maxTimeoutMs?: number;
  readonly maxBodyBytes?: number;
  /** Optional Bearer token required on `POST /v1/run` (defaults to `process.env.THERMAL_WORKER_API_KEY`). */
  readonly apiKey?: string;
  /** Optional outgoing Bearer token accepted during zero-downtime rotation (defaults to `process.env.THERMAL_WORKER_API_KEY_PREVIOUS`). */
  readonly previousApiKey?: string;
  /** Optional dynamic key resolver (e.g. secret manager with short TTL cache) returning active Bearer tokens (`current`, `previous`). */
  readonly resolveApiKeys?: () => Promise<readonly string[]> | readonly string[];
  /** When true (or `THERMAL_WORKER_REQUIRE_AUTH=true|1`), fail closed with 401 if no keys are configured. */
  readonly requireAuth?: boolean;
  readonly tmpBaseDir?: string;
  readonly execFileFn?: ExecFileFn;
}

class PayloadTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Request body exceeds ${limitBytes} byte limit.`);
    this.name = "PayloadTooLargeError";
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload, "utf8"),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        settled = true;
        req.pause();
        reject(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function normalizePathname(rawUrl: string | undefined): string {
  const parsed = new URL(rawUrl ?? "/", "http://localhost");
  const p = parsed.pathname.replace(/\/+$/, "");
  return p.length > 0 ? p : "/";
}

/**
 * Constant-time Bearer token comparison using CNSA 2.0 SHA-512 digests
 * (`docs/CRYPTOGRAPHY.md`, NIST FIPS 180-4) so neither secret length nor
 * prefix match leaks via timing side channels.
 */
export function timingSafeBearerMatch(presented: string, expected: string): boolean {
  if (!presented || !expected) return false;
  const a = createHash("sha512").update(presented, "utf8").digest();
  const b = createHash("sha512").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

function normalizeActiveKeys(keys: readonly (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const raw of keys) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

export function verifyBearerAuthorization(
  authHeader: string | undefined,
  expectedKeys: readonly (string | undefined)[],
  requireAuth: boolean,
): boolean {
  const active = normalizeActiveKeys(expectedKeys);
  if (active.length === 0) return !requireAuth;
  if (typeof authHeader !== "string") return false;
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  const presented = match?.[1];
  if (!presented) return false;
  // Evaluate every candidate key without short-circuiting so response timing
  // never reveals whether the current or previous rotation slot matched.
  let matched = false;
  for (const candidate of active) {
    if (timingSafeBearerMatch(presented, candidate)) matched = true;
  }
  return matched;
}

function checkBearerAuth(
  req: IncomingMessage,
  expectedKeys: readonly string[],
  requireAuth: boolean,
): boolean {
  return verifyBearerAuthorization(
    typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
    expectedKeys,
    requireAuth,
  );
}

export function httpStatusForRunResult(result: ThermalWorkerRunResponse): number {
  if (result.ok) return 200;
  if (result.code === "invalid_request") return 400;
  if (result.code === "energyplus_unavailable") return 503;
  return 500;
}

/**
 * Create a stateless HTTP server exposing `GET /health` and `POST /v1/run`.
 */
export function createThermalWorkerServer(opts?: ThermalWorkerServerOptions): Server {
  const maxBodyBytes = opts?.maxBodyBytes ?? MAX_BODY_BYTES;
  const expectedApiKey = opts?.apiKey !== undefined ? opts.apiKey : process.env.THERMAL_WORKER_API_KEY;
  const expectedPreviousApiKey =
    opts?.previousApiKey !== undefined ? opts.previousApiKey : process.env.THERMAL_WORKER_API_KEY_PREVIOUS;
  const envRequireAuth = (process.env.THERMAL_WORKER_REQUIRE_AUTH ?? "").trim().toLowerCase();
  const requireAuth = opts?.requireAuth ?? (envRequireAuth === "true" || envRequireAuth === "1");
  const resolveApiKeys = opts?.resolveApiKeys;
  const envTimeout = Number(process.env.THERMAL_WORKER_TIMEOUT_MS);
  const timeoutMs =
    opts?.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_TIMEOUT_MS);

  const runnerOpts: EnergyPlusRunnerOptions = {
    ...(opts?.energyPlusBin !== undefined ? { energyPlusBin: opts.energyPlusBin } : {}),
    timeoutMs,
    ...(opts?.maxTimeoutMs !== undefined ? { maxTimeoutMs: opts.maxTimeoutMs } : {}),
    ...(opts?.tmpBaseDir !== undefined ? { tmpBaseDir: opts.tmpBaseDir } : {}),
    ...(opts?.execFileFn !== undefined ? { execFileFn: opts.execFileFn } : {}),
  };

  return createServer((req, res) => {
    void (async () => {
      const method = (req.method ?? "GET").toUpperCase();
      const pathname = normalizePathname(req.url);

      if (method === "OPTIONS") {
        res.writeHead(204, { "cache-control": "no-store" });
        res.end();
        return;
      }

      if (pathname === "/health") {
        if (method !== "GET") {
          sendJson(res, 405, { ok: false, error: "Method Not Allowed. Use GET /health." });
          return;
        }
        const info = await detectEnergyPlusBinary(runnerOpts.energyPlusBin, {
          execFileFn: runnerOpts.execFileFn,
        });
        sendJson(res, 200, {
          ok: true,
          service: "thermal-worker",
          energyPlusAvailable: info.available,
          energyPlusVersion: info.version ?? null,
          engine: info.recommendedEngine,
        });
        return;
      }

      if (pathname === "/v1/run") {
        if (method !== "POST") {
          sendJson(res, 405, { ok: false, status: "failed", error: "Method Not Allowed. Use POST /v1/run." });
          return;
        }

        let activeKeys: string[];
        if (resolveApiKeys) {
          try {
            activeKeys = normalizeActiveKeys(await resolveApiKeys());
          } catch (err) {
            if (requireAuth) {
              sendJson(res, 503, {
                ok: false,
                status: "failed",
                error: `Authentication key provider unavailable: ${err instanceof Error ? err.message : String(err)}`,
              });
              return;
            }
            activeKeys = [];
          }
        } else {
          activeKeys = normalizeActiveKeys([expectedApiKey, expectedPreviousApiKey]);
        }

        if (!checkBearerAuth(req, activeKeys, requireAuth)) {
          sendJson(res, 401, { ok: false, status: "failed", error: "Unauthorized." });
          return;
        }

        const contentLengthHeader = req.headers["content-length"];
        if (contentLengthHeader !== undefined) {
          const declared = Number(contentLengthHeader);
          if (Number.isFinite(declared) && declared > maxBodyBytes) {
            sendJson(res, 413, {
              ok: false,
              status: "failed",
              error: `Request body exceeds ${maxBodyBytes} byte limit.`,
            });
            return;
          }
        }

        let rawBody: string;
        try {
          rawBody = await readRequestBody(req, maxBodyBytes);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { ok: false, status: "failed", error: err.message });
            return;
          }
          sendJson(res, 400, {
            ok: false,
            status: "failed",
            error: `Failed to read request body: ${err instanceof Error ? err.message : String(err)}`,
          });
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          sendJson(res, 400, {
            ok: false,
            status: "failed",
            code: "invalid_request",
            error: "Request body must be valid JSON.",
          });
          return;
        }

        const read = readRunRequest(parsed);
        if ("error" in read) {
          sendJson(res, 400, {
            ok: false,
            status: "failed",
            code: "invalid_request",
            error: read.error,
          });
          return;
        }

        const result = await runEnergyPlusEpJson(read.request, runnerOpts);
        sendJson(res, httpStatusForRunResult(result), result);
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not Found: ${method} ${pathname}` });
    })().catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });
}

const isDirectEntrypoint =
  typeof process.argv[1] === "string" &&
  /(?:^|[\\/])thermal-worker[\\/]src[\\/]server\.[cm]?[jt]s$/.test(resolve(process.argv[1]));

if (isDirectEntrypoint) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const host = process.env.HOST ?? DEFAULT_HOST;
  const server = createThermalWorkerServer();

  server.listen({ port: Number.isFinite(port) && port > 0 ? port : DEFAULT_PORT, host }, () => {
    void detectEnergyPlusBinary().then((info) => {
      const epStatus = info.available
        ? `energyplus=${info.version ?? "installed"} (${info.binary})`
        : `energyplus=unavailable (${info.binary})`;
      console.log(`[thermal-worker] listening on http://${host}:${port} (${epStatus})`);
    });
  });

  const shutdown = (signal: string): void => {
    console.log(`[thermal-worker] ${signal}: shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3_000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
