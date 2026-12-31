// SPDX-License-Identifier: Apache-2.0
//
// First slice of permitzip/mutinybim#3501:
// Records a person's opt-in for computer use as an expiring grant bound to a
// deterministic CNSA 2.0 sha384 digest over the canonical JSON of the exact
// request (mode, policy manifest digest, allowed hosts/apps, limits, timeouts,
// summary, nonce, and expiry).
//
// Invariants:
// - Requests are created only by our code, never by a model.
// - Decisions are accepted only from trusted channels ("terminal_prompt" or
//   "editor_dialog"), never from environment variables, config files, tool
//   arguments, or model messages.
// - Default is always Deny (blank, EOF, timeout, or non-yes answer).
// - This grant covers screen work only; it never approves BIM model edits.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createInterface } from "node:readline";
import {
  canonicalBytes,
  parseContentDigest,
  sha384Digest,
  utf8Bytes,
  type ContentDigest,
} from "@permitzip/bim-authorship";
import { z } from "zod";

export const SCREEN_CONSENT_SCHEMA_VERSION = 1 as const;

export const DEFAULT_REQUEST_EXPIRY_MS = 2 * 60 * 1000;
export const MAX_REQUEST_EXPIRY_MS = 10 * 60 * 1000;
export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_ABSOLUTE_TIMEOUT_MS = 30 * 60 * 1000;
export const MAX_ABSOLUTE_TIMEOUT_MS = 4 * 60 * 60 * 1000;
export const MAX_STEPS_CAP = 10_000;
export const MAX_ACTIONS_CAP = 10_000;
export const MAX_DURATION_MS_CAP = MAX_ABSOLUTE_TIMEOUT_MS;
export const MAX_SUMMARY_LENGTH = 400;
export const MAX_ALLOWED_TARGETS = 64;

const NONCE_RE = /^[0-9a-f]{32,128}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_RE = /\s/;
const BROWSER_DISALLOWED_HOST_RE = /[:/@?#]/;

export const SCREEN_CONSENT_MODES = ["read_only", "interact", "desktop"] as const;
export type ScreenConsentMode = (typeof SCREEN_CONSENT_MODES)[number];
export const ScreenConsentModeSchema = z.enum(SCREEN_CONSENT_MODES);

export const TRUSTED_CONSENT_CHANNELS = ["terminal_prompt", "editor_dialog"] as const;
export type TrustedConsentChannel = (typeof TRUSTED_CONSENT_CHANNELS)[number];
export const TrustedConsentChannelSchema = z.enum(TRUSTED_CONSENT_CHANNELS);

export const UNTRUSTED_CONSENT_CHANNELS = [
  "env",
  "config_file",
  "tool_arg",
  "model_message",
] as const;
export type UntrustedConsentChannel = (typeof UNTRUSTED_CONSENT_CHANNELS)[number];

/** Exact CNSA 2.0 `sha384:<96 lowercase hex>` content digest validated via `@permitzip/bim-authorship`. */
export const Sha384DigestSchema = z
  .string()
  .refine((value): value is ContentDigest => parseContentDigest(value)?.alg === "sha384", {
    message: "Expected a CNSA 2.0 sha384:<96 lowercase hex> digest.",
  });

export type Sha384Digest = `sha384:${string}`;

function isValidSha384Digest(value: unknown): value is Sha384Digest {
  return typeof value === "string" && parseContentDigest(value)?.alg === "sha384";
}

/**
 * Constant-time equality for two `sha384:<hex>` digests.
 * Rejects malformed or non-sha384 inputs before comparing bytes.
 */
export function timingSafeEqualDigest(expected: string, actual: string): boolean {
  if (!isValidSha384Digest(expected) || !isValidSha384Digest(actual)) return false;
  const expectedBytes = Buffer.from(expected, "utf8");
  const actualBytes = Buffer.from(actual, "utf8");
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}

/**
 * Compute a deterministic CNSA 2.0 `sha384:<hex>` digest over a policy manifest
 * (canonical JSON for structured objects, or exact UTF-8/raw bytes).
 */
export function computePolicyManifestDigest(manifest: unknown): Sha384Digest {
  if (manifest instanceof Uint8Array) return sha384Digest(manifest) as Sha384Digest;
  if (typeof manifest === "string") return sha384Digest(utf8Bytes(manifest)) as Sha384Digest;
  return sha384Digest(canonicalBytes(manifest)) as Sha384Digest;
}

/** Validate and normalize a single browser host (`host` or `host:port`) or desktop app identifier. */
export function normalizeAllowedTarget(mode: ScreenConsentMode, rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (trimmed.length === 0 || trimmed.length > 256) {
    throw new Error("Allowed target must be between 1 and 256 characters.");
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error("Allowed target must not contain control characters.");
  }
  if (trimmed.includes("*")) {
    throw new Error("Allowed target must not contain wildcards ('*'). List exact hosts or apps.");
  }
  if (mode === "desktop") {
    return trimmed;
  }

  // Browser modes ("read_only" | "interact"): require exact host or host:port (including bracketed IPv6).
  if (WHITESPACE_RE.test(trimmed)) {
    throw new Error("Browser host target must not contain whitespace.");
  }
  const lower = trimmed.toLowerCase();
  if (lower.includes("://") || lower.includes("/") || lower.includes("?") || lower.includes("#") || lower.includes("@")) {
    throw new Error("Browser target must be a bare host or host:port without scheme, path, query, or userinfo.");
  }
  if (lower.startsWith("[")) {
    const closeBracket = lower.indexOf("]");
    if (closeBracket <= 1) {
      throw new Error("Invalid bracketed IPv6 host target.");
    }
    const rest = lower.slice(closeBracket + 1);
    if (rest.length > 0 && !/^:\d{1,5}$/.test(rest)) {
      throw new Error("Invalid port on bracketed IPv6 host target.");
    }
    return lower;
  }
  const colonIdx = lower.indexOf(":");
  if (colonIdx !== -1) {
    const hostPart = lower.slice(0, colonIdx);
    const portPart = lower.slice(colonIdx + 1);
    if (!hostPart || BROWSER_DISALLOWED_HOST_RE.test(hostPart) || !/^\d{1,5}$/.test(portPart)) {
      throw new Error("Invalid browser host:port target.");
    }
    const portNum = Number(portPart);
    if (portNum < 1 || portNum > 65535) {
      throw new Error("Browser target port must be between 1 and 65535.");
    }
    return `${hostPart}:${portNum}`;
  }
  if (BROWSER_DISALLOWED_HOST_RE.test(lower)) {
    throw new Error("Invalid browser host target.");
  }
  return lower;
}

export const ScreenConsentLimitsSchema = z
  .object({
    maxSteps: z.number().int().min(1).max(MAX_STEPS_CAP),
    maxDurationMs: z.number().int().min(1_000).max(MAX_DURATION_MS_CAP),
    maxActions: z.number().int().min(1).max(MAX_ACTIONS_CAP),
  })
  .strict();

export type ScreenConsentLimits = z.infer<typeof ScreenConsentLimitsSchema>;

const RawAllowedTargetSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((v) => !CONTROL_CHAR_RE.test(v), "Target must not contain control characters.")
  .refine((v) => !v.includes("*"), "Target must not contain wildcards ('*').");

const IsoTimestampSchema = z.string().refine((value) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}, "Expected a canonical ISO-8601 UTC timestamp.");

