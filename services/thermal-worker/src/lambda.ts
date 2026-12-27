// SPDX-License-Identifier: Apache-2.0

import {
  DEFAULT_TIMEOUT_MS,
  detectEnergyPlusBinary,
  readRunRequest,
  runEnergyPlusEpJson,
  type EnergyPlusRunnerOptions,
  type ExecFileFn,
} from "./runner";
import { httpStatusForRunResult, MAX_BODY_BYTES, verifyBearerAuthorization } from "./server";

/**
 * Zero-dependency AWS Lambda Container Image handler for "EnergyPlus version 26.1.0"
 * software (permitzip/mutinybim#306).
 *
 * Supports AWS Lambda Function URLs, API Gateway HTTP API v2, and API Gateway
 * REST API v1 events over `GET /health` and `POST /v1/run` for scale-to-zero
 * deployments.
 */

export interface LambdaHttpEvent {
  readonly version?: string;
  readonly rawPath?: string;
  readonly path?: string;
  readonly httpMethod?: string;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly body?: string | null;
  readonly isBase64Encoded?: boolean;
  readonly requestContext?: {
    readonly stage?: string;
    readonly http?: {
      readonly method?: string;
      readonly path?: string;
    };
  };
}

export interface LambdaHttpResponse {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface ThermalLambdaHandlerOptions {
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

const JSON_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
});

function jsonResponse(statusCode: number, body: unknown): LambdaHttpResponse {
  return {
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  };
}

function extractMethod(event: LambdaHttpEvent): string {
  const m = event.requestContext?.http?.method ?? event.httpMethod ?? "GET";
  return m.toUpperCase();
}

function extractPathname(event: LambdaHttpEvent): string {
  let raw = event.rawPath ?? event.requestContext?.http?.path ?? event.path ?? "/";
  const stage = event.requestContext?.stage;
  if (stage && stage !== "$default") {
    const prefix = `/${stage}`;
    if (raw === prefix) raw = "/";
    else if (raw.startsWith(`${prefix}/`)) raw = raw.slice(prefix.length);
  }
  const clean = raw.replace(/\?[\s\S]*/, "").replace(/\/+$/, "");
  return clean.length > 0 ? clean : "/";
}

function getHeader(headers: LambdaHttpEvent["headers"], name: string): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

function decodeEventBody(event: LambdaHttpEvent): { readonly text: string; readonly byteLength: number } {
  if (typeof event.body !== "string" || event.body.length === 0) {
    return { text: "", byteLength: 0 };
  }
  if (event.isBase64Encoded) {
    const buf = Buffer.from(event.body, "base64");
    return { text: buf.toString("utf8"), byteLength: buf.length };
  }
  return { text: event.body, byteLength: Buffer.byteLength(event.body, "utf8") };
}

/**
 * Create a testable AWS Lambda handler bound to custom runner options.
 */
export function createLambdaHandler(
  opts?: ThermalLambdaHandlerOptions,
): (event: LambdaHttpEvent) => Promise<LambdaHttpResponse> {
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

  return async (event: LambdaHttpEvent): Promise<LambdaHttpResponse> => {
    const method = extractMethod(event);
    const pathname = extractPathname(event);

    if (method === "OPTIONS") {
      return { statusCode: 204, headers: { "cache-control": "no-store" }, body: "" };
    }

    if (pathname === "/health") {
      if (method !== "GET") {
        return jsonResponse(405, { ok: false, error: "Method Not Allowed. Use GET /health." });
      }
      const info = await detectEnergyPlusBinary(runnerOpts.energyPlusBin, {
        execFileFn: runnerOpts.execFileFn,
      });
      return jsonResponse(200, {
        ok: true,
        service: "thermal-worker",
        energyPlusAvailable: info.available,
        energyPlusVersion: info.version ?? null,
        engine: info.recommendedEngine,
      });
    }

    if (pathname === "/v1/run") {
      if (method !== "POST") {
        return jsonResponse(405, { ok: false, status: "failed", error: "Method Not Allowed. Use POST /v1/run." });
      }

      let activeKeys: readonly (string | undefined)[];
      if (resolveApiKeys) {
        try {
          activeKeys = await resolveApiKeys();
        } catch (err) {
          if (requireAuth) {
            return jsonResponse(503, {
              ok: false,
              status: "failed",
              error: `Authentication key provider unavailable: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
          activeKeys = [];
        }
      } else {
        activeKeys = [expectedApiKey, expectedPreviousApiKey];
      }

      if (!verifyBearerAuthorization(getHeader(event.headers, "authorization"), activeKeys, requireAuth)) {
        return jsonResponse(401, { ok: false, status: "failed", error: "Unauthorized." });
      }

      const { text, byteLength } = decodeEventBody(event);
      if (byteLength > maxBodyBytes) {
        return jsonResponse(413, {
          ok: false,
          status: "failed",
          error: `Request body exceeds ${maxBodyBytes} byte limit.`,
        });
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return jsonResponse(400, {
          ok: false,
          status: "failed",
          code: "invalid_request",
          error: "Request body must be valid JSON.",
        });
      }

      const read = readRunRequest(parsed);
      if ("error" in read) {
        return jsonResponse(400, {
          ok: false,
          status: "failed",
          code: "invalid_request",
          error: read.error,
        });
      }

      const result = await runEnergyPlusEpJson(read.request, runnerOpts);
      return jsonResponse(httpStatusForRunResult(result), result);
    }

    return jsonResponse(404, { ok: false, error: `Not Found: ${method} ${pathname}` });
  };
}

/**
 * Default AWS Lambda entrypoint (`src/lambda.handler`).
 */
export async function handler(event: LambdaHttpEvent): Promise<LambdaHttpResponse> {
  return createLambdaHandler()(event);
}
