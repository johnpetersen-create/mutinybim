// SPDX-License-Identifier: Apache-2.0
//
// Computer-use trace redaction, SHA-384 content-addressed blob storage,
// private-folder permission checks, and session budget enforcement (#3503).
//
// Design invariants:
// - One redaction function (`redactTraceRecord`) serves every writer before
//   anything reaches disk.
// - Typed text becomes `<redacted N chars>` (exact length, never characters).
// - Keys match as whole words after splitting camelCase and separators, so
//   `apiKey` / `api_key` match while `hotkey` stays readable.
// - URLs keep scheme, host, and path only (userinfo, query, fragment dropped).
// - Errors keep error type/code and our own message, never raw page/app text.
// - Steps in a protected field or private window go to the suppressed channel
//   with only `{ step, channel: "suppressed", reason, timestamp }`.
// - Blobs (accessibility trees and opt-in screenshots) are stored once by
//   CNSA 2.0 `sha384` digest (`@permitzip/bim-authorship`) and verified on read.
// - Trace folders must be outside the repository source tree and private to
//   the current user (`0o700` on POSIX).
// - Sessions stop cleanly at size, event, file, or line budgets and emit one
//   final `budget_exceeded` marker.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  closeSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  CONTENT_DIGEST_RE,
  canonicalBytes,
  parseContentDigest,
  sha384Digest,
  utf8Bytes,
  type ContentDigest,
} from "@permitzip/bim-authorship";
import { isSecretProperty } from "../../packages/bim-agent/src/problems";

export const COMPUTER_USE_TRACE_FORMAT = "mutinybim.computer-use-trace/1" as const;
export const TRACE_JSONL_FILENAME = "trace.jsonl" as const;
export const TRACE_BLOBS_DIRNAME = "blobs" as const;
export const TRACE_TREES_DIRNAME = "trees" as const;
export const TRACE_SCREENSHOTS_DIRNAME = "screenshots" as const;

export const SCREENSHOT_OPT_IN_NOTICE =
  "Screenshots are opt-in per session and are never redacted; only sha384 digests are recorded when screenshotsOptIn is false." as const;

export type TraceErrorCode =
  | "UNREDACTED_FORBIDDEN_FOR_AGENT"
  | "UNREDACTED_REQUIRES_LOCAL_FIXTURE"
  | "TRACE_DIR_IN_REPO"
  | "TRACE_DIR_UNSAFE"
  | "TRACE_DIR_NOT_OWNED"
  | "TRACE_DIR_PERMISSIONS_TOO_BROAD"
  | "INVALID_DIGEST"
  | "BLOB_NOT_FOUND"
  | "BLOB_DIGEST_MISMATCH"
  | "TRACE_NOT_FOUND"
  | "TRACE_DAMAGED"
  | "INVALID_SCREENSHOT_FORMAT";

export class TraceStoreError extends Error {
  readonly code: TraceErrorCode;

  constructor(code: TraceErrorCode, message: string) {
    super(message);
    this.name = "TraceStoreError";
    this.code = code;
  }
}

export type SuppressedReason = "protected_field" | "private_window" | "suppressed";

export interface SuppressedTraceStep {
  readonly step: number;
  readonly channel: "suppressed";
  readonly reason: SuppressedReason;
  readonly timestamp: string;
}

export interface TraceBudget {
  readonly maxTotalBytes: number;
  readonly maxEvents: number;
  readonly maxFiles: number;
  readonly maxLineBytes: number;
}

export const DEFAULT_TRACE_BUDGET: TraceBudget = {
  maxTotalBytes: 32 * 1024 * 1024, // 32 MiB
  maxEvents: 100_000,
  maxFiles: 4_096,
  maxLineBytes: 16 * 1024, // 16 KiB per JSONL line
};

export interface RedactTraceOptions {
  /** Explicitly route this step to the suppressed channel (protected field or private window). */
  readonly suppressed?: { readonly reason: SuppressedReason };
  /**
   * Test-only switch to keep readable text for local fixture runs.
   * Refused unless `caller === "test-fixture"` AND `targetUrl` is an explicit
   * local fixture URL (`127.0.0.1` / `localhost` / `[::1]` with a fixture path).
   * Never allowed when `caller === "agent"`.
   */
  readonly unsafeDisableRedactionForTestFixture?: boolean;
  /** Identifies who requested redaction options. `"agent"` can never disable redaction. */
  readonly caller?: "agent" | "host" | "test-fixture";
  /** Target page URL, verified before honoring `unsafeDisableRedactionForTestFixture`. */
  readonly targetUrl?: string;
}

export interface TraceSessionHeader {
  readonly format: typeof COMPUTER_USE_TRACE_FORMAT;
  readonly type: "session_start";
  readonly sessionId: string;
  readonly startedAt: string;
  readonly redactionEnabled: boolean;
  readonly screenshotsOptIn: boolean;
  readonly imagesRedacted: false;
  readonly screenshotNotice: string;
  readonly budget: TraceBudget;
}

export interface TraceBudgetExceededLine {
  readonly type: "budget_exceeded";
  readonly timestamp: string;
  readonly limit: keyof TraceBudget;
  readonly observed: number;
  readonly cap: number;
  readonly message: string;
}

export interface TraceStepLine {
  readonly type: "step";
  readonly step: number;
  readonly channel?: "event";
  readonly timestamp: string;
  readonly action: string;
  readonly targetRef?: string;
  readonly ref?: string;
  readonly viewId?: string;
  readonly hotkey?: string;
  readonly result?: string;
  readonly refusalCode?: string;
  readonly durationMs?: number;
  readonly beforeDigest?: ContentDigest;
  readonly afterDigest?: ContentDigest;
  readonly beforeTreeDigest?: ContentDigest;
  readonly afterTreeDigest?: ContentDigest;
  readonly beforeScreenshotDigest?: ContentDigest;
  readonly afterScreenshotDigest?: ContentDigest;
  readonly [key: string]: unknown;
}

export type TraceLine =
  | TraceSessionHeader
  | SuppressedTraceStep
  | TraceStepLine
  | TraceBudgetExceededLine;