export const ScreenConsentRequestPayloadSchema = z
  .object({
    schemaVersion: z.literal(SCREEN_CONSENT_SCHEMA_VERSION),
    nonce: z.string().regex(NONCE_RE, "Nonce must be 32–128 lowercase hex characters."),
    mode: ScreenConsentModeSchema,
    policyManifestDigest: Sha384DigestSchema,
    allowedTargets: z.array(RawAllowedTargetSchema).min(1).max(MAX_ALLOWED_TARGETS),
    limits: ScreenConsentLimitsSchema,
    summary: z
      .string()
      .trim()
      .min(1)
      .max(MAX_SUMMARY_LENGTH)
      .refine((v) => !CONTROL_CHAR_RE.test(v), "Summary must not contain control characters."),
    issuedAt: z.number().int().nonnegative(),
    issuedAtIso: IsoTimestampSchema,
    requestExpiresAt: z.number().int().positive(),
    idleTimeoutMs: z.number().int().min(1_000).max(MAX_ABSOLUTE_TIMEOUT_MS),
    absoluteTimeoutMs: z.number().int().min(1_000).max(MAX_ABSOLUTE_TIMEOUT_MS),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (new Date(data.issuedAt).toISOString() !== data.issuedAtIso) {
      ctx.addIssue({
        code: "custom",
        path: ["issuedAtIso"],
        message: "issuedAtIso must match issuedAt.",
      });
    }
    if (data.requestExpiresAt <= data.issuedAt) {
      ctx.addIssue({
        code: "custom",
        path: ["requestExpiresAt"],
        message: "requestExpiresAt must be strictly after issuedAt.",
      });
    }
    if (data.requestExpiresAt - data.issuedAt > MAX_REQUEST_EXPIRY_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["requestExpiresAt"],
        message: `Consent prompt expiry must not exceed ${MAX_REQUEST_EXPIRY_MS} ms.`,
      });
    }
    if (data.idleTimeoutMs > data.absoluteTimeoutMs) {
      ctx.addIssue({
        code: "custom",
        path: ["idleTimeoutMs"],
        message: "idleTimeoutMs must not exceed absoluteTimeoutMs.",
      });
    }
    const seen = new Set<string>();
    for (let i = 0; i < data.allowedTargets.length; i++) {
      const target = data.allowedTargets[i];
      if (target === undefined) continue;
      try {
        const normalized = normalizeAllowedTarget(data.mode, target);
        if (normalized !== target) {
          ctx.addIssue({
            code: "custom",
            path: ["allowedTargets", i],
            message: `Allowed target "${target}" must be normalized as "${normalized}".`,
          });
        }
        if (seen.has(normalized)) {
          ctx.addIssue({
            code: "custom",
            path: ["allowedTargets", i],
            message: `Duplicate allowed target "${normalized}".`,
          });
        }
        seen.add(normalized);
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          path: ["allowedTargets", i],
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });

export type ScreenConsentRequestPayload = z.infer<typeof ScreenConsentRequestPayloadSchema>;

/** Compute the deterministic `sha384:<hex>` digest over RFC 8785 canonical JSON of the request payload. */
export function computeConsentRequestDigest(payload: ScreenConsentRequestPayload): Sha384Digest {
  return sha384Digest(canonicalBytes(payload)) as Sha384Digest;
}

export const ScreenConsentRequestSchema = ScreenConsentRequestPayloadSchema.safeExtend({
  requestDigest: Sha384DigestSchema,
})
  .strict()
  .superRefine((data, ctx) => {
    const { requestDigest, ...payload } = data;
    const expected = computeConsentRequestDigest(payload);
    if (!timingSafeEqualDigest(expected, requestDigest)) {
      ctx.addIssue({
        code: "custom",
        path: ["requestDigest"],
        message: "requestDigest does not match the canonical sha384 digest of the request payload.",
      });
    }
  });

export type ScreenConsentRequest = z.infer<typeof ScreenConsentRequestSchema>;

export const ScreenConsentAnswerSchema = z
  .object({
    channel: TrustedConsentChannelSchema,
    approved: z.boolean(),
    requestDigest: Sha384DigestSchema,
    answeredAt: z.number().int().nonnegative(),
  })
  .strict();

export type ScreenConsentAnswer = z.infer<typeof ScreenConsentAnswerSchema>;

