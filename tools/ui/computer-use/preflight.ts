// SPDX-License-Identifier: Apache-2.0
//
// Read-only computer-use preflight (#3521):
// Reports once, before a run starts, why screen work can or cannot run on this
// machine. Designed to move into `packages/bim-computer-use` when that package
// lands, reusing existing computer-use primitives in `tools/ui/`.
//
// Core invariants:
// - Versioned report (`schemaVersion: 1`) validated with Zod `z.looseObject`.
//   Readers accept unknown `checks[].name` values so new checks are never breaking.
// - Rollup rules:
//   * Any `"core"` check with `status === "fail"` -> overall `"failed"`, all modes `false`.
//   * Zero failed `"core"` checks + any `"mode"` check with `status === "fail"` ->
//     overall `"degraded"`, only the affected mode(s) `false`, unaffected modes stay `true`.
//   * Zero failed checks -> overall `"ok"`.
// - Outside data (browser version output, loopback probe, OS session/elevation/
//   accessibility/apps answers, model endpoint metadata, policy manifest) is
//   validated once at the boundary with Zod schemas.
// - Strictly read-only: touches zero BIM models, grants zero permissions,
//   bypasses zero approvals.
// - Privacy & safety: report never contains screen content, secrets/API keys,
//   or host paths outside the temp folder.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import {
  HARDENED_CHROMIUM_ARGS,
  isStrictLoopbackHost,
  parseStrictNavigationUrl,
  sanitizeUrlForTrace,
} from "../browser-driver-guard";
import { policyManifestSchema, type PolicyManifest } from "../policy-replay";
import {
  Sha384DigestSchema,
  computePolicyManifestDigest,
  type Sha384Digest,
} from "../screen-consent-grant";
import { redactScreenText } from "../secret-redaction";
import {
  TraceStoreError,
  assertPrivateTraceDir,
  ensurePrivateTraceDir,
  scrubSecretPatterns,
  stripUrlQueryAndFragment,
} from "../trace-store";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// 1. Constants & Versioned Report Schema (Forward-Compatible)
// ---------------------------------------------------------------------------

export const PREFLIGHT_SCHEMA_VERSION = 1 as const;

export const PREFLIGHT_STATUSES = ["ok", "degraded", "failed"] as const;
export type PreflightStatus = (typeof PREFLIGHT_STATUSES)[number];

export const PREFLIGHT_MODES = ["interact", "agent", "desktop"] as const;
export type PreflightMode = (typeof PREFLIGHT_MODES)[number];

export const PREFLIGHT_CHECK_TIERS = ["core", "mode"] as const;
export type PreflightCheckTier = (typeof PREFLIGHT_CHECK_TIERS)[number];

export const PREFLIGHT_CHECK_STATUSES = ["pass", "fail", "skip"] as const;
export type PreflightCheckStatus = (typeof PREFLIGHT_CHECK_STATUSES)[number];

export const CORE_CHECK_NAMES = [
  "browser",
  "loopback",
  "trace_folder",
  "policy_manifest",
] as const;

export const MODE_CHECK_NAMES = [
  "interact_target",
  "agent_data_policy",
  "desktop_session",
  "desktop_elevation",
  "desktop_accessibility",
  "desktop_allowed_apps",
] as const;

export interface PreflightCheck {
  readonly name: string;
  readonly tier: PreflightCheckTier;
  readonly mode?: PreflightMode | undefined;
  readonly status: PreflightCheckStatus;
  readonly detail: string;
  readonly hint?: string | undefined;
  readonly [key: string]: unknown;
}

export interface PreflightModes {
  readonly interact: boolean;
  readonly agent: boolean;
  readonly desktop: boolean;
  readonly [key: string]: unknown;
}

export interface PreflightReport {
  readonly schemaVersion: typeof PREFLIGHT_SCHEMA_VERSION;
  readonly status: PreflightStatus;
  readonly modes: PreflightModes;
  readonly policyDigest?: Sha384Digest | undefined;
  readonly checks: readonly PreflightCheck[];
  readonly [key: string]: unknown;
}

export const preflightCheckSchema: z.ZodType<PreflightCheck> = z.looseObject({
  // Deliberately accepts any non-empty string so newer check names never break older readers.
  name: z.string().trim().min(1).max(128),
  tier: z.enum(PREFLIGHT_CHECK_TIERS),
  mode: z.enum(PREFLIGHT_MODES).optional(),
  status: z.enum(PREFLIGHT_CHECK_STATUSES),
  detail: z.string().trim().min(1),
  hint: z.string().trim().min(1).optional(),
});

export const preflightModesSchema: z.ZodType<PreflightModes> = z.looseObject({
  interact: z.boolean(),
  agent: z.boolean(),
  desktop: z.boolean(),
});

const preflightSha384DigestSchema: z.ZodType<Sha384Digest> = Sha384DigestSchema.refine(
  (value): value is Sha384Digest => value.startsWith("sha384:"),
  "Expected a CNSA 2.0 sha384:<96 lowercase hex> digest.",
);

export const preflightReportSchema: z.ZodType<PreflightReport> = z.looseObject({
  schemaVersion: z.literal(PREFLIGHT_SCHEMA_VERSION),
  status: z.enum(PREFLIGHT_STATUSES),
  modes: preflightModesSchema,
  policyDigest: preflightSha384DigestSchema.optional(),
  checks: z.array(preflightCheckSchema),
});

export type ParsePreflightReportResult =
  | { readonly ok: true; readonly report: PreflightReport }
  | { readonly ok: false; readonly message: string; readonly issues: readonly string[] };

function formatZodError(error: z.ZodError): readonly string[] {
  return error.issues.map((issue) => {
    const loc = issue.path.length > 0 ? issue.path.join(".") : "<root>";
    return `${loc}: ${issue.message}`;
  });
}

/**
 * Non-throwing forward-compatible reader for serialized or object preflight reports.
 * Accepts unknown `checks[].name` values and unknown extra keys (`z.looseObject`).
 */
export function safeParsePreflightReport(input: unknown): ParsePreflightReportResult {
  let candidate: unknown = input;
  if (typeof input === "string") {
    try {
      candidate = JSON.parse(input) as unknown;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { ok: false, message: `Invalid preflight report JSON: ${detail}`, issues: [detail] };
    }
  }
  const parsed = preflightReportSchema.safeParse(candidate);
  if (parsed.success) {
    return { ok: true, report: parsed.data };
  }
  const issues = formatZodError(parsed.error);
  return {
    ok: false,
    message: `Invalid preflight report: ${issues.join("; ")}`,
    issues,
  };
}

/**
 * Forward-compatible reader for a preflight report (object or JSON string).
 * Accepts unknown `checks[].name` values without failing schema validation.
 */
export function parsePreflightReport(input: unknown): PreflightReport {
  const result = safeParsePreflightReport(input);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.report;
}

// ---------------------------------------------------------------------------
// 2. Outside-Data Boundary Schemas (Browser, Loopback, Agent Policy, OS)
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** Validates a browser version string returned by an external browser binary. */
export const browserVersionStringSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((v) => !CONTROL_CHAR_RE.test(v), "Browser version string must not contain control characters.")
  .refine((v) => /\b\d+\.\d+(?:\.\d+){0,3}\b/.test(v), "Browser version string must contain a numeric version.");

/** Validates external browser discovery and headless launch probe output once at the boundary. */
export const browserProbeOutputSchema = z.looseObject({
  found: z.boolean(),
  browserName: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !CONTROL_CHAR_RE.test(v), "Browser name must not contain control characters.")
    .optional(),
  versionString: z.string().trim().max(200).optional(),
  launchedHeadless: z.boolean(),
  freshProfileUsed: z.boolean(),
  closedCleanly: z.boolean(),
  errorReason: z.string().trim().min(1).max(300).optional(),
});

export type BrowserProbeOutput = z.infer<typeof browserProbeOutputSchema>;

/** Validates external loopback socket/HTTP probe output once at the boundary. */
export const loopbackProbeOutputSchema = z.looseObject({
  reachable: z.boolean(),
  address: z.literal("127.0.0.1"),
  port: z.number().int().min(1).max(65535).optional(),
  latencyMs: z.number().finite().nonnegative().optional(),
  errorReason: z.string().trim().min(1).max(300).optional(),
});

export type LoopbackProbeOutput = z.infer<typeof loopbackProbeOutputSchema>;

/** Validates configured agent model endpoint data-policy metadata (never includes secrets). */
export const agentEndpointPolicySchema = z.looseObject({
  provider: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !CONTROL_CHAR_RE.test(v), "Provider name must not contain control characters.")
    .optional(),
  endpointUrl: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine((v) => !CONTROL_CHAR_RE.test(v), "Endpoint URL must not contain control characters.")
    .optional(),
  model: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((v) => !CONTROL_CHAR_RE.test(v), "Model name must not contain control characters.")
    .optional(),
  forbidsTraining: z.boolean(),
  zeroRetention: z.boolean().optional(),
  policyReference: z.string().trim().min(1).max(256).optional(),
});

export type AgentEndpointPolicy = z.infer<typeof agentEndpointPolicySchema>;

export const desktopPlatformSchema = z.enum(["darwin", "win32", "linux"]);
export type DesktopPlatform = z.infer<typeof desktopPlatformSchema>;

export const desktopTargetAppStatusSchema = z.looseObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((v) => !CONTROL_CHAR_RE.test(v), "App name must not contain control characters."),
  installed: z.boolean(),
  elevated: z.boolean().nullable().optional(),
});

export type DesktopTargetAppStatus = z.infer<typeof desktopTargetAppStatusSchema>;