export interface TraceEnvelope {
  readonly format: typeof COMPUTER_USE_TRACE_FORMAT;
  readonly header: TraceSessionHeader;
  readonly lines: readonly TraceLine[];
  readonly steps: readonly (TraceStepLine | SuppressedTraceStep)[];
  readonly digests: readonly ContentDigest[];
  readonly stopped: boolean;
  readonly budgetExceeded: TraceBudgetExceededLine | null;
  readonly badLines: number;
  readonly tornLastLine: boolean;
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------------------
// Zod schemas (z.looseObject per AGENTS.md so newer writers don't break readers)
// ---------------------------------------------------------------------------

export const sha384DigestSchema: z.ZodType<ContentDigest> = z
  .string()
  .regex(/^sha384:[0-9a-f]{96}$/, "Expected a sha384:<96 lowercase hex> digest") as z.ZodType<ContentDigest>;

export const traceBudgetSchema: z.ZodType<TraceBudget> = z.looseObject({
  maxTotalBytes: z.number().int().positive(),
  maxEvents: z.number().int().positive(),
  maxFiles: z.number().int().positive(),
  maxLineBytes: z.number().int().positive(),
});

export const traceSessionHeaderSchema: z.ZodType<TraceSessionHeader> = z.looseObject({
  format: z.literal(COMPUTER_USE_TRACE_FORMAT),
  type: z.literal("session_start"),
  sessionId: z.string().min(1),
  startedAt: z.string().min(1),
  redactionEnabled: z.boolean(),
  screenshotsOptIn: z.boolean(),
  imagesRedacted: z.literal(false),
  screenshotNotice: z.string().min(1),
  budget: traceBudgetSchema,
});

export const traceSuppressedLineSchema: z.ZodType<SuppressedTraceStep> = z.looseObject({
  step: z.number().int().nonnegative(),
  channel: z.literal("suppressed"),
  reason: z.enum(["protected_field", "private_window", "suppressed"]),
  timestamp: z.string().min(1),
});

export const traceBudgetExceededLineSchema: z.ZodType<TraceBudgetExceededLine> = z.looseObject({
  type: z.literal("budget_exceeded"),
  timestamp: z.string().min(1),
  limit: z.enum(["maxTotalBytes", "maxEvents", "maxFiles", "maxLineBytes"]),
  observed: z.number().nonnegative(),
  cap: z.number().positive(),
  message: z.string().min(1),
});

export const traceStepLineSchema: z.ZodType<TraceStepLine> = z.looseObject({
  type: z.literal("step"),
  step: z.number().int().nonnegative(),
  channel: z.literal("event").optional(),
  timestamp: z.string().min(1),
  action: z.string().min(1),
  targetRef: z.string().optional(),
  ref: z.string().optional(),
  viewId: z.string().optional(),
  hotkey: z.string().optional(),
  result: z.string().optional(),
  refusalCode: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  beforeDigest: sha384DigestSchema.optional(),
  afterDigest: sha384DigestSchema.optional(),
  beforeTreeDigest: sha384DigestSchema.optional(),
  afterTreeDigest: sha384DigestSchema.optional(),
  beforeScreenshotDigest: sha384DigestSchema.optional(),
  afterScreenshotDigest: sha384DigestSchema.optional(),
});

export const traceLineSchema: z.ZodType<TraceLine> = z.union([
  traceSessionHeaderSchema,
  traceSuppressedLineSchema,
  traceBudgetExceededLineSchema,
  traceStepLineSchema,
]);

export const traceEnvelopeSchema: z.ZodType<TraceEnvelope> = z.looseObject({
  format: z.literal(COMPUTER_USE_TRACE_FORMAT),
  header: traceSessionHeaderSchema,
  lines: z.array(traceLineSchema),
  steps: z.array(z.union([traceSuppressedLineSchema, traceStepLineSchema])),
  digests: z.array(sha384DigestSchema),
  stopped: z.boolean(),
  budgetExceeded: traceBudgetExceededLineSchema.nullable(),
  badLines: z.number().int().nonnegative(),
  tornLastLine: z.boolean(),
  warnings: z.array(z.string()),
});

// ---------------------------------------------------------------------------
// Whole-word key classification & redaction
// ---------------------------------------------------------------------------

/** Whole words (after camelCase & separator splitting) whose values are always opaque `<redacted>`. */
const SECRET_KEY_WORDS: ReadonlySet<string> = new Set([
  "password",
  "passwd",
  "passphrase",
  "pwd",
  "token",
  "tokens",
  "cookie",
  "cookies",
  "secret",
  "secrets",
  "credential",
  "credentials",
  "authorization",
  "auth",
  "key",
  "keys",
  "apikey",
  "bearer",
  "jwt",
  "session",
  "ssn",
  "cvv",
  "cvc",
  "pin",
  "pan",
  "otp",
  "totp",
  "mfa",
  "privatekey",
  "signature",
  "card",
  "cardnumber",
  "stack",
]);

/**
 * Whole words whose string values carry typed or screen text.
 * Replaced with `<redacted N chars>` for strings (never the characters) and `<redacted>` for other types.
 */
const TEXT_KEY_WORDS: ReadonlySet<string> = new Set([
  "text",
  "value",
  "values",
  "name",
  "label",
  "title",
  "description",
  "query",
  "typed",
  "input",
  "clipboard",
  "placeholder",
  "innertext",
  "textcontent",
  "screen",
  "content",
  "contents",
  "body",
  "snippet",
  "excerpt",
  "caption",
  "alt",
  "tooltip",
  "heading",
  "raw",
  "html",
  "dom",
  "stdout",
  "stderr",
  "output",
  "prompt",
]);

/** Whole words indicating a URL whose query, fragment, and userinfo must be stripped. */
const URL_KEY_WORDS: ReadonlySet<string> = new Set([
  "url",
  "uri",
  "href",
  "endpoint",
  "redirect",
  "location",
  "referer",
  "referrer",
]);

/** Whole words indicating typed text specifically (always `<redacted N chars>`). */
const TYPED_TEXT_KEY_WORDS: ReadonlySet<string> = new Set([
  "typed",
  "text",
  "input",
  "chars",
  "characters",
]);

/**
 * Split an identifier into lowercase whole words across camelCase, PascalCase,
 * acronyms, digits, and non-alphanumeric separators (`_`, `-`, `.`, `/`, `:`, spaces).
 *
 * Examples:
 * - `apiKey` -> `["api", "key"]`
 * - `api_key` -> `["api", "key"]`
 * - `APIKey` -> `["api", "key"]`
 * - `hotkey` -> `["hotkey"]`
 * - `refusalCode` -> `["refusal", "code"]`
 */
export function splitIdentifierWords(key: string): string[] {
  const withBoundaries = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return withBoundaries
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 0);
}

export type KeyRedactionKind = "none" | "secret" | "text" | "typed_text" | "url";

/** Classify a field key using whole-word matching after camelCase and separator splitting. */
export function classifyKeyRedaction(key: string): KeyRedactionKind {
  const words = splitIdentifierWords(key);
  if (words.length === 0) return "none";
  for (const word of words) {
    if (SECRET_KEY_WORDS.has(word)) return "secret";
  }
  if (isSecretProperty(key)) return "secret";
  for (const word of words) {
    if (URL_KEY_WORDS.has(word)) return "url";
  }
  for (const word of words) {
    if (TYPED_TEXT_KEY_WORDS.has(word)) return "typed_text";
  }
  for (const word of words) {
    if (TEXT_KEY_WORDS.has(word)) return "text";
  }
  return "none";
}

/** Returns true when a key must be redacted (secret or text/typed-text whole-word match). */
export function shouldRedactKey(key: string): boolean {
  const kind = classifyKeyRedaction(key);
  return kind === "secret" || kind === "text" || kind === "typed_text";
}

/** Format typed text as `<redacted N chars>` using its exact character length. */
export function redactTypedText(text: string): string {
  return `<redacted ${text.length} chars>`;
}