export const ScreenConsentGrantSchema = z
  .object({
    schemaVersion: z.literal(SCREEN_CONSENT_SCHEMA_VERSION),
    grantId: z.string().regex(NONCE_RE, "grantId must be 32–128 lowercase hex characters."),
    requestDigest: Sha384DigestSchema,
    request: ScreenConsentRequestSchema,
    channel: TrustedConsentChannelSchema,
    answeredAt: z.number().int().nonnegative(),
    answeredAtIso: IsoTimestampSchema,
    absoluteExpiresAt: z.number().int().positive(),
    lastActivityAt: z.number().int().nonnegative(),
    idleExpiresAt: z.number().int().positive(),
    revoked: z.boolean(),
    revokedAt: z.number().int().nonnegative().nullable(),
    revokedReason: z.string().max(200).nullable(),
    stepsUsed: z.number().int().nonnegative(),
    actionsUsed: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((grant, ctx) => {
    if (!timingSafeEqualDigest(grant.request.requestDigest, grant.requestDigest)) {
      ctx.addIssue({
        code: "custom",
        path: ["requestDigest"],
        message: "Grant requestDigest must match request.requestDigest.",
      });
    }
    if (new Date(grant.answeredAt).toISOString() !== grant.answeredAtIso) {
      ctx.addIssue({
        code: "custom",
        path: ["answeredAtIso"],
        message: "answeredAtIso must match answeredAt.",
      });
    }
    if (grant.answeredAt < grant.request.issuedAt || grant.answeredAt >= grant.request.requestExpiresAt) {
      ctx.addIssue({
        code: "custom",
        path: ["answeredAt"],
        message: "answeredAt must fall within the request's active prompt window.",
      });
    }
    const expectedAbsolute = grant.answeredAt + grant.request.absoluteTimeoutMs;
    if (grant.absoluteExpiresAt !== expectedAbsolute) {
      ctx.addIssue({
        code: "custom",
        path: ["absoluteExpiresAt"],
        message: "absoluteExpiresAt must equal answeredAt + request.absoluteTimeoutMs.",
      });
    }
    if (grant.lastActivityAt < grant.answeredAt) {
      ctx.addIssue({
        code: "custom",
        path: ["lastActivityAt"],
        message: "lastActivityAt must not predate answeredAt.",
      });
    }
    const maxIdleDeadline = Math.min(
      grant.lastActivityAt + grant.request.idleTimeoutMs,
      grant.absoluteExpiresAt,
    );
    if (grant.idleExpiresAt > maxIdleDeadline) {
      ctx.addIssue({
        code: "custom",
        path: ["idleExpiresAt"],
        message: "idleExpiresAt cannot exceed min(lastActivityAt + idleTimeoutMs, absoluteExpiresAt).",
      });
    }
    if (grant.revoked && grant.revokedAt === null) {
      ctx.addIssue({
        code: "custom",
        path: ["revokedAt"],
        message: "Revoked grants must record revokedAt.",
      });
    }
  });

export type ScreenConsentGrant = z.infer<typeof ScreenConsentGrantSchema>;

export const ScreenConsentTraceHeaderSchema = z
  .object({
    schemaVersion: z.literal(SCREEN_CONSENT_SCHEMA_VERSION),
    requestDigest: Sha384DigestSchema,
    summary: z.string().min(1).max(MAX_SUMMARY_LENGTH),
    answeredAt: IsoTimestampSchema,
    mode: ScreenConsentModeSchema,
    policyManifestDigest: Sha384DigestSchema,
  })
  .strict();

export type ScreenConsentTraceHeader = z.infer<typeof ScreenConsentTraceHeaderSchema>;

export type ConsentRefusalCode =
  | "invalid_request"
  | "invalid_answer"
  | "invalid_grant"
  | "untrusted_channel"
  | "denied"
  | "digest_mismatch"
  | "request_expired"
  | "policy_manifest_changed"
  | "grant_revoked"
  | "grant_expired_absolute"
  | "grant_expired_idle"
  | "mode_not_covered"
  | "target_not_allowed"
  | "step_limit_exceeded"
  | "action_limit_exceeded"
  | "duration_limit_exceeded";

export interface ConsentRefusal {
  readonly ok: false;
  readonly code: ConsentRefusalCode;
  readonly message: string;
}

export type IssueGrantResult =
  | { readonly ok: true; readonly grant: ScreenConsentGrant }
  | ConsentRefusal;

export type VerifyGrantResult =
  | { readonly ok: true; readonly grant: ScreenConsentGrant }
  | ConsentRefusal;

export type CheckGrantActionResult =
  | {
      readonly ok: true;
      readonly grant: ScreenConsentGrant;
      readonly traceHeader: ScreenConsentTraceHeader;
    }
  | ConsentRefusal;

export interface CreateScreenConsentRequestInput {
  readonly mode: ScreenConsentMode;
  readonly policyManifestDigest: string;
  readonly allowedTargets: readonly string[];
  readonly limits: ScreenConsentLimits;
  readonly summary: string;
  /** Prompt expiry window in ms (default 2 minutes, capped at 10 minutes). */
  readonly requestExpiryMs?: number;
  /** Grant idle timeout in ms (default 5 minutes). */
  readonly idleTimeoutMs?: number;
  /** Grant absolute timeout in ms (default 30 minutes). */
  readonly absoluteTimeoutMs?: number;
  /** Clock hook for deterministic tests. Defaults to `Date.now`. */
  readonly now?: () => number;
}

/**
 * Create a new consent request bound to a fresh cryptographic nonce and
 * deterministic CNSA 2.0 `sha384` canonical digest. Called only by our host
 * code — never by the model.
 */
export function createScreenConsentRequest(input: CreateScreenConsentRequestInput): ScreenConsentRequest {
  const nowMs = Math.trunc((input.now ?? Date.now)());
  const requestExpiryMs = input.requestExpiryMs ?? DEFAULT_REQUEST_EXPIRY_MS;
  const idleTimeoutMs = input.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const absoluteTimeoutMs = input.absoluteTimeoutMs ?? DEFAULT_ABSOLUTE_TIMEOUT_MS;

  const normalizedTargets: string[] = [];
  const seen = new Set<string>();
  for (const rawTarget of input.allowedTargets) {
    const normalized = normalizeAllowedTarget(input.mode, rawTarget);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      normalizedTargets.push(normalized);
    }
  }

  const payload = ScreenConsentRequestPayloadSchema.parse({
    schemaVersion: SCREEN_CONSENT_SCHEMA_VERSION,
    nonce: randomBytes(16).toString("hex"),
    mode: input.mode,
    policyManifestDigest: input.policyManifestDigest,
    allowedTargets: normalizedTargets,
    limits: input.limits,
    summary: input.summary.trim(),
    issuedAt: nowMs,
    issuedAtIso: new Date(nowMs).toISOString(),
    requestExpiresAt: nowMs + requestExpiryMs,
    idleTimeoutMs,
    absoluteTimeoutMs,
  });

  const requestDigest = computeConsentRequestDigest(payload);
  return ScreenConsentRequestSchema.parse({
    ...payload,
    requestDigest,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTrustedChannel(value: unknown): value is TrustedConsentChannel {
  return value === "terminal_prompt" || value === "editor_dialog";
}

function validateRequestWithDigest(request: unknown): { readonly ok: true; readonly request: ScreenConsentRequest } | ConsentRefusal {
  if (!isRecord(request)) {
    return {
      ok: false,
      code: "invalid_request",
      message: "Consent request is missing or not a valid object.",
    };
  }
  const { requestDigest, ...rest } = request;
  const payloadParsed = ScreenConsentRequestPayloadSchema.safeParse(rest);
  if (!payloadParsed.success) {
    return {
      ok: false,
      code: "invalid_request",
      message: `Consent request failed validation: ${payloadParsed.error.issues[0]?.message ?? "invalid fields"}`,
    };
  }
  if (typeof requestDigest !== "string" || !isValidSha384Digest(requestDigest)) {
    return {
      ok: false,
      code: "digest_mismatch",
      message: "Consent request is missing a valid sha384 requestDigest.",
    };
  }
  const expectedDigest = computeConsentRequestDigest(payloadParsed.data);
  if (!timingSafeEqualDigest(expectedDigest, requestDigest)) {
    return {
      ok: false,
      code: "digest_mismatch",
      message: "Consent request digest does not match its payload (request may have been altered).",
    };
  }
  const fullParsed = ScreenConsentRequestSchema.safeParse({
    ...payloadParsed.data,
    requestDigest,
  });
  if (!fullParsed.success) {
    return {
      ok: false,
      code: "invalid_request",
      message: `Consent request failed validation: ${fullParsed.error.issues[0]?.message ?? "invalid request"}`,
    };
  }
  return { ok: true, request: fullParsed.data };
}

export interface IssueScreenConsentGrantParams {
  readonly request: ScreenConsentRequest;
  readonly answer: unknown;
  readonly currentPolicyManifestDigest: string;
  readonly nowMs?: number;
}

/**
 * Verify a person's consent decision from a trusted channel and issue an
 * expiring grant bound to the request's `sha384` digest and policy manifest.
 */
export function issueScreenConsentGrant(params: IssueScreenConsentGrantParams): IssueGrantResult {
  const validatedRequest = validateRequestWithDigest(params.request);
  if (!validatedRequest.ok) return validatedRequest;
  const req = validatedRequest.request;

  if (!isRecord(params.answer)) {
    return {
      ok: false,
      code: "invalid_answer",
      message: "Refused: consent answer is missing or malformed. Default is Deny.",
    };
  }

  const rawChannel = params.answer.channel;
  if (!isTrustedChannel(rawChannel)) {
    const channelLabel = typeof rawChannel === "string" ? `"${rawChannel}"` : "unknown";
    return {
      ok: false,
      code: "untrusted_channel",
      message: `Refused: consent channel ${channelLabel} is not trusted. Only an interactive terminal prompt or editor dialog can grant screen access (never env vars, config files, tool args, or model messages).`,
    };
  }

  if (params.answer.approved !== true) {
    return {
      ok: false,
      code: "denied",
      message: "Screen access denied. Nothing was started.",
    };
  }

  const rawAnswerDigest = params.answer.requestDigest;
  if (typeof rawAnswerDigest !== "string" || !timingSafeEqualDigest(req.requestDigest, rawAnswerDigest)) {
    return {
      ok: false,
      code: "digest_mismatch",
      message: "Refused: the consent answer does not match this exact request's sha384 digest.",
    };
  }

  const candidateNow =
    params.nowMs ??
    (typeof params.answer.answeredAt === "number" ? params.answer.answeredAt : Date.now());
  if (!Number.isInteger(candidateNow) || candidateNow < 0) {
    return {
      ok: false,
      code: "invalid_answer",
      message: "Refused: answer timestamp must be a valid epoch millisecond integer.",
    };
  }
  if (candidateNow < req.issuedAt) {
    return {
      ok: false,
      code: "invalid_answer",
      message: "Refused: consent answer timestamp predates when the request was issued.",
    };
  }
  if (candidateNow >= req.requestExpiresAt) {
    return {
      ok: false,
      code: "request_expired",
      message: "Refused: this consent request expired before it was approved. Start a fresh request.",
    };
  }

  if (!timingSafeEqualDigest(req.policyManifestDigest, params.currentPolicyManifestDigest)) {
    return {
      ok: false,
      code: "policy_manifest_changed",
      message: "Refused: the policy manifest changed after this consent request was built. Ask again under the current policy.",
    };
  }

  const parsedAnswer = ScreenConsentAnswerSchema.safeParse({
    channel: rawChannel,
    approved: true,
    requestDigest: rawAnswerDigest,
    answeredAt: candidateNow,
  });
  if (!parsedAnswer.success) {
    return {
      ok: false,
      code: "invalid_answer",
      message: `Refused: consent answer failed validation (${parsedAnswer.error.issues[0]?.message ?? "invalid answer"}).`,
    };
  }

  const absoluteExpiresAt = candidateNow + req.absoluteTimeoutMs;
  const idleExpiresAt = Math.min(candidateNow + req.idleTimeoutMs, absoluteExpiresAt);

  const grant = ScreenConsentGrantSchema.parse({
    schemaVersion: SCREEN_CONSENT_SCHEMA_VERSION,
    grantId: randomBytes(16).toString("hex"),
    requestDigest: req.requestDigest,
    request: req,
    channel: parsedAnswer.data.channel,
    answeredAt: candidateNow,
    answeredAtIso: new Date(candidateNow).toISOString(),
    absoluteExpiresAt,
    lastActivityAt: candidateNow,
    idleExpiresAt,
    revoked: false,
    revokedAt: null,
    revokedReason: null,
    stepsUsed: 0,
    actionsUsed: 0,
  });

  return { ok: true, grant };
}

export interface VerifyScreenConsentGrantParams {
  readonly grant: unknown;
  readonly currentPolicyManifestDigest: string;
  readonly nowMs?: number;
}

/**
 * Verify that an existing consent grant is intact, unrevoked, still within its
 * idle, absolute, and maxDuration limits, and bound to the current policy manifest.
 */
export function verifyScreenConsentGrant(params: VerifyScreenConsentGrantParams): VerifyGrantResult {
  const parsed = ScreenConsentGrantSchema.safeParse(params.grant);
  if (!parsed.success) {
    return {
      ok: false,
      code: "invalid_grant",
      message: `Refused: screen consent grant is invalid or tampered (${parsed.error.issues[0]?.message ?? "schema check failed"}).`,
    };
  }
  const grant = parsed.data;
  const nowMs = Math.trunc(params.nowMs ?? Date.now());

  if (grant.revoked) {
    return {
      ok: false,
      code: "grant_revoked",
      message: `Refused: this screen consent grant was permanently revoked${grant.revokedReason ? ` (${grant.revokedReason})` : ""}.`,
    };
  }

  if (!timingSafeEqualDigest(grant.request.policyManifestDigest, params.currentPolicyManifestDigest)) {
    return {
      ok: false,
      code: "policy_manifest_changed",
      message: "Refused: the policy manifest digest changed since this grant was issued. Request fresh consent.",
    };
  }

  if (nowMs >= grant.absoluteExpiresAt) {
    return {
      ok: false,
      code: "grant_expired_absolute",
      message: "Refused: this screen consent grant reached its absolute expiry limit.",
    };
  }

  if (nowMs >= grant.idleExpiresAt || nowMs >= grant.lastActivityAt + grant.request.idleTimeoutMs) {
    return {
      ok: false,
      code: "grant_expired_idle",
      message: "Refused: this screen consent grant expired due to inactivity (idle timeout).",
    };
  }

  if (nowMs - grant.answeredAt >= grant.request.limits.maxDurationMs) {
    return {
      ok: false,
      code: "duration_limit_exceeded",
      message: "Refused: this screen consent grant reached its maximum allowed duration.",
    };
  }

  return { ok: true, grant };
}

/**
 * Permanently latch revocation on a grant (e.g., when the person hits the stop key).
 * Revocation is monotonic and can never be cleared.
 */
export function revokeScreenConsentGrant(
  grant: ScreenConsentGrant,
  options?: { readonly reason?: string; readonly nowMs?: number },
): ScreenConsentGrant {
  if (grant.revoked) return grant;
  const revokedAt = Math.trunc(options?.nowMs ?? Date.now());
  const rawReason = options?.reason?.trim();
  const revokedReason = rawReason && rawReason.length > 0 ? rawReason.slice(0, 200) : "Revoked by stop key";
  return ScreenConsentGrantSchema.parse({
    ...grant,
    revoked: true,
    revokedAt,
    revokedReason,
  });
}

/**
 * Mode coverage check:
 * - `"read_only"` covers only `"read_only"` (never `"interact"` or `"desktop"`).
 * - `"interact"` covers `"read_only"` and `"interact"` (never `"desktop"`).
 * - `"desktop"` requires its own explicit `"desktop"` grant and covers `"desktop"` only.
 */
export function isModeCovered(grantedMode: ScreenConsentMode, requestedMode: ScreenConsentMode): boolean {
  if (requestedMode === "desktop") return grantedMode === "desktop";
  if (grantedMode === "desktop") return false;
  if (requestedMode === "interact") return grantedMode === "interact";
  return grantedMode === "read_only" || grantedMode === "interact";
}

function isTargetAllowed(
  mode: ScreenConsentMode,
  allowedTargets: readonly string[],
  candidateTarget: string,
): boolean {
  try {
    const normalized = normalizeAllowedTarget(mode, candidateTarget);
    return allowedTargets.includes(normalized);
  } catch {
    return false;
  }
}

export interface CheckGrantForActionParams {
  readonly grant: ScreenConsentGrant;
  readonly currentPolicyManifestDigest: string;
  readonly mode: ScreenConsentMode;
  readonly target: string;
  readonly stepCost?: number;
  readonly actionCost?: number;
  readonly nowMs?: number;
}

/**
 * Enforce a grant for a specific screen action, updating `lastActivityAt`,
 * `idleExpiresAt` (capped at `absoluteExpiresAt`), `stepsUsed`, and `actionsUsed`.
 */
export function checkGrantForAction(params: CheckGrantForActionParams): CheckGrantActionResult {
  const nowMs = Math.trunc(params.nowMs ?? Date.now());
  const verified = verifyScreenConsentGrant({
    grant: params.grant,
    currentPolicyManifestDigest: params.currentPolicyManifestDigest,
    nowMs,
  });
  if (!verified.ok) return verified;

  const grant = verified.grant;

  if (!isModeCovered(grant.request.mode, params.mode)) {
    return {
      ok: false,
      code: "mode_not_covered",
      message:
        params.mode === "desktop"
          ? `Refused: desktop mode requires its own explicit "desktop" grant (current grant only covers "${grant.request.mode}").`
          : `Refused: current "${grant.request.mode}" grant does not cover "${params.mode}" actions.`,
    };
  }

  if (!isTargetAllowed(grant.request.mode, grant.request.allowedTargets, params.target)) {
    return {
      ok: false,
      code: "target_not_allowed",
      message: `Refused: target "${params.target}" is outside this grant's allowed targets (${grant.request.allowedTargets.join(", ")}).`,
    };
  }

  const stepCost = params.stepCost ?? 1;
  const actionCost = params.actionCost ?? 1;
  if (!Number.isInteger(stepCost) || stepCost < 0 || !Number.isInteger(actionCost) || actionCost < 0) {
    return {
      ok: false,
      code: "invalid_request",
      message: "stepCost and actionCost must be non-negative integers.",
    };
  }

  if (grant.stepsUsed + stepCost > grant.request.limits.maxSteps) {
    return {
      ok: false,
      code: "step_limit_exceeded",
      message: `Refused: step limit reached (${grant.stepsUsed}/${grant.request.limits.maxSteps} steps used).`,
    };
  }

  if (grant.actionsUsed + actionCost > grant.request.limits.maxActions) {
    return {
      ok: false,
      code: "action_limit_exceeded",
      message: `Refused: action limit reached (${grant.actionsUsed}/${grant.request.limits.maxActions} actions used).`,
    };
  }

  const nextLastActivityAt = Math.max(grant.lastActivityAt, nowMs);
  const nextIdleExpiresAt = Math.min(
    nextLastActivityAt + grant.request.idleTimeoutMs,
    grant.absoluteExpiresAt,
  );

  const updatedGrant = ScreenConsentGrantSchema.parse({
    ...grant,
    lastActivityAt: nextLastActivityAt,
    idleExpiresAt: nextIdleExpiresAt,
    stepsUsed: grant.stepsUsed + stepCost,
    actionsUsed: grant.actionsUsed + actionCost,
  });

  return {
    ok: true,
    grant: updatedGrant,
    traceHeader: buildConsentTraceHeader(updatedGrant),
  };
}

/**
 * Build the secret-free trace header recorded on screen-use traces to prove
 * exactly what the person agreed to and when.
 */
export function buildConsentTraceHeader(grant: ScreenConsentGrant): ScreenConsentTraceHeader {
  const parsed = ScreenConsentGrantSchema.parse(grant);
  return ScreenConsentTraceHeaderSchema.parse({
    schemaVersion: SCREEN_CONSENT_SCHEMA_VERSION,
    requestDigest: parsed.requestDigest,
    summary: parsed.request.summary,
    answeredAt: parsed.answeredAtIso,
    mode: parsed.request.mode,
    policyManifestDigest: parsed.request.policyManifestDigest,
  });
}

function formatDurationMs(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
}

export function formatDigestPrefix(digest: string, hexChars = 16): string {
  const parsed = parseContentDigest(digest);
  if (!parsed) return digest;
  return `${parsed.alg}:${parsed.hex.slice(0, hexChars)}…`;
}

/** Render the plain-language terminal prompt block shown to the person before screen access begins. */
export function formatTerminalConsentPrompt(request: ScreenConsentRequest): string {
  const targetLabel = request.mode === "desktop" ? "Allowed apps" : "Allowed hosts";
  const modeNote =
    request.mode === "desktop"
      ? "Desktop mode requires its own explicit grant."
      : request.mode === "read_only"
        ? "Read-only mode still asks once for this session."
        : "Interactive browser mode (does not cover desktop apps).";
  return [
    "",
    "MutinyBIM screen consent required (default: No / Deny)",
    `  Mode:            ${request.mode} — ${modeNote}`,
    `  Summary:         ${request.summary}`,
    `  ${targetLabel}:${" ".repeat(Math.max(1, 16 - targetLabel.length))}${request.allowedTargets.join(", ")}`,
    `  Limits:          ${request.limits.maxSteps} steps, ${request.limits.maxActions} actions, ${formatDurationMs(request.limits.maxDurationMs)} max duration`,
    `  Grant timeouts:  idle ${formatDurationMs(request.idleTimeoutMs)}, absolute ${formatDurationMs(request.absoluteTimeoutMs)}`,
    `  Policy manifest: ${formatDigestPrefix(request.policyManifestDigest)}`,
    `  Request digest:  ${request.requestDigest}`,
    "  Note:            Covers screen work only. Never approves BIM model edits.",
    "",
    "Allow this session? [y/N]: ",
  ].join("\n");
}

export interface PromptTerminalConsentOptions {
  readonly request: ScreenConsentRequest;
  readonly currentPolicyManifestDigest: string;
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly now?: () => number;
  /** Optional prompt timeout in ms (always clamped to the request's remaining lifetime). */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/**
 * Ask the person directly in their terminal to approve or deny a screen
 * consent request. Never reads environment variables or config files, always
 * defaults to Deny on blank/Enter/EOF/timeout/non-yes, and requires explicit
 * confirmation even for `"read_only"` mode.
 */
export async function promptTerminalConsent(
  options: PromptTerminalConsentOptions,
): Promise<IssueGrantResult> {
  const now = options.now ?? Date.now;
  const validated = validateRequestWithDigest(options.request);
  if (!validated.ok) return validated;
  const request = validated.request;

  const startMs = Math.trunc(now());
  const remainingMs = request.requestExpiresAt - startMs;
  if (remainingMs <= 0) {
    return {
      ok: false,
      code: "request_expired",
      message: "Refused: this consent request has already expired. Start a fresh request.",
    };
  }

  if (!timingSafeEqualDigest(request.policyManifestDigest, options.currentPolicyManifestDigest)) {
    return {
      ok: false,
      code: "policy_manifest_changed",
      message: "Refused: the policy manifest changed before consent could be requested.",
    };
  }

  // Never hang in non-interactive headless terminals when no test stream is injected.
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  if (!options.stdin && !(process.stdin as { isTTY?: boolean }).isTTY) {
    return {
      ok: false,
      code: "denied",
      message: "Refused: no interactive terminal is available to confirm screen consent. Default is Deny.",
    };
  }

  if (options.signal?.aborted) {
    return {
      ok: false,
      code: "denied",
      message: "Screen consent prompt was cancelled before approval. Default is Deny.",
    };
  }

  const effectiveTimeoutMs =
    options.timeoutMs !== undefined
      ? Math.max(1, Math.min(Math.trunc(options.timeoutMs), remainingMs))
      : remainingMs;

  stdout.write(formatTerminalConsentPrompt(request));

  const outcome = await new Promise<
    | { readonly kind: "line"; readonly text: string }
    | { readonly kind: "eof" }
    | { readonly kind: "timeout" }
    | { readonly kind: "aborted" }
  >((resolve) => {
    let settled = false;
    const rl = createInterface({ input: stdin, terminal: false });

    const finish = (
      result:
        | { readonly kind: "line"; readonly text: string }
        | { readonly kind: "eof" }
        | { readonly kind: "timeout" }
        | { readonly kind: "aborted" },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      rl.removeListener("line", onLine);
      rl.removeListener("close", onClose);
      rl.close();
      resolve(result);
    };

    const onLine = (line: string) => finish({ kind: "line", text: line });
    const onClose = () => finish({ kind: "eof" });
    const onAbort = () => finish({ kind: "aborted" });

    const timer = setTimeout(() => finish({ kind: "timeout" }), effectiveTimeoutMs);
    rl.once("line", onLine);
    rl.once("close", onClose);
    options.signal?.addEventListener("abort", onAbort, { once: true });
  });

  if (outcome.kind === "timeout") {
    stdout.write("\nTimed out waiting for consent. Denied.\n");
    return {
      ok: false,
      code: "denied",
      message: "Refused: no consent answer arrived in time. Default is Deny.",
    };
  }
  if (outcome.kind === "eof") {
    stdout.write("\nNo consent answer received (EOF). Denied.\n");
    return {
      ok: false,
      code: "denied",
      message: "Refused: terminal input closed without approval (EOF). Default is Deny.",
    };
  }
  if (outcome.kind === "aborted") {
    stdout.write("\nConsent prompt cancelled. Denied.\n");
    return {
      ok: false,
      code: "denied",
      message: "Refused: consent prompt was cancelled. Default is Deny.",
    };
  }

  const normalizedAnswer = outcome.text.trim().toLowerCase();
  const approved = normalizedAnswer === "y" || normalizedAnswer === "yes";
  const answeredAt = Math.trunc(now());

  return issueScreenConsentGrant({
    request,
    answer: {
      channel: "terminal_prompt",
      approved,
      requestDigest: request.requestDigest,
      answeredAt,
    },
    currentPolicyManifestDigest: options.currentPolicyManifestDigest,
    nowMs: answeredAt,
  });
}