/** Validates outside operating-system answers once at the boundary with Zod. */
export const desktopEnvironmentProbeOutputSchema = z.looseObject({
  platform: desktopPlatformSchema,
  interactiveSession: z.boolean(),
  sessionUnlocked: z.boolean(),
  remoteSession: z.boolean(),
  processElevated: z.boolean(),
  accessibilityAvailable: z.boolean(),
  accessibilityDetail: z.string().trim().min(1).max(300).optional(),
  targetApps: z.array(desktopTargetAppStatusSchema).optional(),
});

export type DesktopEnvironmentProbeOutput = z.infer<typeof desktopEnvironmentProbeOutputSchema>;

export const interactTargetProbeOutputSchema = z.looseObject({
  reachable: z.boolean(),
  statusCode: z.number().int().min(100).max(599).optional(),
  disposableConfirmed: z.boolean().optional(),
  errorReason: z.string().trim().min(1).max(300).optional(),
});

export type InteractTargetProbeOutput = z.infer<typeof interactTargetProbeOutputSchema>;

export const traceFolderProbeOutputSchema = z.looseObject({
  ok: z.boolean(),
  writable: z.boolean(),
  privatePermissions: z.boolean(),
  outsideSourceTree: z.boolean(),
  resolvedInTemp: z.boolean().optional(),
  errorCode: z.string().trim().min(1).max(120).optional(),
  detail: z.string().trim().min(1).max(300).optional(),
});

export type TraceFolderProbeOutput = z.infer<typeof traceFolderProbeOutputSchema>;

// ---------------------------------------------------------------------------
// 3. Privacy & Sanitization Boundary (No Secrets, No Screen Content, No Host Paths)
// ---------------------------------------------------------------------------

function resolveDefaultRepoRoot(): string {
  try {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    return path.resolve(thisDir, "../../..");
  } catch {
    if (typeof __dirname === "string") {
      return path.resolve(__dirname, "../../..");
    }
    return process.cwd();
  }
}

const DEFAULT_REPO_ROOT = resolveDefaultRepoRoot();

export interface PreflightSanitizeOptions {
  readonly allowedTempDir?: string | undefined;
  readonly repoRoot?: string | undefined;
  readonly homeDir?: string | undefined;
}

const DIGEST_TOKEN_RE = /\bsha384:[0-9a-f]{96}\b/g;
const HTTP_URL_RE = /\bhttps?:\/\/[^\s"'`<>()[\]]+/gi;
const WINDOWS_ABS_PATH_RE = /\b[A-Za-z]:\\(?:[^\s"'`<>|;,)\]]+)/g;
const MACOS_APP_BUNDLE_PATH_RE =
  /(?<![A-Za-z0-9:/._-])\/(?:System\/)?Applications\/[^\r\n"'`<>|;,)\]]+?\.app(?:\/[^\r\n"'`<>|;,)\]]*?(?=\s+(?:from|with|at|in|on|for|to|and|or)\b|["'`<>|;,)\]]|$))?/g;
const POSIX_HOST_PATH_RE =
  /(?<![A-Za-z0-9:/._-])\/(?:Users|home|Applications|Library|System|Volumes|etc|opt|usr|srv|mnt|root|private|var|tmp|proc|sys|dev|bin|sbin)(?:\/[^\s"'`<>|;,)\]]*)*/g;

function normalizePathForCompare(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isPathWithinDir(candidate: string, allowedDir: string): boolean {
  const normCandidate = normalizePathForCompare(candidate);
  const normAllowed = normalizePathForCompare(allowedDir);
  if (!normAllowed) return false;
  if (normCandidate === normAllowed) return true;
  return normCandidate.startsWith(`${normAllowed}/`);
}

function buildAllowedTempRoots(allowedTempDir?: string): readonly string[] {
  const rawTemp = allowedTempDir ?? tmpdir();
  const roots = new Set<string>();
  const resolved = path.resolve(rawTemp);
  roots.add(resolved);
  try {
    roots.add(realpathSync(resolved));
  } catch {
    // Temp dir may not exist on disk in synthetic tests.
  }
  return [...roots];
}

function isAllowedTempPath(
  candidatePath: string,
  allowedTempRoots: readonly string[],
  repoRoot: string,
  homeDir: string,
): boolean {
  const normCandidate = normalizePathForCompare(candidatePath);
  if (repoRoot && isPathWithinDir(normCandidate, repoRoot)) return false;
  // Never treat a path inside homeDir as an allowed temp path unless allowedTempRoots
  // itself is explicitly inside homeDir (never true on standard POSIX/macOS tmpdir).
  const inTemp = allowedTempRoots.some((root) => isPathWithinDir(normCandidate, root));
  if (!inTemp) return false;
  if (homeDir && isPathWithinDir(normCandidate, homeDir)) {
    const tempExplicitlyInsideHome = allowedTempRoots.some((root) => isPathWithinDir(root, homeDir));
    if (!tempExplicitlyInsideHome) return false;
  }
  return true;
}

/**
 * Strips secrets, credentials, URL queries/userinfo, control characters, and
 * any host filesystem paths outside the allowed temp folder.
 * Preserves valid `sha384:<hex>` digests and sanitized `http(s)` loopback URLs.
 */
export function sanitizePreflightText(
  rawText: string,
  options: PreflightSanitizeOptions = {},
): string {
  const allowedTempRoots = buildAllowedTempRoots(options.allowedTempDir);
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const homeDir = options.homeDir ?? homedir();

  // 1. Preserve valid sha384 digests across secret/path redaction.
  const preservedDigests: string[] = [];
  let working = rawText.replace(CONTROL_CHAR_RE, " ").replace(DIGEST_TOKEN_RE, (digest) => {
    const idx = preservedDigests.push(digest) - 1;
    return `__PREFLIGHT_DIGEST_${idx}__`;
  });

  // 2. Strip URL userinfo, query, and fragment, then preserve clean URLs so path
  //    redaction does not mangle `/m/showcase-demo` URL paths.
  const preservedUrls: string[] = [];
  working = working.replace(HTTP_URL_RE, (rawUrl) => {
    const trailing = /[.,;:!?]+$/.exec(rawUrl)?.[0] ?? "";
    const core = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    const cleaned = sanitizeUrlForTrace(core);
    const idx = preservedUrls.push(cleaned) - 1;
    return `__PREFLIGHT_URL_${idx}__${trailing}`;
  });

  // 2b. Preserve explicitly allowed temp-folder paths (strictly outside repoRoot & homeDir)
  //     before generic secret/path scrubbing so verified temp trace dirs remain readable.
  const preservedTempPaths: string[] = [];
  const sortedTempRoots = [...allowedTempRoots]
    .filter((root) => root.length > 1 && isAllowedTempPath(root, allowedTempRoots, repoRoot, homeDir))
    .sort((a, b) => b.length - a.length);
  for (const tempRoot of sortedTempRoots) {
    const escapedTemp = tempRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tempPathRe = new RegExp(`${escapedTemp}(?:[\\\\/][^\\s"'\\\`<>|;,\\)\\]]*)?`, "g");
    working = working.replace(tempPathRe, (match) => {
      if (!isAllowedTempPath(match, allowedTempRoots, repoRoot, homeDir)) {
        return "<redacted-path>";
      }
      const trailing = /[.,;:!?]+$/.exec(match)?.[0] ?? "";
      const core = trailing ? match.slice(0, -trailing.length) : match;
      const idx = preservedTempPaths.push(scrubSecretPatterns(core)) - 1;
      return `__PREFLIGHT_TEMP_${idx}__${trailing}`;
    });
  }

  // 2c. Redact macOS .app bundle paths (which often contain spaces like "Google Chrome.app").
  working = working.replace(MACOS_APP_BUNDLE_PATH_RE, "<redacted-path>");

  // 3. Scrub secrets / tokens / credentials / emails / cards via existing primitives.
  working = redactScreenText(scrubSecretPatterns(working));

  // 4. Redact explicit repoRoot and homeDir occurrences if not inside allowedTempRoots.
  const exactBlockedRoots = new Set<string>();
  if (repoRoot) {
    exactBlockedRoots.add(repoRoot);
    try {
      exactBlockedRoots.add(realpathSync(repoRoot));
    } catch {
      // Ignore if repoRoot is synthetic.
    }
  }
  if (homeDir) {
    exactBlockedRoots.add(homeDir);
    try {
      exactBlockedRoots.add(realpathSync(homeDir));
    } catch {
      // Ignore if homeDir is synthetic.
    }
  }
  // Sort longest first so repoRoot inside homeDir is redacted completely.
  const sortedBlocked = [...exactBlockedRoots].filter((p) => p.length > 1).sort((a, b) => b.length - a.length);
  for (const blockedRoot of sortedBlocked) {
    const escaped = blockedRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rootRe = new RegExp(`${escaped}(?:[\\\\/][^\\s"'\\\`<>|;,\\)\\]]*)?`, "g");
    working = working.replace(rootRe, (match) =>
      isAllowedTempPath(match, allowedTempRoots, repoRoot, homeDir) ? match : "<redacted-path>",
    );
  }

  // 5. Redact any remaining Windows or POSIX host paths outside the temp folder.
  working = working.replace(WINDOWS_ABS_PATH_RE, (match) =>
    isAllowedTempPath(match, allowedTempRoots, repoRoot, homeDir) ? match : "<redacted-path>",
  );
  working = working.replace(POSIX_HOST_PATH_RE, (match) =>
    isAllowedTempPath(match, allowedTempRoots, repoRoot, homeDir) ? match : "<redacted-path>",
  );

  // 6. Restore preserved allowed temp paths, sanitized URLs, and sha384 digests.
  if (preservedTempPaths.length > 0) {
    working = working.replace(/__PREFLIGHT_TEMP_(\d+)__/g, (_m, rawIdx: string) => {
      return preservedTempPaths[Number(rawIdx)] ?? "<redacted-path>";
    });
  }
  if (preservedUrls.length > 0) {
    working = working.replace(/__PREFLIGHT_URL_(\d+)__/g, (_m, rawIdx: string) => {
      return preservedUrls[Number(rawIdx)] ?? "<redacted-url>";
    });
  }
  if (preservedDigests.length > 0) {
    working = working.replace(/__PREFLIGHT_DIGEST_(\d+)__/g, (_m, rawIdx: string) => {
      return preservedDigests[Number(rawIdx)] ?? "[redacted]";
    });
  }

  return working.trim();
}

const SECRET_LEAK_RE =
  /\b(?:(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}|AIza[0-9A-Za-z_-]{20,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9_-]{8,}|gh[opsur]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[abprs]-[A-Za-z0-9-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,})\b/i;

const FORBIDDEN_REPORT_KEYS: ReadonlySet<string> = new Set([
  "screenshot",
  "screenshots",
  "screenContent",
  "domSnapshot",
  "axTree",
  "pageHtml",
  "apiKey",
  "api_key",
  "secret",
  "password",
  "token",
  "authorization",
]);

/**
 * Audits a serialized `PreflightReport` for privacy violations:
 * - forbidden screen-content or secret keys
 * - raw API keys / JWTs / bearer tokens / credentials
 * - host filesystem paths outside the allowed temp folder
 */
export function findPreflightReportLeaks(
  report: PreflightReport,
  options: PreflightSanitizeOptions = {},
): readonly string[] {
  const leaks: string[] = [];
  const allowedTempRoots = buildAllowedTempRoots(options.allowedTempDir);
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const homeDir = options.homeDir ?? homedir();

  function walk(value: unknown, currentPath: string): void {
    if (typeof value === "string") {
      if (SECRET_LEAK_RE.test(value)) {
        leaks.push(`${currentPath}: contains secret or credential token pattern`);
      }
      // Strip sanitized http(s) URLs before checking for filesystem paths.
      const withoutUrls = value.replace(HTTP_URL_RE, "");
      if (repoRoot && withoutUrls.includes(repoRoot)) {
        leaks.push(`${currentPath}: leaks repository path outside temp folder`);
      }
      if (homeDir && homeDir.length > 1 && withoutUrls.includes(homeDir)) {
        const tempInHome = allowedTempRoots.some((r) => isPathWithinDir(r, homeDir));
        if (!tempInHome) {
          leaks.push(`${currentPath}: leaks home directory path outside temp folder`);
        }
      }
      for (const match of withoutUrls.matchAll(WINDOWS_ABS_PATH_RE)) {
        const candidate = match[0];
        if (!isAllowedTempPath(candidate, allowedTempRoots, repoRoot, homeDir)) {
          leaks.push(`${currentPath}: leaks Windows host path outside temp folder`);
        }
      }
      for (const match of withoutUrls.matchAll(POSIX_HOST_PATH_RE)) {
        const candidate = match[0];
        if (!isAllowedTempPath(candidate, allowedTempRoots, repoRoot, homeDir)) {
          leaks.push(`${currentPath}: leaks POSIX host path outside temp folder`);
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        walk(value[i], `${currentPath}[${i}]`);
      }
      return;
    }
    if (typeof value === "object" && value !== null) {
      for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_REPORT_KEYS.has(k)) {
          leaks.push(`${currentPath}.${k}: forbidden screen-content or secret key present`);
        }
        walk(v, `${currentPath}.${k}`);
      }
    }
  }

  walk(report, "$");
  return leaks;
}