/** Strip userinfo, query string, and fragment from a URL, preserving only scheme + host + path. */
export function stripUrlQueryAndFragment(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const hostPart = parsed.host ? `//${parsed.host}` : "";
    const stripped = `${parsed.protocol}${hostPart}${parsed.pathname}`;
    return scrubSecretPatterns(stripped);
  } catch {
    // Fallback for relative or malformed URLs: drop everything from '?' or '#' onward.
    const withoutQueryOrHash = trimmed.split(/[?#]/, 1)[0] ?? "";
    const withoutUserInfo = withoutQueryOrHash.replace(/^([a-z][a-z0-9+.-]{0,31}:\/\/)[^/@\s]+@/i, "$1");
    return scrubSecretPatterns(withoutUserInfo);
  }
}

// ---------------------------------------------------------------------------
// Secondary secret-pattern scrubber (second net on surviving strings)
// ---------------------------------------------------------------------------

const DIGEST_INLINE_RE = /\b(?:sha256:[a-f0-9]{64}|sha384:[a-f0-9]{96}|sha512:[a-f0-9]{128})\b/g;
const EMBEDDED_URL_RE = /\b(?:https?|wss?|ftp):\/\/[^\s"'`<>()[\]]+/gi;
const USER_INFO_RE = /\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@]+@/gi;
const PEM_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const CLOUD_OR_API_KEY_RE =
  /\b(?:(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}|AIza[0-9A-Za-z_-]{20,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}|[spr]k-[-_A-Za-z0-9]{8,}|gh[opsur]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[abprs]-[A-Za-z0-9-]{8,}|AccountKey=[A-Za-z0-9+/=]{16,})\b/g;
const BEARER_HEADER_RE = /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const INLINE_SECRET_ASSIGN_RE =
  /\b((?:(?:x[-_])?api[-_]?key|access[-_]?key|aws[-_]?secret[-_]?access[-_]?key|(?:access[-_]?|refresh[-_]?|id[-_]?)?token|(?:client[-_]?)?secret|password|passwd|authorization)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;()[\]]+)/gi;
// Matches 13-19 digits with optional single spaces or dashes between digit runs.
const CARD_CANDIDATE_RE = /(?<![A-Za-z0-9])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9])/g;
const CARD_FOUR_GROUPS_RE = /^\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}$/;
const CARD_IIN_RE = /^(?:4|5[1-5]|2(?:2[2-9]|[3-6]\d|7[01]|720)|3[47]|6(?:011|5))/;

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function scrubCardNumbers(text: string): string {
  return text.replace(CARD_CANDIDATE_RE, (candidate) => {
    const trimmed = candidate.trim();
    const digits = trimmed.replace(/[ -]/g, "");
    if (digits.length < 13 || digits.length > 19) return candidate;
    if (CARD_FOUR_GROUPS_RE.test(trimmed)) return "[redacted]";
    if (CARD_IIN_RE.test(digits) && passesLuhn(digits)) return "[redacted]";
    return candidate;
  });
}

/**
 * Scrub card numbers, cloud access keys, bearer tokens, JWTs, PEM blocks,
 * common API key prefixes, inline secret assignments, and embedded URL
 * query/fragments from any surviving string.
 * Valid content digests (`sha256:`, `sha384:`, `sha512:`) and ordinary
 * trace identifiers (`viewId`, `refusalCode`, `ref`, URL paths) are preserved.
 */