// ---------------------------------------------------------------------------
// 4. Rollup Rules & Run Gate (`assertPreflightReady`)
// ---------------------------------------------------------------------------

/**
 * Computes the versioned `PreflightReport` from individual check results:
 * - Any `"core"` check with `status === "fail"` => overall `status: "failed"`,
 *   all modes marked `false`.
 * - Zero failed `"core"` checks + >=1 `"mode"` check with `status === "fail"` =>
 *   overall `status: "degraded"`, failing mode(s) `false`, unaffected modes `true`
 *   (unless explicitly skipped with zero passes).
 * - Zero failed checks => overall `status: "ok"`.
 */
export function rollupPreflightChecks(
  checks: readonly PreflightCheck[],
  options: {
    readonly policyDigest?: Sha384Digest | undefined;
    readonly sanitize?: PreflightSanitizeOptions | undefined;
  } = {},
): PreflightReport {
  const sanitizedChecks: PreflightCheck[] = checks.map((check) => {
    const cleanDetail = sanitizePreflightText(check.detail, options.sanitize) || "Check completed.";
    const cleanHint = check.hint !== undefined ? sanitizePreflightText(check.hint, options.sanitize) : undefined;
    return {
      name: check.name,
      tier: check.tier,
      ...(check.mode !== undefined ? { mode: check.mode } : {}),
      status: check.status,
      detail: cleanDetail,
      ...(cleanHint ? { hint: cleanHint } : {}),
    };
  });

  const coreFailed = sanitizedChecks.some((c) => c.tier === "core" && c.status === "fail");
  const modeFailed = sanitizedChecks.some((c) => c.tier === "mode" && c.status === "fail");

  const status: PreflightStatus = coreFailed ? "failed" : modeFailed ? "degraded" : "ok";

  const computeModeAvailability = (mode: PreflightMode): boolean => {
    if (coreFailed) return false;
    const modeChecks = sanitizedChecks.filter((c) => c.tier === "mode" && c.mode === mode);
    if (modeChecks.some((c) => c.status === "fail")) return false;
    if (modeChecks.length > 0 && modeChecks.every((c) => c.status === "skip")) return false;
    return true;
  };

  const modes: PreflightModes = {
    interact: computeModeAvailability("interact"),
    agent: computeModeAvailability("agent"),
    desktop: computeModeAvailability("desktop"),
  };

  return preflightReportSchema.parse({
    schemaVersion: PREFLIGHT_SCHEMA_VERSION,
    status,
    modes,
    ...(options.policyDigest !== undefined ? { policyDigest: options.policyDigest } : {}),
    checks: sanitizedChecks,
  });
}

export class PreflightNotReadyError extends Error {
  readonly report: PreflightReport;
  readonly requestedMode?: PreflightMode | undefined;
  readonly failedChecks: readonly PreflightCheck[];

  constructor(
    message: string,
    report: PreflightReport,
    requestedMode?: PreflightMode,
  ) {
    super(message);
    this.name = "PreflightNotReadyError";
    this.report = report;
    this.requestedMode = requestedMode;
    this.failedChecks = report.checks.filter((c) => c.status === "fail");
  }
}

/**
 * Run gate called once before starting a QC or CI computer-use run.
 * Throws `PreflightNotReadyError` with the single formatted report when a core
 * check fails or when the requested `mode` is unavailable.
 */
export function assertPreflightReady(report: PreflightReport, mode?: PreflightMode): void {
  const validated = parsePreflightReport(report);
  if (validated.status === "failed") {
    throw new PreflightNotReadyError(
      `Computer-use preflight failed; stopping before run start.\n${formatPreflightReport(validated)}`,
      validated,
      mode,
    );
  }
  if (mode !== undefined && validated.modes[mode] !== true) {
    throw new PreflightNotReadyError(
      `Computer-use preflight: mode "${mode}" is unavailable on this machine.\n${formatPreflightReport(validated)}`,
      validated,
      mode,
    );
  }
}

// ---------------------------------------------------------------------------
// 5. Default Read-Only Policy Manifest & Core Checks
// ---------------------------------------------------------------------------

export interface PreflightPolicyManifest extends PolicyManifest {
  readonly requireZeroRetention?: boolean | undefined;
  readonly allowedDesktopApps?: readonly string[] | undefined;
  readonly allowRemoteDesktopSession?: boolean | undefined;
}

/**
 * Built-in read-only local Showcase default policy manifest used when the caller
 * does not pass `--policy <path>`. Validated through `#3520`'s `policyManifestSchema`
 * and hashed with CNSA 2.0 `sha384` via `#3501`'s `computePolicyManifestDigest`.
 */
export const DEFAULT_PREFLIGHT_POLICY_MANIFEST: PreflightPolicyManifest = Object.freeze({
  sessionId: "preflight-default-local-showcase",
  mode: "interact",
  allowedTargets: ["127.0.0.1", "localhost"],
  expiresAtMs: 0,
  idleTimeoutMs: 300_000,
  maxSteps: 100,
  maxActions: 200,
  requireZeroRetention: false,
  allowRemoteDesktopSession: false,
});

export interface PolicyManifestCheckResult {
  readonly check: PreflightCheck;
  readonly manifest?: PreflightPolicyManifest | undefined;
  readonly policyDigest?: Sha384Digest | undefined;
}