export function scrubSecretPatterns(text: string): string {
  if (!text) return text;
  if (CONTENT_DIGEST_RE.test(text)) return text;

  const preservedDigests: string[] = [];
  let working = text.replace(DIGEST_INLINE_RE, (digest) => {
    const index = preservedDigests.push(digest) - 1;
    return `__MUTINY_DIGEST_${index}__`;
  });

  // Strip query, fragment, and userinfo from any embedded URLs.
  working = working.replace(EMBEDDED_URL_RE, (rawUrl) => {
    const trailingPunct = /[.,;:!?]+$/.exec(rawUrl)?.[0] ?? "";
    const core = trailingPunct ? rawUrl.slice(0, -trailingPunct.length) : rawUrl;
    try {
      const parsed = new URL(core);
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}${trailingPunct}`;
    } catch {
      const withoutQuery = core.split(/[?#]/, 1)[0] ?? "";
      return `${withoutQuery.replace(USER_INFO_RE, "$1")}${trailingPunct}`;
    }
  });

  working = working
    .replace(USER_INFO_RE, "$1[redacted]@")
    .replace(PEM_KEY_RE, "[redacted]")
    .replace(JWT_RE, "[redacted]")
    .replace(BEARER_HEADER_RE, "[redacted]")
    .replace(CLOUD_OR_API_KEY_RE, "[redacted]")
    .replace(INLINE_SECRET_ASSIGN_RE, (_match, prefix: string, value: string) => {
      const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : "";
      return `${prefix}${quote}[redacted]${quote}`;
    });

  working = scrubCardNumbers(working);

  if (preservedDigests.length > 0) {
    working = working.replace(/__MUTINY_DIGEST_(\d+)__/g, (_match, rawIndex: string) => {
      const idx = Number(rawIndex);
      return preservedDigests[idx] ?? "[redacted]";
    });
  }

  return working;
}

// ---------------------------------------------------------------------------
// Error redaction
// ---------------------------------------------------------------------------

export interface RedactedTraceError {
  readonly type: string;
  readonly code?: string;
  readonly message: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Redact an error value so only error type, code, and our own sanitized message
 * survive — never raw text, stack traces, or DOM snippets from the app or page.
 */
export function redactTraceError(error: unknown): RedactedTraceError {
  if (error instanceof TraceStoreError) {
    return {
      type: error.name,
      code: error.code,
      message: scrubSecretPatterns(error.message),
    };
  }
  if (error instanceof Error) {
    const maybeCode = (error as { code?: unknown }).code;
    const type = scrubSecretPatterns(error.name || "Error");
    const out: { type: string; code?: string; message: string } = {
      type,
      message: "<redacted error message>",
    };
    if (typeof maybeCode === "string" && maybeCode.trim()) {
      out.code = scrubSecretPatterns(maybeCode.trim());
    }
    return out;
  }
  if (isPlainRecord(error)) {
    const rawType = typeof error["type"] === "string" && error["type"].trim()
      ? error["type"].trim()
      : typeof error["name"] === "string" && error["name"].trim()
        ? error["name"].trim()
        : "Error";
    const type = scrubSecretPatterns(rawType);
    const code = typeof error["code"] === "string" && error["code"].trim()
      ? scrubSecretPatterns(error["code"].trim())
      : undefined;

    const source = typeof error["source"] === "string" ? error["source"].toLowerCase() : "";
    const isExternalSource = source === "page" || source === "app" || source === "external" || error["isRaw"] === true;

    let message: string;
    if (typeof error["ownMessage"] === "string" && error["ownMessage"].trim()) {
      message = scrubSecretPatterns(error["ownMessage"].trim());
    } else if (!isExternalSource && typeof error["message"] === "string" && error["message"].trim()) {
      // Preserve our own message while scrubbing any accidental URL query or secret pattern.
      // Never include dropped raw fields like `pageText`, `appText`, `rawMessage`, `stack`, `cause`.
      message = scrubSecretPatterns(error["message"].trim());
    } else {
      message = "<redacted error message>";
    }

    return code ? { type, code, message } : { type, message };
  }
  // Bare string or unknown thrown value cannot be proven to be our own message.
  return { type: "Error", message: "<redacted error message>" };
}

// ---------------------------------------------------------------------------
// Local fixture verification for the test-only unredacted switch
// ---------------------------------------------------------------------------

const LOCAL_FIXTURE_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const FIXTURE_PATH_SEGMENT_RE = /(?:^|\/)[^/]*fixture[^/]*(?:\/|$)/i;

/** Returns true only for an explicit local fixture URL (`127.0.0.1` / `localhost` / `[::1]` with a fixture path). */
export function isLocalFixtureUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (!LOCAL_FIXTURE_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return FIXTURE_PATH_SEGMENT_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

function assertUnredactedAllowed(
  options: RedactTraceOptions | undefined,
  recordUrl: string | undefined,
): boolean {
  if (!options?.unsafeDisableRedactionForTestFixture) return false;
  if (options.caller === "agent" || options.caller !== "test-fixture") {
    throw new TraceStoreError(
      "UNREDACTED_FORBIDDEN_FOR_AGENT",
      "Unredacted traces are forbidden for agents and non-fixture callers; text redaction stays enabled by default.",
    );
  }
  if (!isLocalFixtureUrl(options.targetUrl)) {
    throw new TraceStoreError(
      "UNREDACTED_REQUIRES_LOCAL_FIXTURE",
      "Test-only unredacted mode requires an explicit local fixture URL on 127.0.0.1 or localhost.",
    );
  }
  if (recordUrl !== undefined && !isLocalFixtureUrl(recordUrl)) {
    throw new TraceStoreError(
      "UNREDACTED_REQUIRES_LOCAL_FIXTURE",
      "Refused unredacted trace record because its target URL is not a local fixture page.",
    );
  }
  return true;
}

// ---------------------------------------------------------------------------
// Suppressed channel helper & main `redactTraceRecord`
// ---------------------------------------------------------------------------

/** Build a suppressed trace step containing ONLY step, channel, reason, and timestamp. */
export function buildSuppressedStep(params: {
  readonly step: number;
  readonly reason: SuppressedReason;
  readonly timestamp?: string;
}): SuppressedTraceStep {
  return {
    step: Number.isInteger(params.step) && params.step >= 0 ? params.step : 0,
    channel: "suppressed",
    reason: params.reason,
    timestamp: params.timestamp ?? new Date().toISOString(),
  };
}

function detectSuppressedReason(
  record: Record<string, unknown>,
  options?: RedactTraceOptions,
): SuppressedReason | null {
  if (options?.suppressed) return options.suppressed.reason;
  if (record["protectedField"] === true || record["inProtectedField"] === true) return "protected_field";
  if (record["privateWindow"] === true || record["inPrivateWindow"] === true) return "private_window";
  if (record["channel"] === "suppressed") {
    const rawReason = record["reason"];
    if (rawReason === "protected_field" || rawReason === "private_window" || rawReason === "suppressed") {
      return rawReason;
    }
    return "suppressed";
  }
  return null;
}

const MAX_REDACTION_DEPTH = 12;

function redactValue(
  value: unknown,
  unredactedFixture: boolean,
  depth: number,
): unknown {
  if (depth > MAX_REDACTION_DEPTH) return "<truncated>";
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") {
    return unredactedFixture ? value : scrubSecretPatterns(value);
  }
  if (value instanceof Error) {
    return redactTraceError(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, unredactedFixture, depth + 1));
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, rawVal] of Object.entries(value)) {
      if (rawVal === undefined) continue;
      if (key === "error" || key.toLowerCase().endsWith("error")) {
        const words = splitIdentifierWords(key);
        if (words[words.length - 1] === "error" && !shouldRedactKey(key)) {
          out[key] = redactTraceError(rawVal);
          continue;
        }
      }
      const kind = classifyKeyRedaction(key);
      if (kind === "secret") {
        // Credentials/secrets are ALWAYS redacted, even in local fixture mode.
        out[key] = "<redacted>";
        continue;
      }
      if (kind === "url") {
        if (typeof rawVal === "string") {
          out[key] = unredactedFixture ? rawVal : stripUrlQueryAndFragment(rawVal);
        } else {
          out[key] = "<redacted>";
        }
        continue;
      }
      if (kind === "typed_text" || kind === "text") {
        if (unredactedFixture) {
          out[key] = redactValue(rawVal, true, depth + 1);
        } else if (typeof rawVal === "string") {
          out[key] = redactTypedText(rawVal);
        } else {
          out[key] = "<redacted>";
        }
        continue;
      }
      out[key] = redactValue(rawVal, unredactedFixture, depth + 1);
    }
    return out;
  }
  return "<redacted>";
}

/**
 * Redact a trace record before anything reaches disk.
 *
 * - Steps in a protected field or private window return ONLY
 *   `{ step, channel: "suppressed", reason, timestamp }`.
 * - Typed text & text-named keys are replaced with `<redacted N chars>` (or `<redacted>`).
 * - Secret/credential keys are always replaced with `<redacted>`.
 * - URLs keep scheme, host, and path only (userinfo, query, fragment dropped).
 * - Errors preserve error type/code and our own sanitized message, never raw page/app text.
 * - Surviving strings pass through secondary secret-pattern scrubbing.
 */
export function redactTraceRecord(
  record: Record<string, unknown>,
  options?: RedactTraceOptions,
): Record<string, unknown> {
  const recordUrl = typeof record["url"] === "string" ? record["url"] : undefined;
  const unredactedFixture = assertUnredactedAllowed(options, recordUrl);

  const suppressedReason = detectSuppressedReason(record, options);
  if (suppressedReason !== null) {
    const rawStep = typeof record["step"] === "number" ? record["step"] : 0;
    const rawTimestamp = typeof record["timestamp"] === "string" && record["timestamp"].trim()
      ? record["timestamp"].trim()
      : new Date().toISOString();
    return { ...buildSuppressedStep({ step: rawStep, reason: suppressedReason, timestamp: rawTimestamp }) };
  }

  return redactValue(record, unredactedFixture, 0) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Private trace folder checks (ownership, 0o700 permissions, outside repo tree)
// ---------------------------------------------------------------------------

export interface PrivateDirOptions {
  /** Override repository root for containment checks (defaults to this repository's root). */
  readonly repoRoot?: string;
}

const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

function isPathInside(candidate: string, parent: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function deepestExistingAncestor(targetPath: string): string {
  let current = path.resolve(targetPath);
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function resolveWithExistingAncestor(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const existing = deepestExistingAncestor(abs);
  const suffix = path.relative(existing, abs);
  const realExisting = existsSync(existing) ? realpathSync(existing) : existing;
  return suffix ? path.join(realExisting, suffix) : realExisting;
}

function hasGitMarkerAncestor(resolvedPath: string): boolean {
  let current = resolvedPath;
  while (true) {
    if (existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function assertOutsideRepoTree(traceDir: string, options?: PrivateDirOptions): void {
  const resolvedTarget = resolveWithExistingAncestor(traceDir);
  const repoRoot = options?.repoRoot ? resolveWithExistingAncestor(options.repoRoot) : resolveWithExistingAncestor(DEFAULT_REPO_ROOT);

  if (isPathInside(resolvedTarget, repoRoot)) {
    throw new TraceStoreError(
      "TRACE_DIR_IN_REPO",
      "Refused trace folder inside the repository source tree; traces must be written to a private folder outside the repo.",
    );
  }
  if (hasGitMarkerAncestor(resolvedTarget)) {
    throw new TraceStoreError(
      "TRACE_DIR_IN_REPO",
      "Refused trace folder inside a Git repository source tree; traces must be written to a private folder outside any repo.",
    );
  }
}

function checkExistingDirPrivacy(traceDir: string): void {
  const stat = lstatSync(traceDir);
  if (stat.isSymbolicLink()) {
    throw new TraceStoreError(
      "TRACE_DIR_UNSAFE",
      "Refused symbolic link as trace folder; the trace folder must be a real private directory.",
    );
  }
  if (!stat.isDirectory()) {
    throw new TraceStoreError(
      "TRACE_DIR_UNSAFE",
      "Refused trace path because it exists and is not a directory.",
    );
  }
  if (process.platform !== "win32") {
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
      throw new TraceStoreError(
        "TRACE_DIR_NOT_OWNED",
        `Refused trace folder owned by uid ${stat.uid}; trace folders must be owned by the current user (${process.getuid()}).`,
      );
    }
    const mode = stat.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new TraceStoreError(
        "TRACE_DIR_PERMISSIONS_TOO_BROAD",
        `Refused trace folder with permissions 0${mode.toString(8).padStart(3, "0")}; trace folders must be readable and writable only by the owner (0700).`,
      );
    }
    if ((mode & 0o700) !== 0o700) {
      throw new TraceStoreError(
        "TRACE_DIR_PERMISSIONS_TOO_BROAD",
        `Refused trace folder with owner permissions 0${mode.toString(8).padStart(3, "0")}; owner must have read, write, and execute permissions (0700).`,
      );
    }
  }
}

/**
 * Verify an existing trace folder is outside the repo tree and private to the current user,
 * or create a new trace folder with `0o700` permissions. Refuses unsafe existing folders
 * BEFORE creating or writing anything.
 */
export function ensurePrivateTraceDir(traceDir: string, options?: PrivateDirOptions): string {
  const absDir = path.resolve(traceDir);
  assertOutsideRepoTree(absDir, options);

  if (existsSync(absDir)) {
    checkExistingDirPrivacy(absDir);
    return absDir;
  }

  mkdirSync(absDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(absDir, 0o700);
  }
  checkExistingDirPrivacy(absDir);
  return absDir;
}

/** Validate an already-existing trace folder without creating it. */
export function assertPrivateTraceDir(traceDir: string, options?: PrivateDirOptions): string {
  const absDir = path.resolve(traceDir);
  assertOutsideRepoTree(absDir, options);
  if (!existsSync(absDir)) {
    throw new TraceStoreError("TRACE_DIR_UNSAFE", "Trace folder does not exist.");
  }
  checkExistingDirPrivacy(absDir);
  return absDir;
}

// ---------------------------------------------------------------------------
// Content-addressed SHA-384 blob helpers
// ---------------------------------------------------------------------------

export type ScreenshotFormat = "png" | "webp" | "jpg" | "jpeg";
const ALLOWED_SCREENSHOT_FORMATS: ReadonlySet<string> = new Set(["png", "webp", "jpg", "jpeg"]);

function parseSha384Hex(digest: string): string {
  const parsed = parseContentDigest(digest);
  if (!parsed || parsed.alg !== "sha384") {
    throw new TraceStoreError(
      "INVALID_DIGEST",
      `Refused invalid blob digest "${digest}"; expected a sha384:<96 lowercase hex> digest.`,
    );
  }
  return parsed.hex;
}

function writeFileAtomicallyPrivate(filePath: string, bytes: Uint8Array): void {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  try {
    writeFileSync(tempPath, bytes, { mode: 0o600 });
    if (process.platform !== "win32") {
      chmodSync(tempPath, 0o600);
    }
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {
      // Ignore cleanup failure for temp file.
    }
    throw error;
  }
}

function ensurePrivateSubdir(dirPath: string): void {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      chmodSync(dirPath, 0o700);
    }
  } else {
    checkExistingDirPrivacy(dirPath);
  }
}

function treeBlobPath(traceDir: string, digest: ContentDigest): string {
  const hex = parseSha384Hex(digest);
  return path.join(traceDir, TRACE_BLOBS_DIRNAME, TRACE_TREES_DIRNAME, `${hex}.json`);
}

function screenshotBlobPath(traceDir: string, digest: ContentDigest, format: ScreenshotFormat = "png"): string {
  if (!ALLOWED_SCREENSHOT_FORMATS.has(format)) {
    throw new TraceStoreError("INVALID_SCREENSHOT_FORMAT", `Unsupported screenshot format "${format}".`);
  }
  const hex = parseSha384Hex(digest);
  return path.join(traceDir, TRACE_BLOBS_DIRNAME, TRACE_SCREENSHOTS_DIRNAME, `${hex}.${format}`);
}

/** Serialize an accessibility tree to canonical UTF-8 bytes and compute its SHA-384 digest. */
export function serializeAccessibilityTree(tree: unknown): { readonly bytes: Uint8Array; readonly digest: ContentDigest } {
  const bytes = tree instanceof Uint8Array
    ? tree
    : typeof tree === "string"
      ? utf8Bytes(tree)
      : canonicalBytes(tree);
  return { bytes, digest: sha384Digest(bytes) };
}

/** Read and SHA-384-verify an accessibility tree blob from the trace folder. Refuses tampered bytes. */
export function readTreeBlob(traceDir: string, digest: ContentDigest): { readonly digest: ContentDigest; readonly bytes: Uint8Array; readonly tree: unknown } {
  const filePath = treeBlobPath(traceDir, digest);
  if (!existsSync(filePath)) {
    throw new TraceStoreError("BLOB_NOT_FOUND", `Accessibility tree blob for ${digest} was not found.`);
  }
  const bytes = new Uint8Array(readFileSync(filePath));
  const actual = sha384Digest(bytes);
  if (actual !== digest) {
    throw new TraceStoreError(
      "BLOB_DIGEST_MISMATCH",
      `Refused modified accessibility tree blob: expected ${digest}, but disk bytes hash to ${actual}.`,
    );
  }
  const text = new TextDecoder().decode(bytes);
  let tree: unknown;
  try {
    tree = JSON.parse(text);
  } catch {
    throw new TraceStoreError(
      "BLOB_DIGEST_MISMATCH",
      `Accessibility tree blob ${digest} is not valid JSON.`,
    );
  }
  return { digest, bytes, tree };
}

/** Read and SHA-384-verify a screenshot blob from the trace folder. Refuses tampered bytes. */
export function readScreenshotBlob(
  traceDir: string,
  digest: ContentDigest,
  format?: ScreenshotFormat,
): { readonly digest: ContentDigest; readonly bytes: Uint8Array; readonly format: ScreenshotFormat } {
  const formats: readonly ScreenshotFormat[] = format ? [format] : ["png", "webp", "jpg", "jpeg"];
  for (const candidateFormat of formats) {
    const filePath = screenshotBlobPath(traceDir, digest, candidateFormat);
    if (!existsSync(filePath)) continue;
    const bytes = new Uint8Array(readFileSync(filePath));
    const actual = sha384Digest(bytes);
    if (actual !== digest) {
      throw new TraceStoreError(
        "BLOB_DIGEST_MISMATCH",
        `Refused modified screenshot blob: expected ${digest}, but disk bytes hash to ${actual}.`,
      );
    }
    return { digest, bytes, format: candidateFormat };
  }
  throw new TraceStoreError("BLOB_NOT_FOUND", `Screenshot blob for ${digest} was not found.`);
}

// ---------------------------------------------------------------------------
// Trace Session Writer (deduplicated blobs + JSONL + budgets)
// ---------------------------------------------------------------------------

export interface TraceWriterOptions {
  /** Private directory where `trace.jsonl` and `blobs/` will be written. Must be outside the repo tree. */
  readonly traceDir: string;
  /** Unique session identifier. */
  readonly sessionId: string;
  /** Opt-in flag to write screenshot bytes to disk. Defaults to `false` (digests only). */
  readonly screenshotsOptIn?: boolean;
  /** Session budget caps. Defaults to `DEFAULT_TRACE_BUDGET`. */
  readonly budget?: Partial<TraceBudget>;
  /** Override start timestamp (ISO string) for deterministic tests. */
  readonly startedAt?: string;
  /** Optional caller identity & test-only unredacted fixture settings. */
  readonly redaction?: Pick<RedactTraceOptions, "unsafeDisableRedactionForTestFixture" | "caller" | "targetUrl">;
  /** Optional repo root override for containment checks. */
  readonly repoRoot?: string;
}

export interface RecordStepInput {
  readonly step: number;
  readonly action: string;
  readonly timestamp?: string;
  readonly targetRef?: string;
  readonly ref?: string;
  readonly viewId?: string;
  readonly hotkey?: string;
  readonly result?: string;
  readonly refusalCode?: string;
  readonly durationMs?: number;
  /** Optional accessibility trees; stored once by SHA-384 digest and referenced by digest only in JSONL. */
  readonly beforeTree?: unknown;
  readonly afterTree?: unknown;
  /** Optional screenshot bytes; always digested with SHA-384, written to disk only when `screenshotsOptIn: true`. */
  readonly beforeScreenshot?: Uint8Array;
  readonly afterScreenshot?: Uint8Array;
  readonly screenshotFormat?: ScreenshotFormat;
  /** Extra fields (redacted via `redactTraceRecord` before writing). */
  readonly extra?: Readonly<Record<string, unknown>>;
  /** Mark step as occurring in a protected field or private window (routed to suppressed channel). */
  readonly suppressed?: { readonly reason: SuppressedReason };
  readonly protectedField?: boolean;
  readonly privateWindow?: boolean;
}

export interface RecordStepOutcome {
  readonly recorded: boolean;
  readonly stopped: boolean;
  readonly line?: TraceLine;
  readonly budgetExceeded?: TraceBudgetExceededLine;
  readonly deduplicatedBlobs: number;
  readonly writtenBlobs: number;
}

export interface TraceUsageSnapshot {
  readonly totalBytes: number;
  readonly events: number;
  readonly files: number;
  readonly stopped: boolean;
  readonly budgetExceeded: TraceBudgetExceededLine | null;
}

export class TraceStoreWriter {
  readonly traceDir: string;
  readonly traceFilePath: string;
  readonly header: TraceSessionHeader;
  readonly budget: TraceBudget;
  readonly screenshotsOptIn: boolean;

  private readonly redactionOptions: RedactTraceOptions;
  private readonly knownBlobs = new Set<string>();
  private totalBytes = 0;
  private events = 0;
  private files = 0;
  private stopped = false;
  private budgetExceededLine: TraceBudgetExceededLine | null = null;

  constructor(options: TraceWriterOptions) {
    // Validate unredacted switch BEFORE touching the filesystem!
    const unredactedFixture = assertUnredactedAllowed(options.redaction, options.redaction?.targetUrl);

    this.traceDir = ensurePrivateTraceDir(options.traceDir, { repoRoot: options.repoRoot });
    this.traceFilePath = path.join(this.traceDir, TRACE_JSONL_FILENAME);
    this.screenshotsOptIn = options.screenshotsOptIn === true;
    this.redactionOptions = options.redaction ?? {};
    this.budget = {
      maxTotalBytes: options.budget?.maxTotalBytes ?? DEFAULT_TRACE_BUDGET.maxTotalBytes,
      maxEvents: options.budget?.maxEvents ?? DEFAULT_TRACE_BUDGET.maxEvents,
      maxFiles: options.budget?.maxFiles ?? DEFAULT_TRACE_BUDGET.maxFiles,
      maxLineBytes: options.budget?.maxLineBytes ?? DEFAULT_TRACE_BUDGET.maxLineBytes,
    };

    const parsedBudget = traceBudgetSchema.parse(this.budget);
    this.header = {
      format: COMPUTER_USE_TRACE_FORMAT,
      type: "session_start",
      sessionId: options.sessionId,
      startedAt: options.startedAt ?? new Date().toISOString(),
      redactionEnabled: !unredactedFixture,
      screenshotsOptIn: this.screenshotsOptIn,
      imagesRedacted: false,
      screenshotNotice: SCREENSHOT_OPT_IN_NOTICE,
      budget: parsedBudget,
    };

    const headerLine = `${JSON.stringify(this.header)}\n`;
    const headerBytes = Buffer.byteLength(headerLine, "utf8");
    writeFileSync(this.traceFilePath, headerLine, { mode: 0o600 });
    if (process.platform !== "win32") {
      chmodSync(this.traceFilePath, 0o600);
    }
    this.files = 1; // trace.jsonl
    this.totalBytes = headerBytes;
  }

  usage(): TraceUsageSnapshot {
    return {
      totalBytes: this.totalBytes,
      events: this.events,
      files: this.files,
      stopped: this.stopped,
      budgetExceeded: this.budgetExceededLine,
    };
  }

  private appendJsonLine(value: unknown): number {
    const serialized = `${JSON.stringify(value)}\n`;
    const bytes = Buffer.byteLength(serialized, "utf8");
    const fd = openSync(this.traceFilePath, "a", 0o600);
    try {
      writeSync(fd, serialized, null, "utf8");
    } finally {
      closeSync(fd);
    }
    return bytes;
  }

  private stopForBudget(
    limit: keyof TraceBudget,
    observed: number,
    cap: number,
    timestamp: string,
  ): RecordStepOutcome {
    if (!this.stopped) {
      this.stopped = true;
      const marker: TraceBudgetExceededLine = {
        type: "budget_exceeded",
        timestamp,
        limit,
        observed,
        cap,
        message: `Stopped trace recording: ${limit} (${observed}) exceeded cap (${cap}).`,
      };
      this.budgetExceededLine = marker;
      this.totalBytes += this.appendJsonLine(marker);
    }
    return {
      recorded: false,
      stopped: true,
      budgetExceeded: this.budgetExceededLine ?? undefined,
      deduplicatedBlobs: 0,
      writtenBlobs: 0,
    };
  }

  /**
   * Record one step into `trace.jsonl`, storing any unique accessibility trees
   * (and opt-in screenshots) once by `sha384` digest.
   */
  recordStep(input: RecordStepInput): RecordStepOutcome {
    if (this.stopped) {
      return {
        recorded: false,
        stopped: true,
        budgetExceeded: this.budgetExceededLine ?? undefined,
        deduplicatedBlobs: 0,
        writtenBlobs: 0,
      };
    }

    const timestamp = input.timestamp ?? new Date().toISOString();

    // Check event budget first.
    if (this.events + 1 > this.budget.maxEvents) {
      return this.stopForBudget("maxEvents", this.events + 1, this.budget.maxEvents, timestamp);
    }

    // Suppressed channel: record ONLY { step, channel: "suppressed", reason, timestamp } and store NO blobs!
    const extraSuppressedReason = input.extra ? detectSuppressedReason({ ...input.extra }) : null;
    const isSuppressed =
      input.suppressed !== undefined ||
      input.protectedField === true ||
      input.privateWindow === true ||
      extraSuppressedReason !== null;

    if (isSuppressed) {
      const suppressedReason: SuppressedReason =
        input.suppressed?.reason ??
        (input.protectedField ? "protected_field" : input.privateWindow ? "private_window" : extraSuppressedReason ?? "suppressed");
      const suppressedRecord = redactTraceRecord(
        { step: input.step, timestamp },
        { ...this.redactionOptions, suppressed: { reason: suppressedReason } },
      ) as unknown as SuppressedTraceStep;

      const lineBytes = Buffer.byteLength(`${JSON.stringify(suppressedRecord)}\n`, "utf8");
      if (lineBytes > this.budget.maxLineBytes) {
        return this.stopForBudget("maxLineBytes", lineBytes, this.budget.maxLineBytes, timestamp);
      }
      if (this.totalBytes + lineBytes > this.budget.maxTotalBytes) {
        return this.stopForBudget("maxTotalBytes", this.totalBytes + lineBytes, this.budget.maxTotalBytes, timestamp);
      }

      this.totalBytes += this.appendJsonLine(suppressedRecord);
      this.events += 1;
      return {
        recorded: true,
        stopped: false,
        line: suppressedRecord,
        deduplicatedBlobs: 0,
        writtenBlobs: 0,
      };
    }

    // Prepare blobs before committing anything so budget checks are atomic per step.
    interface PendingBlob {
      readonly kind: "tree" | "screenshot";
      readonly digest: ContentDigest;
      readonly filePath: string;
      readonly bytes: Uint8Array;
    }

    const pendingWrites: PendingBlob[] = [];
    const seenInThisStep = new Set<string>();
    let deduplicatedBlobs = 0;

    const queueBlob = (kind: "tree" | "screenshot", digest: ContentDigest, filePath: string, bytes: Uint8Array): void => {
      const blobKey = `${kind}:${digest}`;
      if (this.knownBlobs.has(blobKey) || seenInThisStep.has(blobKey)) {
        deduplicatedBlobs += 1;
        return;
      }
      if (existsSync(filePath)) {
        // Verify existing file matches its digest before deduplicating.
        const existingBytes = new Uint8Array(readFileSync(filePath));
        const actual = sha384Digest(existingBytes);
        if (actual !== digest) {
          throw new TraceStoreError(
            "BLOB_DIGEST_MISMATCH",
            `Refused existing ${kind} blob with mismatched digest: expected ${digest}, found ${actual}.`,
          );
        }
        this.knownBlobs.add(blobKey);
        deduplicatedBlobs += 1;
        return;
      }
      seenInThisStep.add(blobKey);
      pendingWrites.push({ kind, digest, filePath, bytes });
    };

    let beforeTreeDigest: ContentDigest | undefined;
    let afterTreeDigest: ContentDigest | undefined;
    let beforeScreenshotDigest: ContentDigest | undefined;
    let afterScreenshotDigest: ContentDigest | undefined;

    if (input.beforeTree !== undefined) {
      const { bytes, digest } = serializeAccessibilityTree(input.beforeTree);
      beforeTreeDigest = digest;
      queueBlob("tree", digest, treeBlobPath(this.traceDir, digest), bytes);
    }
    if (input.afterTree !== undefined) {
      const { bytes, digest } = serializeAccessibilityTree(input.afterTree);
      afterTreeDigest = digest;
      queueBlob("tree", digest, treeBlobPath(this.traceDir, digest), bytes);
    }

    const screenshotFormat = input.screenshotFormat ?? "png";
    if (input.beforeScreenshot !== undefined) {
      const digest = sha384Digest(input.beforeScreenshot);
      beforeScreenshotDigest = digest;
      if (this.screenshotsOptIn) {
        queueBlob("screenshot", digest, screenshotBlobPath(this.traceDir, digest, screenshotFormat), input.beforeScreenshot);
      }
    }
    if (input.afterScreenshot !== undefined) {
      const digest = sha384Digest(input.afterScreenshot);
      afterScreenshotDigest = digest;
      if (this.screenshotsOptIn) {
        queueBlob("screenshot", digest, screenshotBlobPath(this.traceDir, digest, screenshotFormat), input.afterScreenshot);
      }
    }

    // Build step record and pass EVERY field through redactTraceRecord before disk.
    const rawStep: Record<string, unknown> = {
      ...(input.extra ?? {}),
      type: "step",
      step: input.step,
      channel: "event",
      timestamp,
      action: input.action,
      ...(input.targetRef !== undefined ? { targetRef: input.targetRef } : {}),
      ...(input.ref !== undefined ? { ref: input.ref } : {}),
      ...(input.viewId !== undefined ? { viewId: input.viewId } : {}),
      ...(input.hotkey !== undefined ? { hotkey: input.hotkey } : {}),
      ...(input.result !== undefined ? { result: input.result } : {}),
      ...(input.refusalCode !== undefined ? { refusalCode: input.refusalCode } : {}),
      ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
      ...(beforeTreeDigest !== undefined ? { beforeTreeDigest } : {}),
      ...(afterTreeDigest !== undefined ? { afterTreeDigest } : {}),
      ...(beforeScreenshotDigest !== undefined ? { beforeScreenshotDigest } : {}),
      ...(afterScreenshotDigest !== undefined ? { afterScreenshotDigest } : {}),
    };

    const redactedStep = redactTraceRecord(rawStep, this.redactionOptions) as TraceStepLine;
    const serializedLine = `${JSON.stringify(redactedStep)}\n`;
    const lineBytes = Buffer.byteLength(serializedLine, "utf8");

    if (lineBytes > this.budget.maxLineBytes) {
      return this.stopForBudget("maxLineBytes", lineBytes, this.budget.maxLineBytes, timestamp);
    }

    const pendingFileCount = pendingWrites.length;
    if (this.files + pendingFileCount > this.budget.maxFiles) {
      return this.stopForBudget("maxFiles", this.files + pendingFileCount, this.budget.maxFiles, timestamp);
    }

    let pendingBlobBytes = 0;
    for (const blob of pendingWrites) pendingBlobBytes += blob.bytes.byteLength;
    if (this.totalBytes + lineBytes + pendingBlobBytes > this.budget.maxTotalBytes) {
      return this.stopForBudget(
        "maxTotalBytes",
        this.totalBytes + lineBytes + pendingBlobBytes,
        this.budget.maxTotalBytes,
        timestamp,
      );
    }

    // Commit pending blobs first, then append JSONL line.
    if (pendingWrites.length > 0) {
      ensurePrivateSubdir(path.join(this.traceDir, TRACE_BLOBS_DIRNAME));
      for (const blob of pendingWrites) {
        const subDir = path.join(
          this.traceDir,
          TRACE_BLOBS_DIRNAME,
          blob.kind === "tree" ? TRACE_TREES_DIRNAME : TRACE_SCREENSHOTS_DIRNAME,
        );
        ensurePrivateSubdir(subDir);
        writeFileAtomicallyPrivate(blob.filePath, blob.bytes);
        this.knownBlobs.add(`${blob.kind}:${blob.digest}`);
        this.files += 1;
        this.totalBytes += blob.bytes.byteLength;
      }
    }

    this.totalBytes += this.appendJsonLine(redactedStep);
    this.events += 1;

    return {
      recorded: true,
      stopped: false,
      line: redactedStep,
      deduplicatedBlobs,
      writtenBlobs: pendingWrites.length,
    };
  }
}

export function createTraceStoreWriter(options: TraceWriterOptions): TraceStoreWriter {
  return new TraceStoreWriter(options);
}

// ---------------------------------------------------------------------------
// Trace Session Reader (Zod validation, torn-last-line recovery, digest checks)
// ---------------------------------------------------------------------------

export interface ReadTraceOptions {
  /** When true, verify the SHA-384 digest of every stored blob referenced by the trace. Defaults to `true`. */
  readonly verifyBlobs?: boolean;
}

function collectDigestsFromStep(step: TraceStepLine, target: Set<ContentDigest>): void {
  const fields = [
    step.beforeDigest,
    step.afterDigest,
    step.beforeTreeDigest,
    step.afterTreeDigest,
    step.beforeScreenshotDigest,
    step.afterScreenshotDigest,
  ];
  for (const digest of fields) {
    if (digest) target.add(digest);
  }
}

/**
 * Read and validate a trace session from `traceDir/trace.jsonl`.
 *
 * - Validates every line with the `z.looseObject` trace line schema.
 * - Skips a torn/incomplete last JSONL line cleanly, setting `tornLastLine: true`
 *   and incrementing `badLines`, while preserving every valid prior line.
 * - Never replaces a damaged trace with an empty trace: if no valid header is
 *   found, throws `TraceStoreError("TRACE_DAMAGED", ...)`.
 * - Verifies SHA-384 digests of stored blobs on read by default (`verifyBlobs: true`).
 */
export function readTraceSession(traceDir: string, options?: ReadTraceOptions): TraceEnvelope {
  const absDir = path.resolve(traceDir);
  const traceFilePath = path.join(absDir, TRACE_JSONL_FILENAME);
  if (!existsSync(traceFilePath)) {
    throw new TraceStoreError("TRACE_NOT_FOUND", `Trace file not found at ${TRACE_JSONL_FILENAME}.`);
  }

  const rawText = readFileSync(traceFilePath, "utf8");
  const rawLines = rawText.split(/\r?\n/);
  // Drop a single trailing empty element produced by a normal terminating newline.
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  if (rawLines.length === 0) {
    throw new TraceStoreError(
      "TRACE_DAMAGED",
      "Trace file is empty and has no valid session header; refusing to treat a damaged trace as empty.",
    );
  }

  let header: TraceSessionHeader | null = null;
  const lines: TraceLine[] = [];
  const steps: (TraceStepLine | SuppressedTraceStep)[] = [];
  const treeDigests = new Set<ContentDigest>();
  const screenshotDigests = new Set<ContentDigest>();
  const allDigests = new Set<ContentDigest>();
  let budgetExceeded: TraceBudgetExceededLine | null = null;
  let badLines = 0;
  let tornLastLine = false;
  const warnings: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i] ?? "";
    const isLast = i === rawLines.length - 1;
    if (!rawLine.trim()) {
      badLines += 1;
      if (isLast) tornLastLine = true;
      warnings.push(`Line ${i + 1}: blank or incomplete line skipped.`);
      continue;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawLine);
    } catch {
      badLines += 1;
      if (isLast) {
        tornLastLine = true;
        warnings.push(`Line ${i + 1}: torn last JSONL line skipped cleanly.`);
      } else {
        warnings.push(`Line ${i + 1}: malformed JSON line skipped.`);
      }
      continue;
    }

    const validated = traceLineSchema.safeParse(parsedJson);
    if (!validated.success) {
      badLines += 1;
      if (isLast) {
        tornLastLine = true;
        warnings.push(`Line ${i + 1}: incomplete or invalid final trace line skipped cleanly.`);
      } else {
        warnings.push(`Line ${i + 1}: trace line failed schema validation and was skipped.`);
      }
      continue;
    }

    const line = validated.data;
    lines.push(line);

    if ("type" in line && line.type === "session_start") {
      header ??= line;
    } else if ("type" in line && line.type === "budget_exceeded") {
      budgetExceeded = line;
    } else if (line.channel === "suppressed") {
      steps.push(line);
    } else {
      steps.push(line);
      collectDigestsFromStep(line, allDigests);
      if (line.beforeTreeDigest) treeDigests.add(line.beforeTreeDigest);
      if (line.afterTreeDigest) treeDigests.add(line.afterTreeDigest);
      if (line.beforeScreenshotDigest) screenshotDigests.add(line.beforeScreenshotDigest);
      if (line.afterScreenshotDigest) screenshotDigests.add(line.afterScreenshotDigest);
    }
  }

  if (!header) {
    throw new TraceStoreError(
      "TRACE_DAMAGED",
      `Trace file has no valid session_start header (${badLines} bad line${badLines === 1 ? "" : "s"}); refusing to replace a damaged trace with an empty one.`,
    );
  }

  const verifyBlobs = options?.verifyBlobs ?? true;
  if (verifyBlobs) {
    for (const digest of treeDigests) {
      readTreeBlob(absDir, digest);
    }
    if (header.screenshotsOptIn) {
      for (const digest of screenshotDigests) {
        readScreenshotBlob(absDir, digest);
      }
    }
  }

  const envelope: TraceEnvelope = {
    format: COMPUTER_USE_TRACE_FORMAT,
    header,
    lines,
    steps,
    digests: [...allDigests],
    stopped: budgetExceeded !== null,
    budgetExceeded,
    badLines,
    tornLastLine,
    warnings,
  };

  return traceEnvelopeSchema.parse(envelope);
}