export function checkPolicyManifest(options: {
  readonly policyManifest?: unknown;
  readonly policyPath?: string | undefined;
  readonly readFile?: ((filePath: string) => string) | undefined;
  readonly sanitize?: PreflightSanitizeOptions | undefined;
}): PolicyManifestCheckResult {
  let rawCandidate: unknown;
  let sourceLabel = "default policy manifest";

  if (options.policyManifest !== undefined) {
    rawCandidate = options.policyManifest;
    sourceLabel = "provided policy manifest";
  } else if (options.policyPath !== undefined) {
    sourceLabel = "policy manifest file";
    const reader = options.readFile ?? ((p: string) => readFileSync(p, "utf8"));
    let text: string;
    try {
      text = reader(options.policyPath);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      const codeText = typeof code === "string" ? ` (${code})` : "";
      return {
        check: {
          name: "policy_manifest",
          tier: "core",
          status: "fail",
          detail: sanitizePreflightText(
            `Could not read ${sourceLabel}${codeText}.`,
            options.sanitize,
          ),
          hint: "Pass a readable JSON policy manifest with --policy <path>.",
        },
      };
    }
    try {
      rawCandidate = JSON.parse(text) as unknown;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "invalid JSON";
      return {
        check: {
          name: "policy_manifest",
          tier: "core",
          status: "fail",
          detail: sanitizePreflightText(
            `Failed to parse ${sourceLabel} as JSON: ${msg}`,
            options.sanitize,
          ),
          hint: "Fix the JSON syntax in the policy manifest file.",
        },
      };
    }
  } else {
    rawCandidate = DEFAULT_PREFLIGHT_POLICY_MANIFEST;
  }

  const parsed = policyManifestSchema.safeParse(rawCandidate);
  if (!parsed.success) {
    const issues = formatZodError(parsed.error).join("; ");
    return {
      check: {
        name: "policy_manifest",
        tier: "core",
        status: "fail",
        detail: sanitizePreflightText(
          `Policy manifest failed schema validation: ${issues}`,
          options.sanitize,
        ),
        hint: "Ensure the manifest conforms to PolicyManifest (sessionId, mode, allowedTargets, expiresAtMs, idleTimeoutMs, maxSteps, maxActions).",
      },
    };
  }

  const policyDigest = computePolicyManifestDigest(parsed.data);
  const digestCheck = Sha384DigestSchema.safeParse(policyDigest);
  if (!digestCheck.success) {
    return {
      check: {
        name: "policy_manifest",
        tier: "core",
        status: "fail",
        detail: "Computed policy manifest digest did not match sha384:<96 hex>.",
        hint: "Verify CNSA 2.0 sha384 digest generation.",
      },
    };
  }

  const record = parsed.data as PreflightPolicyManifest;
  return {
    manifest: record,
    policyDigest,
    check: {
      name: "policy_manifest",
      tier: "core",
      status: "pass",
      detail: `Loaded ${sourceLabel} (${policyDigest}).`,
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Browser Probe & Core Check
// ---------------------------------------------------------------------------

interface BrowserCandidate {
  readonly name: string;
  readonly path: string;
}

function defaultBrowserCandidates(platform: NodeJS.Platform): readonly BrowserCandidate[] {
  const candidates: BrowserCandidate[] = [];
  const envPath = process.env["MUTINY_BROWSER_PATH"] ?? process.env["CHROME_PATH"];
  if (envPath && envPath.trim().length > 0) {
    candidates.push({ name: "Configured Chromium", path: envPath.trim() });
  }
  if (platform === "darwin") {
    candidates.push(
      { name: "Google Chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { name: "Chromium", path: "/Applications/Chromium.app/Contents/MacOS/Chromium" },
      { name: "Microsoft Edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { name: "Brave Browser", path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" },
    );
  } else if (platform === "win32") {
    candidates.push(
      { name: "Google Chrome", path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" },
      { name: "Google Chrome (x86)", path: "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe" },
      { name: "Microsoft Edge", path: "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" },
      { name: "Microsoft Edge (x86)", path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" },
    );
  } else {
    candidates.push(
      { name: "Google Chrome", path: "/usr/bin/google-chrome" },
      { name: "Google Chrome Stable", path: "/usr/bin/google-chrome-stable" },
      { name: "Chromium", path: "/usr/bin/chromium" },
      { name: "Chromium Browser", path: "/usr/bin/chromium-browser" },
      { name: "Chromium Snap", path: "/snap/bin/chromium" },
    );
  }
  return candidates;
}

/**
 * Default live browser probe: locates a local Chromium binary, reads its
 * `--version`, starts it headless with a fresh private temp profile and
 * hardened flags against `about:blank`, closes it cleanly, and removes the
 * ephemeral profile. Never touches any signed-in profile or BIM model.
 */
export async function probeLocalBrowser(options: {
  readonly executablePath?: string | undefined;
  readonly timeoutMs?: number | undefined;
} = {}): Promise<BrowserProbeOutput> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  let chosen: BrowserCandidate | undefined;

  if (options.executablePath) {
    if (existsSync(options.executablePath)) {
      chosen = { name: "Configured Browser", path: options.executablePath };
    }
  } else {
    for (const candidate of defaultBrowserCandidates(process.platform)) {
      if (existsSync(candidate.path)) {
        chosen = candidate;
        break;
      }
    }
  }

  if (!chosen) {
    return {
      found: false,
      launchedHeadless: false,
      freshProfileUsed: false,
      closedCleanly: false,
      errorReason: "No supported Chromium-family browser binary was found.",
    };
  }

  let versionString = "";
  try {
    const versionRes = await execFileAsync(chosen.path, ["--version"], {
      timeout: Math.min(timeoutMs, 5_000),
      windowsHide: true,
    });
    versionString = `${versionRes.stdout ?? ""}`.trim();
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    return {
      found: true,
      browserName: chosen.name,
      launchedHeadless: false,
      freshProfileUsed: false,
      closedCleanly: false,
      errorReason: `Browser --version failed${typeof code === "string" ? ` (${code})` : ""}.`,
    };
  }

  const profileDir = mkdtempSync(path.join(tmpdir(), "mutiny-preflight-profile-"));
  if (process.platform !== "win32") {
    chmodSync(profileDir, 0o700);
  }

  const launchArgs = [
    "--headless=new",
    `--user-data-dir=${profileDir}`,
    ...HARDENED_CHROMIUM_ARGS.filter((flag) => !flag.startsWith("--remote-debugging-address=")),
    "--dump-dom",
    "about:blank",
  ];

  try {
    await execFileAsync(chosen.path, launchArgs, {
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    return {
      found: true,
      browserName: chosen.name,
      versionString,
      launchedHeadless: true,
      freshProfileUsed: true,
      closedCleanly: true,
    };
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    return {
      found: true,
      browserName: chosen.name,
      versionString,
      launchedHeadless: false,
      freshProfileUsed: true,
      closedCleanly: false,
      errorReason: `Headless browser launch with fresh profile failed${typeof code === "string" ? ` (${code})` : ""}.`,
    };
  } finally {
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of temp profile.
    }
  }
}

export function evaluateBrowserProbe(
  rawProbeOutput: unknown,
  sanitize?: PreflightSanitizeOptions,
): PreflightCheck {
  const parsed = browserProbeOutputSchema.safeParse(rawProbeOutput);
  if (!parsed.success) {
    return {
      name: "browser",
      tier: "core",
      status: "fail",
      detail: sanitizePreflightText(
        `Browser probe returned malformed outside data: ${formatZodError(parsed.error).join("; ")}`,
        sanitize,
      ),
      hint: "Verify the browser binary is healthy and produces a standard version string.",
    };
  }
  const probe = parsed.data;
  if (!probe.found) {
    return {
      name: "browser",
      tier: "core",
      status: "fail",
      detail: sanitizePreflightText(
        probe.errorReason ?? "No headless-capable browser binary was found on this machine.",
        sanitize,
      ),
      hint: "Install Google Chrome or Chromium, or set MUTINY_BROWSER_PATH to a Chromium binary.",
    };
  }

  const versionParsed = browserVersionStringSchema.safeParse(probe.versionString);
  if (!versionParsed.success) {
    return {
      name: "browser",
      tier: "core",
      status: "fail",
      detail: sanitizePreflightText(
        `Browser version output failed schema validation: ${formatZodError(versionParsed.error).join("; ")}`,
        sanitize,
      ),
      hint: "Check that the configured browser executable is not a wrapper script emitting unexpected output.",
    };
  }

  if (!probe.launchedHeadless || !probe.freshProfileUsed || !probe.closedCleanly) {
    const reasons: string[] = [];
    if (!probe.launchedHeadless) reasons.push("headless launch failed");
    if (!probe.freshProfileUsed) reasons.push("fresh empty profile was not used");
    if (!probe.closedCleanly) reasons.push("browser did not close cleanly");
    return {
      name: "browser",
      tier: "core",
      status: "fail",
      detail: sanitizePreflightText(
        `Browser check failed (${reasons.join(", ")})${probe.errorReason ? `: ${probe.errorReason}` : "."}`,
        sanitize,
      ),
      hint: "Check enterprise browser policies, sandbox permissions, and temp directory access.",
    };
  }

  return {
    name: "browser",
    tier: "core",
    status: "pass",
    detail: sanitizePreflightText(
      `Browser ready (${versionParsed.data}); headless launch with fresh empty profile succeeded and closed cleanly.`,
      sanitize,
    ),
  };
}

// ---------------------------------------------------------------------------
// 7. Loopback Probe & Core Check
// ---------------------------------------------------------------------------

/**
 * Default live loopback probe: binds an ephemeral `127.0.0.1` HTTP server,
 * verifies a read-only `GET /healthz` round-trip, and closes immediately.
 */
export async function probeLoopback(timeoutMs = 3_000): Promise<LoopbackProbeOutput> {
  const startedAt = Date.now();
  return new Promise<LoopbackProbeOutput>((resolve) => {
    let settled = false;
    const finish = (result: LoopbackProbeOutput): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const server = http.createServer((req, res) => {
      if (req.url === "/healthz") {
        res.statusCode = 200;
        res.end("ok");
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    const closeAndFinish = (result: LoopbackProbeOutput): void => {
      try {
        server.close(() => finish(result));
      } catch {
        finish(result);
      }
    };

    server.on("error", (err: NodeJS.ErrnoException) => {
      closeAndFinish({
        reachable: false,
        address: "127.0.0.1",
        errorReason: `Loopback bind failed (${err.code ?? "error"}).`,
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        closeAndFinish({
          reachable: false,
          address: "127.0.0.1",
          errorReason: "Loopback server did not report a TCP port.",
        });
        return;
      }
      const req = http.get(
        {
          host: "127.0.0.1",
          port: addr.port,
          path: "/healthz",
          timeout: timeoutMs,
        },
        (res) => {
          res.resume();
          const ok = res.statusCode === 200;
          closeAndFinish({
            reachable: ok,
            address: "127.0.0.1",
            port: addr.port,
            latencyMs: Math.max(0, Date.now() - startedAt),
            ...(ok ? {} : { errorReason: `Unexpected HTTP status ${res.statusCode ?? "unknown"}.` }),
          });
        },
      );
      req.on("timeout", () => {
        req.destroy();
        closeAndFinish({
          reachable: false,
          address: "127.0.0.1",
          port: addr.port,
          errorReason: "Loopback HTTP probe timed out.",
        });
      });
      req.on("error", (err: NodeJS.ErrnoException) => {
        closeAndFinish({
          reachable: false,
          address: "127.0.0.1",
          port: addr.port,
          errorReason: `Loopback HTTP request failed (${err.code ?? "error"}).`,
        });
      });
    });
  });
}

export function evaluateLoopbackProbe(
  rawProbeOutput: unknown,
  sanitize?: PreflightSanitizeOptions,
): PreflightCheck {
  const parsed = loopbackProbeOutputSchema.safeParse(rawProbeOutput);
  if (!parsed.success) {
    return {
      name: "loopback",
      tier: "core",
      status: "fail",
      detail: sanitizePreflightText(
        `Loopback probe returned malformed outside data: ${formatZodError(parsed.error).join("; ")}`,
        sanitize,
      ),
      hint: "Ensure local 127.0.0.1 TCP loopback sockets are enabled.",
    };
  }
  const probe = parsed.data;
  if (!probe.reachable) {
    return {
      name: "loopback",
      tier: "core",
      status: "fail",
      detail: sanitizePreflightText(
        probe.errorReason ?? "127.0.0.1 loopback socket is not reachable.",
        sanitize,
      ),
      hint: "Check local firewall or sandbox policies blocking 127.0.0.1 loopback sockets.",
    };
  }

  const latencyText = probe.latencyMs !== undefined ? ` (${probe.latencyMs} ms)` : "";
  return {
    name: "loopback",
    tier: "core",
    status: "pass",
    detail: `127.0.0.1 loopback HTTP probe succeeded${latencyText}.`,
  };
}

// ---------------------------------------------------------------------------
// 8. Trace Folder Probe & Core Check (Reuses #3503 Private Folder Rules)
// ---------------------------------------------------------------------------

/**
 * Verifies a trace folder is writable, private (`0o700` on POSIX), and strictly
 * outside the repository source tree using `#3503`'s `assertPrivateTraceDir` /
 * `ensurePrivateTraceDir`. Never leaves residual probe files behind.
 */
export function probeLocalTraceFolder(options: {
  readonly traceDir?: string | undefined;
  readonly repoRoot?: string | undefined;
  readonly allowedTempDir?: string | undefined;
} = {}): TraceFolderProbeOutput {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const tempRoot = options.allowedTempDir ?? tmpdir();
  const ephemeral = options.traceDir === undefined;
  const targetDir = options.traceDir ?? path.join(tempRoot, `mutiny-preflight-trace-${randomBytes(6).toString("hex")}`);
  let createdTarget = false;

  try {
    const existedBefore = existsSync(targetDir);
    let verifiedDir: string;
    if (existedBefore) {
      verifiedDir = assertPrivateTraceDir(targetDir, { repoRoot });
    } else {
      verifiedDir = ensurePrivateTraceDir(targetDir, { repoRoot });
      createdTarget = true;
    }

    // Confirm writability with an ephemeral 0o600 probe file, then immediately delete it.
    const probeFile = path.join(verifiedDir, `.preflight-write-probe-${randomBytes(6).toString("hex")}`);
    try {
      writeFileSync(probeFile, "preflight", { mode: 0o600 });
      unlinkSync(probeFile);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      return {
        ok: false,
        writable: false,
        privatePermissions: true,
        outsideSourceTree: true,
        errorCode: typeof code === "string" ? code : "WRITE_FAILED",
        detail: `Trace folder is not writable${typeof code === "string" ? ` (${code})` : ""}.`,
      };
    }

    const resolvedInTemp = isAllowedTempPath(
      verifiedDir,
      buildAllowedTempRoots(tempRoot),
      repoRoot,
      homedir(),
    );

    return {
      ok: true,
      writable: true,
      privatePermissions: true,
      outsideSourceTree: true,
      resolvedInTemp,
      detail: resolvedInTemp
        ? `Temp trace folder is writable, private (0700 on POSIX), and outside the source tree (${ephemeral ? tempRoot : verifiedDir}).`
        : "Trace folder is writable, private (0700 on POSIX), and outside the source tree.",
    };
  } catch (err) {
    if (err instanceof TraceStoreError) {
      const outsideSourceTree = err.code !== "TRACE_DIR_IN_REPO";
      const privatePermissions =
        err.code !== "TRACE_DIR_PERMISSIONS_TOO_BROAD" &&
        err.code !== "TRACE_DIR_NOT_OWNED" &&
        err.code !== "TRACE_DIR_UNSAFE";
      return {
        ok: false,
        writable: false,
        privatePermissions,
        outsideSourceTree,
        errorCode: err.code,
        detail: err.message,
      };
    }
    const code = (err as { code?: unknown } | null)?.code;
    return {
      ok: false,
      writable: false,
      privatePermissions: false,
      outsideSourceTree: false,
      errorCode: typeof code === "string" ? code : "TRACE_DIR_ERROR",
      detail: `Trace folder check failed${typeof code === "string" ? ` (${code})` : ""}.`,
    };
  } finally {
    if (ephemeral && createdTarget) {
      try {
        rmSync(targetDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of ephemeral preflight trace directory.
      }
    }
  }
}

export function evaluateTraceFolderProbe(
  rawProbeOutput: unknown,
  sanitize?: PreflightSanitizeOptions,
): PreflightCheck {
  const parsed = traceFolderProbeOutputSchema.safeParse(rawProbeOutput);
  if (!parsed.success) {
    return {
      name: "trace_folder",
      tier: "core",
      status: "fail",
      detail: sanitizePreflightText(
        `Trace folder probe returned malformed data: ${formatZodError(parsed.error).join("; ")}`,
        sanitize,
      ),
      hint: "Provide a writable private temp folder (0700 on POSIX) strictly outside the source tree.",
    };
  }
  const probe = parsed.data;
  if (!probe.ok || !probe.writable || !probe.privatePermissions || !probe.outsideSourceTree) {
    let hint = "Choose a private temp directory outside the repository with owner-only permissions (chmod 700).";
    if (!probe.outsideSourceTree) {
      hint = "Move --trace-dir to the OS temp folder outside the Git repository tree.";
    } else if (!probe.privatePermissions) {
      hint = "Set owner-only permissions on the trace folder (chmod 700) and avoid symlinks.";
    } else if (!probe.writable) {
      hint = "Ensure the current user has write permission to the temp trace folder.";
    }
    return {
      name: "trace_folder",
      tier: "core",
      status: "fail",
      detail: sanitizePreflightText(
        probe.detail ?? "Temp trace folder failed privacy, containment, or writability checks.",
        sanitize,
      ),
      hint,
    };
  }

  return {
    name: "trace_folder",
    tier: "core",
    status: "pass",
    detail: sanitizePreflightText(
      probe.detail ?? "Temp trace folder is writable, private (0700 on POSIX), and outside the source tree.",
      sanitize,
    ),
  };
}

// ---------------------------------------------------------------------------
// 9. Mode Checks: interact, agent, desktop
// ---------------------------------------------------------------------------

const DISALLOWED_INTERACT_PATH_PATTERNS: readonly RegExp[] = [
  /^\/(?:login|signin|sign-in|logout|auth|oauth|sso|admin|billing|account|settings|users)\b/i,
  /^\/m\/(?:prod|production|live|customer)[-_a-z0-9]*/i,
];

const DISPOSABLE_SHOWCASE_PATH_PATTERNS: readonly RegExp[] = [
  /^\/$/,
  /^\/m\/(?:showcase(?:[-_][a-z0-9-]+)?|demo(?:[-_][a-z0-9-]+)?|blank(?:[-_][a-z0-9-]+)?|fixture(?:[-_][a-z0-9-]+)?|arch-overhaul|electrical-plan|enlarged-plans|mechanical-details)$/i,
  /^\/(?:showcase|fixture|fixtures|demo)(?:\/.*)?$/i,
];

/** Returns true when a pathname represents a disposable Showcase / demo / fixture route. */
export function isDisposableShowcasePath(pathname: string): boolean {
  const normalized = pathname.trim() || "/";
  if (DISALLOWED_INTERACT_PATH_PATTERNS.some((re) => re.test(normalized))) {
    return false;
  }
  return DISPOSABLE_SHOWCASE_PATH_PATTERNS.some((re) => re.test(normalized));
}

/**
 * Optional live read-only HTTP probe for a loopback Showcase URL.
 * Sends a single GET without following redirects to non-loopback origins.
 */
export async function probeLoopbackInteractTarget(
  targetUrl: string,
  timeoutMs = 3_000,
): Promise<InteractTargetProbeOutput> {
  const parsed = parseStrictNavigationUrl(targetUrl);
  if (!parsed.ok || !isStrictLoopbackHost(parsed.host)) {
    return {
      reachable: false,
      disposableConfirmed: false,
      errorReason: "Target URL is not a strict loopback URL.",
    };
  }
  const urlObj = new URL(parsed.href);
  return new Promise<InteractTargetProbeOutput>((resolve) => {
    const req = http.get(
      {
        host: parsed.host === "[::1]" ? "::1" : parsed.host,
        port: parsed.port,
        path: `${urlObj.pathname}${urlObj.search}`,
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        const code = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : "";
        const redirectsToLogin = /\/(?:login|signin|auth|sso)\b/i.test(location);
        if (redirectsToLogin) {
          resolve({
            reachable: false,
            statusCode: code,
            disposableConfirmed: false,
            errorReason: "Target redirected to an authentication endpoint; not a disposable Showcase.",
          });
          return;
        }
        const ok = code >= 200 && code < 400;
        resolve({
          reachable: ok,
          statusCode: code,
          disposableConfirmed: ok && isDisposableShowcasePath(urlObj.pathname),
          ...(ok ? {} : { errorReason: `Showcase target returned HTTP ${code}.` }),
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({
        reachable: false,
        disposableConfirmed: false,
        errorReason: "Timed out connecting to loopback Showcase target.",
      });
    });
    req.on("error", (err: NodeJS.ErrnoException) => {
      resolve({
        reachable: false,
        disposableConfirmed: false,
        errorReason: `Could not reach loopback Showcase target (${err.code ?? "error"}).`,
      });
    });
  });
}

export async function checkInteractTarget(options: {
  readonly targetUrl?: string | undefined;
  readonly requestedMode?: PreflightMode | undefined;
  readonly probeInteractTarget?: ((targetUrl: string) => Promise<unknown> | unknown) | undefined;
  readonly sanitize?: PreflightSanitizeOptions | undefined;
}): Promise<PreflightCheck> {
  if (!options.targetUrl || options.targetUrl.trim().length === 0) {
    if (options.requestedMode === "interact") {
      return {
        name: "interact_target",
        tier: "mode",
        mode: "interact",
        status: "fail",
        detail: "No target URL was provided for interact mode.",
        hint: "Pass --target-url http://127.0.0.1:<port>/m/showcase-demo pointing to a disposable local Showcase.",
      };
    }
    return {
      name: "interact_target",
      tier: "mode",
      mode: "interact",
      status: "skip",
      detail: "No target URL supplied; interact mode stays unavailable until a disposable loopback Showcase URL is provided.",
      hint: "Pass --target-url http://127.0.0.1:<port>/m/showcase-demo to validate interact mode.",
    };
  }

  const parsed = parseStrictNavigationUrl(options.targetUrl.trim());
  if (!parsed.ok) {
    return {
      name: "interact_target",
      tier: "mode",
      mode: "interact",
      status: "fail",
      detail: sanitizePreflightText(
        `Interact target URL rejected (${parsed.reasonCode}): ${parsed.message}`,
        options.sanitize,
      ),
      hint: "Use an http://127.0.0.1:<port>/m/showcase-demo URL without credentials, whitespace, or non-canonical host encodings.",
    };
  }

  if (!isStrictLoopbackHost(parsed.host)) {
    return {
      name: "interact_target",
      tier: "mode",
      mode: "interact",
      status: "fail",
      detail: sanitizePreflightText(
        `Interact target host "${parsed.host}" is not a loopback address; interact mode only targets disposable Showcase on 127.0.0.1 / localhost.`,
        options.sanitize,
      ),
      hint: "Start a local disposable Showcase on 127.0.0.1 and pass its loopback URL via --target-url.",
    };
  }

  const urlObj = new URL(parsed.href);
  if (!isDisposableShowcasePath(urlObj.pathname)) {
    return {
      name: "interact_target",
      tier: "mode",
      mode: "interact",
      status: "fail",
      detail: sanitizePreflightText(
        `Interact target "${parsed.sanitizedUrl}" does not match a disposable Showcase or local fixture path.`,
        options.sanitize,
      ),
      hint: "Target a disposable Showcase route such as http://127.0.0.1:<port>/m/showcase-demo.",
    };
  }

  if (options.probeInteractTarget) {
    const rawProbe = await options.probeInteractTarget(parsed.href);
    const validated = interactTargetProbeOutputSchema.safeParse(rawProbe);
    if (!validated.success) {
      return {
        name: "interact_target",
        tier: "mode",
        mode: "interact",
        status: "fail",
        detail: sanitizePreflightText(
          `Interact target probe returned malformed data: ${formatZodError(validated.error).join("; ")}`,
          options.sanitize,
        ),
        hint: "Verify the local Showcase server is running on the configured loopback port.",
      };
    }
    if (!validated.data.reachable || validated.data.disposableConfirmed === false) {
      return {
        name: "interact_target",
        tier: "mode",
        mode: "interact",
        status: "fail",
        detail: sanitizePreflightText(
          validated.data.errorReason ?? `Disposable Showcase target ${parsed.sanitizedUrl} is not reachable.`,
          options.sanitize,
        ),
        hint: "Start the local Showcase devserver on this loopback port before running interact mode.",
      };
    }
    const statusText = validated.data.statusCode ? ` (HTTP ${validated.data.statusCode})` : "";
    return {
      name: "interact_target",
      tier: "mode",
      mode: "interact",
      status: "pass",
      detail: sanitizePreflightText(
        `Disposable Showcase target verified on loopback: ${parsed.sanitizedUrl}${statusText}.`,
        options.sanitize,
      ),
    };
  }

  return {
    name: "interact_target",
    tier: "mode",
    mode: "interact",
    status: "pass",
    detail: sanitizePreflightText(
      `Disposable Showcase target verified on loopback: ${parsed.sanitizedUrl}.`,
      options.sanitize,
    ),
  };
}

export function checkAgentDataPolicy(options: {
  readonly agentEndpoint?: unknown;
  readonly requireZeroRetention?: boolean | undefined;
  readonly requestedMode?: PreflightMode | undefined;
  readonly sanitize?: PreflightSanitizeOptions | undefined;
}): PreflightCheck {
  if (options.agentEndpoint === undefined) {
    if (options.requestedMode === "agent") {
      return {
        name: "agent_data_policy",
        tier: "mode",
        mode: "agent",
        status: "fail",
        detail: "No agent model endpoint data-policy metadata was provided.",
        hint: "Configure an endpoint declaring forbidsTraining: true (and zeroRetention: true if required by policy).",
      };
    }
    return {
      name: "agent_data_policy",
      tier: "mode",
      mode: "agent",
      status: "skip",
      detail: "No agent model endpoint configured; agent mode stays unavailable until a compliant endpoint is configured.",
      hint: "Supply --agent-endpoint with forbidsTraining: true to enable agent mode.",
    };
  }

  const parsed = agentEndpointPolicySchema.safeParse(options.agentEndpoint);
  if (!parsed.success) {
    return {
      name: "agent_data_policy",
      tier: "mode",
      mode: "agent",
      status: "fail",
      detail: sanitizePreflightText(
        `Agent endpoint data-policy metadata failed schema validation: ${formatZodError(parsed.error).join("; ")}`,
        options.sanitize,
      ),
      hint: "Provide valid JSON metadata with boolean forbidsTraining (and zeroRetention when required).",
    };
  }

  const ep = parsed.data;
  const endpointLabelParts: string[] = [];
  if (ep.provider) endpointLabelParts.push(ep.provider);
  if (ep.model) endpointLabelParts.push(ep.model);
  if (ep.endpointUrl) endpointLabelParts.push(stripUrlQueryAndFragment(ep.endpointUrl));
  const endpointLabel = endpointLabelParts.length > 0 ? endpointLabelParts.join(" / ") : "configured endpoint";

  if (!ep.forbidsTraining) {
    return {
      name: "agent_data_policy",
      tier: "mode",
      mode: "agent",
      status: "fail",
      detail: sanitizePreflightText(
        `Model endpoint (${endpointLabel}) does not declare forbidsTraining: true; screenshots must not be sent to training-enabled endpoints.`,
        options.sanitize,
      ),
      hint: "Switch to a zero-training enterprise endpoint declaring forbidsTraining: true.",
    };
  }

  if (options.requireZeroRetention && ep.zeroRetention !== true) {
    return {
      name: "agent_data_policy",
      tier: "mode",
      mode: "agent",
      status: "fail",
      detail: sanitizePreflightText(
        `Policy requires zeroRetention: true, but model endpoint (${endpointLabel}) does not declare zero data retention.`,
        options.sanitize,
      ),
      hint: "Enable zero data retention on the endpoint or choose a policy-compliant provider.",
    };
  }

  const retentionText = ep.zeroRetention === true ? ", zeroRetention: true" : "";
  return {
    name: "agent_data_policy",
    tier: "mode",
    mode: "agent",
    status: "pass",
    detail: sanitizePreflightText(
      `Model endpoint (${endpointLabel}) satisfies data policy (forbidsTraining: true${retentionText}).`,
      options.sanitize,
    ),
  };
}

// ---------------------------------------------------------------------------
// 10. Desktop OS Probe & Mode Checks (macOS / Windows / Linux)
// ---------------------------------------------------------------------------

function normalizeDesktopPlatform(platform: NodeJS.Platform): DesktopPlatform {
  if (platform === "darwin" || platform === "win32") return platform;
  return "linux";
}

async function resolveLocalAllowedApps(
  allowedApps: readonly string[],
  platform: DesktopPlatform,
): Promise<DesktopTargetAppStatus[]> {
  const results: DesktopTargetAppStatus[] = [];
  for (const rawName of allowedApps) {
    const name = rawName.trim();
    if (!name) continue;
    let installed = false;
    if (platform === "darwin") {
      const appBundle = name.endsWith(".app") ? name : `${name}.app`;
      if (
        existsSync(path.join("/Applications", appBundle)) ||
        existsSync(path.join("/System/Applications", appBundle))
      ) {
        installed = true;
      } else {
        try {
          await execFileAsync("/usr/bin/which", [name], { timeout: 2_000 });
          installed = true;
        } catch {
          installed = false;
        }
      }
    } else if (platform === "linux") {
      try {
        await execFileAsync("/usr/bin/which", [name], { timeout: 2_000 });
        installed = true;
      } catch {
        installed = false;
      }
    } else {
      try {
        await execFileAsync("where.exe", [name], { timeout: 2_000, windowsHide: true });
        installed = true;
      } catch {
        installed = false;
      }
    }
    results.push({
      name,
      installed,
      elevated: false,
    });
  }
  return results;
}

/**
 * Default read-only OS probe for desktop mode.
 * Never grants permissions, never displays OS consent dialogs, never writes files.
 */
export async function probeLocalDesktopEnvironment(options: {
  readonly allowedApps?: readonly string[] | undefined;
} = {}): Promise<DesktopEnvironmentProbeOutput> {
  const platform = normalizeDesktopPlatform(process.platform);
  const env = process.env;

  const remoteSession = Boolean(
    env["SSH_CONNECTION"] ||
      env["SSH_TTY"] ||
      env["SSH_CLIENT"] ||
      (typeof env["SESSIONNAME"] === "string" && /^RDP-/i.test(env["SESSIONNAME"])),
  );

  let processElevated = false;
  if (platform !== "win32") {
    processElevated = typeof process.getuid === "function" && process.getuid() === 0;
  } else {
    try {
      const res = await execFileAsync("whoami.exe", ["/groups"], { timeout: 3_000, windowsHide: true });
      processElevated = /S-1-16-12288|S-1-16-16384/i.test(res.stdout ?? "");
    } catch {
      // Fail closed if elevation cannot be queried on Windows.
      processElevated = true;
    }
  }

  let interactiveSession = false;
  let sessionUnlocked = false;
  let accessibilityAvailable = false;
  let accessibilityDetail: string | undefined;

  if (platform === "darwin") {
    interactiveSession = !remoteSession && Boolean(env["TERM_PROGRAM"] || env["LaunchInstanceID"] || env["XPC_SERVICE_NAME"]);
    // Read-only check via ioreg for screen lock state (never prompts).
    try {
      const ioRes = await execFileAsync("/usr/sbin/ioreg", ["-n", "Root", "-d1"], { timeout: 2_000 });
      const text = ioRes.stdout ?? "";
      if (text.includes('"CGSSessionScreenIsLocked" = Yes')) {
        sessionUnlocked = false;
      } else {
        sessionUnlocked = interactiveSession;
      }
    } catch {
      sessionUnlocked = false;
    }
    // Never trigger a macOS TCC prompt; without an explicit trusted AX check we report unavailable fail-closed.
    accessibilityAvailable = false;
    accessibilityDetail =
      "macOS Accessibility trust is not confirmed in read-only preflight (no TCC prompt is ever triggered).";
  } else if (platform === "linux") {
    interactiveSession = !remoteSession && Boolean(env["DISPLAY"] || env["WAYLAND_DISPLAY"]);
    sessionUnlocked = interactiveSession;
    accessibilityAvailable = Boolean(env["AT_SPI_BUS_ADDRESS"] || env["NO_AT_BRIDGE"] === "0");
    if (!accessibilityAvailable) {
      accessibilityDetail = "AT-SPI accessibility bus is not detected in the current session.";
    }
  } else {
    const sessionName = env["SESSIONNAME"] ?? "";
    interactiveSession = !remoteSession && sessionName.toLowerCase() !== "services" && sessionName.length > 0;
    sessionUnlocked = interactiveSession;
    accessibilityAvailable = interactiveSession && !processElevated;
    if (!accessibilityAvailable) {
      accessibilityDetail = "Windows UI Automation requires a local, non-elevated interactive session.";
    }
  }

  const targetApps =
    options.allowedApps && options.allowedApps.length > 0
      ? await resolveLocalAllowedApps(options.allowedApps, platform)
      : undefined;

  return {
    platform,
    interactiveSession,
    sessionUnlocked,
    remoteSession,
    processElevated,
    accessibilityAvailable,
    ...(accessibilityDetail ? { accessibilityDetail } : {}),
    ...(targetApps !== undefined ? { targetApps } : {}),
  };
}

export function evaluateDesktopEnvironmentChecks(options: {
  readonly rawProbeOutput: unknown;
  readonly allowedApps?: readonly string[] | undefined;
  readonly allowRemoteSession?: boolean | undefined;
  readonly requestedMode?: PreflightMode | undefined;
  readonly sanitize?: PreflightSanitizeOptions | undefined;
}): readonly PreflightCheck[] {
  const parsed = desktopEnvironmentProbeOutputSchema.safeParse(options.rawProbeOutput);
  if (!parsed.success) {
    const detail = sanitizePreflightText(
      `Operating system probe returned malformed outside data: ${formatZodError(parsed.error).join("; ")}`,
      options.sanitize,
    );
    const hint = "Ensure the OS environment probe returns valid schema-checked desktop session facts.";
    return [
      { name: "desktop_session", tier: "mode", mode: "desktop", status: "fail", detail, hint },
      { name: "desktop_elevation", tier: "mode", mode: "desktop", status: "fail", detail, hint },
      { name: "desktop_accessibility", tier: "mode", mode: "desktop", status: "fail", detail, hint },
      { name: "desktop_allowed_apps", tier: "mode", mode: "desktop", status: "fail", detail, hint },
    ];
  }

  const env = parsed.data;
  const checks: PreflightCheck[] = [];

  // 1. desktop_session
  if (!env.interactiveSession) {
    checks.push({
      name: "desktop_session",
      tier: "mode",
      mode: "desktop",
      status: "fail",
      detail: `Desktop session on ${env.platform} is not interactive (headless/service session).`,
      hint: "Run desktop mode from an active local desktop login session, not a headless service or CI worker.",
    });
  } else if (env.remoteSession && !options.allowRemoteSession) {
    checks.push({
      name: "desktop_session",
      tier: "mode",
      mode: "desktop",
      status: "fail",
      detail: `Desktop session on ${env.platform} is a remote session (RDP/SSH); desktop automation refuses remote sessions by default.`,
      hint: "Run from a local console desktop session or use browser-only interact mode.",
    });
  } else if (!env.sessionUnlocked) {
    checks.push({
      name: "desktop_session",
      tier: "mode",
      mode: "desktop",
      status: "fail",
      detail: `Desktop session on ${env.platform} is locked; screen work cannot run on a locked workstation.`,
      hint: "Unlock the local workstation before starting desktop mode.",
    });
  } else {
    checks.push({
      name: "desktop_session",
      tier: "mode",
      mode: "desktop",
      status: "pass",
      detail: `Interactive, unlocked local desktop session detected (${env.platform}).`,
    });
  }

  // 2. desktop_elevation
  const elevatedApps = (env.targetApps ?? []).filter((app) => app.installed && app.elevated === true);
  const unknownElevationApps = (env.targetApps ?? []).filter((app) => app.installed && app.elevated === null);

  if (env.processElevated) {
    checks.push({
      name: "desktop_elevation",
      tier: "mode",
      mode: "desktop",
      status: "fail",
      detail: `Current process is running elevated (${env.platform === "win32" ? "Administrator" : "root"}); desktop mode refuses elevated processes.`,
      hint: "Restart the terminal/runner as a standard non-elevated user.",
    });
  } else if (elevatedApps.length > 0) {
    const names = elevatedApps.map((a) => a.name).join(", ");
    checks.push({
      name: "desktop_elevation",
      tier: "mode",
      mode: "desktop",
      status: "fail",
      detail: sanitizePreflightText(
        `Target desktop app(s) are running elevated (${names}); desktop mode is disabled rather than routing around OS elevation/UIPI boundaries.`,
        options.sanitize,
      ),
      hint: "Restart the target desktop application(s) without Administrator/elevated privileges.",
    });
  } else if (unknownElevationApps.length > 0) {
    const names = unknownElevationApps.map((a) => a.name).join(", ");
    checks.push({
      name: "desktop_elevation",
      tier: "mode",
      mode: "desktop",
      status: "fail",
      detail: sanitizePreflightText(
        `Could not verify non-elevated status for target app(s): ${names}.`,
        options.sanitize,
      ),
      hint: "Verify target apps are running as the same standard user without elevation.",
    });
  } else {
    checks.push({
      name: "desktop_elevation",
      tier: "mode",
      mode: "desktop",
      status: "pass",
      detail: "Current process and target desktop apps are non-elevated.",
    });
  }

  // 3. desktop_accessibility
  if (!env.accessibilityAvailable) {
    const platformHint =
      env.platform === "darwin"
        ? "Grant Accessibility access in System Settings -> Privacy & Security -> Accessibility for the host terminal."
        : env.platform === "win32"
          ? "Ensure Windows UI Automation is available in the active non-elevated desktop session."
          : "Enable the AT-SPI2 accessibility bus in your Linux desktop session.";
    checks.push({
      name: "desktop_accessibility",
      tier: "mode",
      mode: "desktop",
      status: "fail",
      detail: sanitizePreflightText(
        env.accessibilityDetail ?? `Accessibility API is unavailable on ${env.platform}.`,
        options.sanitize,
      ),
      hint: platformHint,
    });
  } else {
    checks.push({
      name: "desktop_accessibility",
      tier: "mode",
      mode: "desktop",
      status: "pass",
      detail: sanitizePreflightText(
        env.accessibilityDetail ?? `Accessibility API is available (${env.platform}).`,
        options.sanitize,
      ),
    });
  }

  // 4. desktop_allowed_apps
  const allowedApps = options.allowedApps;
  if (allowedApps === undefined) {
    if (options.requestedMode === "desktop") {
      checks.push({
        name: "desktop_allowed_apps",
        tier: "mode",
        mode: "desktop",
        status: "fail",
        detail: "No allowed desktop apps list was configured for desktop mode.",
        hint: "Declare installed programs in the policy manifest (allowedDesktopApps) or pass --allowed-app <name>.",
      });
    } else {
      checks.push({
        name: "desktop_allowed_apps",
        tier: "mode",
        mode: "desktop",
        status: "skip",
        detail: "No allowed desktop apps list configured.",
        hint: "Pass --allowed-app <name> or configure allowedDesktopApps in the policy manifest to validate desktop apps.",
      });
    }
  } else if (allowedApps.length === 0) {
    checks.push({
      name: "desktop_allowed_apps",
      tier: "mode",
      mode: "desktop",
      status: "fail",
      detail: "Allowed desktop apps list is empty; at least one installed program must be declared for desktop mode.",
      hint: "Add at least one installed application to allowedDesktopApps.",
    });
  } else {
    const appLookup = new Map<string, DesktopTargetAppStatus>();
    for (const app of env.targetApps ?? []) {
      appLookup.set(app.name.trim().toLowerCase(), app);
    }
    const missing: string[] = [];
    for (const requiredApp of allowedApps) {
      const normalized = requiredApp.trim().toLowerCase();
      const found = appLookup.get(normalized);
      if (!found || !found.installed) {
        missing.push(requiredApp.trim());
      }
    }
    if (missing.length > 0) {
      checks.push({
        name: "desktop_allowed_apps",
        tier: "mode",
        mode: "desktop",
        status: "fail",
        detail: sanitizePreflightText(
          `Allowed desktop app(s) did not resolve to installed programs: ${missing.join(", ")}.`,
          options.sanitize,
        ),
        hint: "Install the missing program(s) or remove them from the allowed-apps list.",
      });
    } else {
      checks.push({
        name: "desktop_allowed_apps",
        tier: "mode",
        mode: "desktop",
        status: "pass",
        detail: sanitizePreflightText(
          `All ${allowedApps.length} allowed desktop app(s) resolved to installed programs.`,
          options.sanitize,
        ),
      });
    }
  }

  return checks;
}

// ---------------------------------------------------------------------------
// 11. Main Read-Only Preflight Runner & Formatter
// ---------------------------------------------------------------------------

export interface RunPreflightOptions {
  /** Requested mode filter / emphasis (`interact`, `agent`, `desktop`). */
  readonly mode?: PreflightMode | undefined;
  /** Disposable Showcase target URL for `interact` mode. */
  readonly targetUrl?: string | undefined;
  /** Trace folder path to validate (must be private and outside the repo tree). */
  readonly traceDir?: string | undefined;
  /** Policy manifest JSON file path (optional; defaults to built-in local policy). */
  readonly policyPath?: string | undefined;
  /** In-memory policy manifest override (for tests or programmatic callers). */
  readonly policyManifest?: unknown;
  /** Configured model endpoint data-policy metadata for `agent` mode. */
  readonly agentEndpoint?: unknown;
  /** Override whether zero data retention is required for `agent` mode. */
  readonly requireZeroRetention?: boolean | undefined;
  /** Explicit allowed desktop apps to verify as installed programs. */
  readonly allowedDesktopApps?: readonly string[] | undefined;
  /** Override repo root for trace-folder containment & path sanitization. */
  readonly repoRoot?: string | undefined;
  /** Override temp root for trace-folder & path sanitization. */
  readonly allowedTempDir?: string | undefined;
  /** Override home dir for path sanitization. */
  readonly homeDir?: string | undefined;
  /** Optional explicit browser executable path. */
  readonly browserExecutablePath?: string | undefined;
  /** Injectable probes for deterministic unit testing across macOS/Windows/Linux. */
  readonly probeBrowser?: (() => Promise<unknown> | unknown) | undefined;
  readonly probeLoopback?: (() => Promise<unknown> | unknown) | undefined;
  readonly probeTraceFolder?: ((traceDir?: string) => Promise<unknown> | unknown) | undefined;
  readonly probeInteractTarget?: ((targetUrl: string) => Promise<unknown> | unknown) | undefined;
  readonly probeDesktopEnvironment?:
    | ((allowedApps?: readonly string[]) => Promise<unknown> | unknown)
    | undefined;
  readonly readFile?: ((filePath: string) => string) | undefined;
}

/**
 * Runs the complete read-only computer-use preflight once and returns a
 * versioned, sanitized `PreflightReport`.
 *
 * Touches zero BIM models, grants zero permissions, and bypasses zero approvals.
 */
export async function runPreflight(options: RunPreflightOptions = {}): Promise<PreflightReport> {
  const sanitizeOpts: PreflightSanitizeOptions = {
    allowedTempDir: options.allowedTempDir,
    repoRoot: options.repoRoot,
    homeDir: options.homeDir,
  };

  // Core checks
  const policyResult = checkPolicyManifest({
    policyManifest: options.policyManifest,
    policyPath: options.policyPath,
    readFile: options.readFile,
    sanitize: sanitizeOpts,
  });

  const [rawBrowser, rawLoopback, rawTraceFolder] = await Promise.all([
    options.probeBrowser
      ? Promise.resolve(options.probeBrowser())
      : probeLocalBrowser({ executablePath: options.browserExecutablePath }),
    options.probeLoopback ? Promise.resolve(options.probeLoopback()) : probeLoopback(),
    options.probeTraceFolder
      ? Promise.resolve(options.probeTraceFolder(options.traceDir))
      : Promise.resolve(
          probeLocalTraceFolder({
            traceDir: options.traceDir,
            repoRoot: options.repoRoot,
            allowedTempDir: options.allowedTempDir,
          }),
        ),
  ]);

  const browserCheck = evaluateBrowserProbe(rawBrowser, sanitizeOpts);
  const loopbackCheck = evaluateLoopbackProbe(rawLoopback, sanitizeOpts);
  const traceFolderCheck = evaluateTraceFolderProbe(rawTraceFolder, sanitizeOpts);

  // Mode checks
  const interactCheck = await checkInteractTarget({
    targetUrl: options.targetUrl,
    requestedMode: options.mode,
    probeInteractTarget: options.probeInteractTarget,
    sanitize: sanitizeOpts,
  });

  const requireZeroRetention =
    options.requireZeroRetention ?? Boolean(policyResult.manifest?.requireZeroRetention);
  const agentCheck = checkAgentDataPolicy({
    agentEndpoint: options.agentEndpoint,
    requireZeroRetention,
    requestedMode: options.mode,
    sanitize: sanitizeOpts,
  });

  const allowedDesktopApps =
    options.allowedDesktopApps ?? policyResult.manifest?.allowedDesktopApps;
  const rawDesktop = options.probeDesktopEnvironment
    ? await Promise.resolve(options.probeDesktopEnvironment(allowedDesktopApps))
    : await probeLocalDesktopEnvironment({ allowedApps: allowedDesktopApps });

  const desktopChecks = evaluateDesktopEnvironmentChecks({
    rawProbeOutput: rawDesktop,
    allowedApps: allowedDesktopApps,
    allowRemoteSession: Boolean(policyResult.manifest?.allowRemoteDesktopSession),
    requestedMode: options.mode,
    sanitize: sanitizeOpts,
  });

  return rollupPreflightChecks(
    [
      browserCheck,
      loopbackCheck,
      traceFolderCheck,
      policyResult.check,
      interactCheck,
      agentCheck,
      ...desktopChecks,
    ],
    {
      policyDigest: policyResult.policyDigest,
      sanitize: sanitizeOpts,
    },
  );
}

/**
 * Formats a `PreflightReport` into a concise, human-readable terminal report.
 */
export function formatPreflightReport(report: PreflightReport): string {
  const lines: string[] = [];
  lines.push(
    `Screen Preflight (schemaVersion: ${report.schemaVersion}) — status: ${report.status.toUpperCase()}`,
  );
  lines.push(`Policy digest: ${report.policyDigest ?? "(unavailable)"}`);
  lines.push(
    `Modes: interact=${report.modes.interact ? "available" : "unavailable"}, agent=${report.modes.agent ? "available" : "unavailable"}, desktop=${report.modes.desktop ? "available" : "unavailable"}`,
  );
  lines.push("Checks:");
  for (const check of report.checks) {
    const tag = check.status.toUpperCase().padEnd(4, " ");
    const scope = check.mode ? `${check.tier}/${check.mode}` : check.tier;
    lines.push(`  [${tag}] ${check.name} (${scope}): ${check.detail}`);
    if (check.hint) {
      lines.push(`         hint: ${check.hint}`);
    }
  }
  return lines.join("\n");
}
