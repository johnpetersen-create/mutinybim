// SPDX-License-Identifier: Apache-2.0
/**
 * Windows UI Automation probe corpus utilities (permitzip/mutinybim#3526).
 *
 * Dev-only tooling kept strictly outside product packages (`packages/`, `apps/`,
 * `services/`). Provides:
 *  - `redactWindowsProbeCapture`: single redaction pass for account/machine/domain
 *    names, Windows user profile paths, machine SID sub-authorities, and content
 *    text reduction (`{ length, sha384 }` via CNSA 2.0 `sha384Digest`).
 *  - `assertNoUnredactedPersonalData` / `findUnredactedPersonalData`: CI gate
 *    catching personal data leaks and planted test secrets.
 *  - `normalizeProbeCapture` / `serializeNormalizedTwin`: canonical normalized twin
 *    generator stripping volatile handles, runtime IDs, timings, and coordinates.
 *  - `validateProbeRunManifest`: fail-closed gate rejecting missing, empty, invalid,
 *    placeholder, or unredacted declared captures.
 *  - `findingsLedgerSchema` / `validateFindingsLedger`: strict Zod schema for the
 *    findings ledger cited by future slice-6 Windows driver code.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { canonicalize, sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";

export const PROBE_IDS = ["W1", "W2", "W3", "W4", "W5"] as const;
export type ProbeId = (typeof PROBE_IDS)[number];

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonArray = JsonValue[];

export interface RedactedTextDigest {
  readonly length: number;
  readonly sha384: string;
}

export interface RedactionContext {
  readonly accountNames?: readonly string[];
  readonly machineNames?: readonly string[];
  readonly domainNames?: readonly string[];
  readonly userProfilePaths?: readonly string[];
  readonly sids?: readonly string[];
}

export interface RedactionViolation {
  readonly path: string;
  readonly code:
    | "raw_profile_path"
    | "raw_machine_sid"
    | "unredacted_identity_field"
    | "unredacted_content_text"
    | "disallowed_digest_algorithm"
    | "planted_secret_leaked";
  readonly message: string;
}

export type LedgerVerdict = "confirms" | "contradicts" | "new_edge" | "deferred";

export interface FindingsLedgerProbeEntry {
  readonly id: ProbeId;
  readonly script: string;
  readonly title: string;
  readonly readOnly: true;
  [key: string]: unknown;
}

export interface FindingsLedgerRow {
  readonly id: string;
  readonly probeId: ProbeId;
  readonly question: string;
  readonly assumed: string;
  readonly observed: string;
  readonly environment: string;
  readonly verdict: LedgerVerdict;
  readonly captureRef: string | null;
  readonly deferredReason?: string | undefined;
  [key: string]: unknown;
}

export interface FindingsLedger {
  readonly schemaVersion: string;
  readonly issueRef: string;
  readonly updatedAt: string;
  readonly probes: readonly FindingsLedgerProbeEntry[];
  readonly rows: readonly FindingsLedgerRow[];
  [key: string]: unknown;
}

export interface ProbeCaptureDeclaration {
  readonly probeId: ProbeId;
  readonly capturePath: string;
  readonly normalizedPath?: string | undefined;
  [key: string]: unknown;
}

export interface ProbeRunManifest {
  readonly schemaVersion: string;
  readonly runId: string;
  readonly environmentLabel: string;
  readonly captures: readonly ProbeCaptureDeclaration[];
  [key: string]: unknown;
}

export interface ValidateManifestOptions {
  readonly baseDir?: string;
  readonly requireAllProbes?: boolean;
  readonly requireRedacted?: boolean;
  readonly plantedSecrets?: readonly string[];
}

export interface ManifestValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly validatedProbes: readonly ProbeId[];
}

export type LedgerValidationResult =
  | { readonly ok: true; readonly ledger: FindingsLedger; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly string[] };

export const REDACTED_USER_TOKEN = "<REDACTED-USER>";
export const REDACTED_MACHINE_TOKEN = "<REDACTED-MACHINE>";
export const REDACTED_DOMAIN_TOKEN = "<REDACTED-DOMAIN>";
export const REDACTED_PROFILE_TOKEN = "C:\\Users\\<REDACTED-USER>";
export const REDACTED_SID_MACHINE_TOKEN = "<REDACTED-MACHINE>";

export const NORMALIZED_HANDLE_TOKEN = "<NORMALIZED-HANDLE>";
export const NORMALIZED_PID_TOKEN = "<NORMALIZED-PID>";
export const NORMALIZED_RUNTIME_ID_TOKEN = "<NORMALIZED-RUNTIME-ID>";
export const NORMALIZED_TIMESTAMP_TOKEN = "<NORMALIZED-TIMESTAMP>";
export const NORMALIZED_RECT_TOKEN = "<NORMALIZED-RECT>";

/** Content text keys reduced to `{ length, sha384 }` at capture redaction time. */
export const CONTENT_TEXT_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "value",
  "title",
  "windowTitle",
  "text",
  "helpText",
]);

/** UIA structural metadata keys left intact by redaction. */
export const PRESERVED_UIA_METADATA_FIELDS: ReadonlySet<string> = new Set([
  "controlType",
  "localizedControlType",
  "patterns",
  "className",
  "frameworkId",
]);

const IDENTITY_FIELD_REPLACEMENTS: ReadonlyMap<string, string> = new Map([
  ["userName", REDACTED_USER_TOKEN],
  ["accountName", REDACTED_USER_TOKEN],
  ["machineName", REDACTED_MACHINE_TOKEN],
  ["computerName", REDACTED_MACHINE_TOKEN],
  ["userDomain", REDACTED_DOMAIN_TOKEN],
  ["userProfilePath", REDACTED_PROFILE_TOKEN],
]);

const HANDLE_FIELDS: ReadonlySet<string> = new Set([
  "hwnd",
  "nativeWindowHandle",
  "windowHandle",
  "foregroundWindowHandle",
]);

const PID_FIELDS: ReadonlySet<string> = new Set([
  "processId",
  "pid",
  "threadId",
]);

const TIMESTAMP_FIELDS: ReadonlySet<string> = new Set([
  "capturedAt",
  "timestamp",
  "startedAt",
  "finishedAt",
  "recordedAt",
]);

const RECT_FIELDS: ReadonlySet<string> = new Set([
  "boundingRectangle",
  "bounds",
  "rect",
  "screenBounds",
  "workArea",
]);

const TIMING_FIELDS: ReadonlySet<string> = new Set([
  "durationMs",
  "elapsedMs",
  "treeBuildMs",
  "initMs",
  "queryMs",
  "latencyMs",
]);

const WINDOWS_PROFILE_PATH_RE = /([A-Za-z]:)([\\/])Users([\\/])(?!<REDACTED-USER>(?:[\\/]|$))([^\\/:\r\n"'`]+)/gi;
const WINDOWS_MACHINE_SID_RE = /\b(S-1-5-21)-\d+-\d+-\d+(-\d+)?\b/g;
const SHA384_DIGEST_RE = /^sha384:[0-9a-f]{96}$/;
const PLACEHOLDER_TEXT_RE = /^\s*(?:TODO|TBD|PLACEHOLDER|NOT[\s_-]*RUN|FIXME|STUB)(?:\b|[:.\s-]|$)/i;
const PLACEHOLDER_STATUS_VALUES: ReadonlySet<string> = new Set([
  "placeholder",
  "todo",
  "tbd",
  "not_run",
  "not-run",
  "not run",
  "pending",
  "stub",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isRedactedTextDigest(value: unknown): value is RedactedTextDigest {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value["length"] === "number" &&
    Number.isInteger(value["length"]) &&
    value["length"] >= 0 &&
    typeof value["sha384"] === "string" &&
    SHA384_DIGEST_RE.test(value["sha384"])
  );
}

/** Reduce a content text string to `{ length, sha384 }` using CNSA 2.0 SHA-384. */
export function digestContentText(text: string): RedactedTextDigest {
  return {
    length: text.length,
    sha384: sha384Digest(utf8Bytes(text)),
  };
}

/** Redact the machine/domain sub-authorities of Windows `S-1-5-21-...` SIDs while preserving prefix and RID. */
export function redactWindowsSidString(input: string): string {
  return input.replace(
    WINDOWS_MACHINE_SID_RE,
    (_match: string, prefix: string, rid: string | undefined): string =>
      `${prefix}-${REDACTED_SID_MACHINE_TOKEN}${rid ?? ""}`,
  );
}

/** Redact `C:\Users\<account>` and `C:/Users/<account>` path segments. */
export function redactWindowsProfilePaths(input: string): string {
  return input.replace(
    WINDOWS_PROFILE_PATH_RE,
    (_match: string, drive: string, sep1: string, sep2: string): string =>
      `${drive}${sep1}Users${sep2}${REDACTED_USER_TOKEN}`,
  );
}

interface ReplacementRule {
  readonly regex: RegExp;
  readonly replacement: string;
}

function collectKnownSecrets(rawCapture: Record<string, unknown>, context?: RedactionContext): readonly ReplacementRule[] {
  const entries: Array<{ literal: string; replacement: string }> = [];
  const pushUnique = (literal: unknown, replacement: string): void => {
    if (typeof literal !== "string") return;
    const trimmed = literal.trim();
    if (trimmed.length === 0) return;
    if (trimmed.startsWith("<REDACTED-") && trimmed.endsWith(">")) return;
    entries.push({ literal: trimmed, replacement });
  };

  const inspectHost = (obj: unknown): void => {
    if (!isPlainRecord(obj)) return;
    pushUnique(obj["userProfilePath"], REDACTED_PROFILE_TOKEN);
    pushUnique(obj["userName"], REDACTED_USER_TOKEN);
    pushUnique(obj["accountName"], REDACTED_USER_TOKEN);
    pushUnique(obj["machineName"], REDACTED_MACHINE_TOKEN);
    pushUnique(obj["computerName"], REDACTED_MACHINE_TOKEN);
    pushUnique(obj["userDomain"], REDACTED_DOMAIN_TOKEN);
    if (typeof obj["userSid"] === "string") {
      const redacted = redactWindowsSidString(obj["userSid"]);
      if (redacted !== obj["userSid"]) pushUnique(obj["userSid"], redacted);
    }
    if (typeof obj["sid"] === "string") {
      const redacted = redactWindowsSidString(obj["sid"]);
      if (redacted !== obj["sid"]) pushUnique(obj["sid"], redacted);
    }
  };

  inspectHost(rawCapture["host"]);
  inspectHost(rawCapture["environment"]);

  for (const profilePath of context?.userProfilePaths ?? []) pushUnique(profilePath, REDACTED_PROFILE_TOKEN);
  for (const account of context?.accountNames ?? []) pushUnique(account, REDACTED_USER_TOKEN);
  for (const machine of context?.machineNames ?? []) pushUnique(machine, REDACTED_MACHINE_TOKEN);
  for (const domain of context?.domainNames ?? []) pushUnique(domain, REDACTED_DOMAIN_TOKEN);
  for (const sid of context?.sids ?? []) {
    const redacted = redactWindowsSidString(sid);
    pushUnique(sid, redacted === sid ? `S-1-5-21-${REDACTED_SID_MACHINE_TOKEN}` : redacted);
  }

  // Apply longest literals first so full paths and compound names replace before shorter substrings.
  entries.sort((a, b) => b.literal.length - a.literal.length);
  const seen = new Set<string>();
  const rules: ReplacementRule[] = [];
  for (const entry of entries) {
    const key = entry.literal.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push({
      regex: new RegExp(escapeRegExp(entry.literal), "gi"),
      replacement: entry.replacement,
    });
  }
  return rules;
}

function scrubString(input: string, rules: readonly ReplacementRule[]): string {
  let out = redactWindowsProfilePaths(input);
  out = redactWindowsSidString(out);
  for (const rule of rules) {
    out = out.replace(rule.regex, rule.replacement);
  }
  // Re-run profile path and SID scrubbers in case a rule exposed another segment.
  out = redactWindowsProfilePaths(out);
  out = redactWindowsSidString(out);
  return out;
}

function cloneJsonPrimitive(value: unknown): JsonPrimitive {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return null;
}

function cloneMetadataValue(value: unknown): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "number") {
    return cloneJsonPrimitive(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneMetadataValue(item));
  }
  if (isPlainRecord(value)) {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = cloneMetadataValue(v);
    }
    return out;
  }
  return null;
}

function redactNode(value: unknown, rules: readonly ReplacementRule[], keyName?: string): JsonValue {
  if (keyName !== undefined && PRESERVED_UIA_METADATA_FIELDS.has(keyName)) {
    return cloneMetadataValue(value);
  }

  if (keyName !== undefined && CONTENT_TEXT_FIELDS.has(keyName)) {
    if (typeof value === "string") {
      const digest = digestContentText(value);
      return { length: digest.length, sha384: digest.sha384 };
    }
    if (isRedactedTextDigest(value)) {
      return { length: value.length, sha384: value.sha384 };
    }
  }

  if (keyName !== undefined && typeof value === "string") {
    const identityReplacement = IDENTITY_FIELD_REPLACEMENTS.get(keyName);
    if (identityReplacement !== undefined) {
      return value.trim().length === 0 ? "" : identityReplacement;
    }
    if (keyName === "userSid" || keyName === "sid") {
      return redactWindowsSidString(value);
    }
  }

  if (typeof value === "string") {
    return scrubString(value, rules);
  }
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return cloneJsonPrimitive(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactNode(item, rules));
  }
  if (isPlainRecord(value)) {
    const out: JsonObject = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      if (childValue === undefined) continue;
      out[childKey] = redactNode(childValue, rules, childKey);
    }
    return out;
  }
  return null;
}

/**
 * Single redaction entry point for raw Windows UIA probe captures.
 *
 * - Replaces account names, machine names, domains, Windows user profile paths,
 *   and machine/domain SID sub-authorities.
 * - Reduces content text fields (`name`, `value`, `title`, `windowTitle`, `text`,
 *   `helpText`) to `{ length, sha384 }` using CNSA 2.0 `sha384Digest`.
 * - Preserves UIA structural metadata (`controlType`, `localizedControlType`,
 *   `patterns`, `className`, `frameworkId`) intact.
 */
export function redactWindowsProbeCapture(rawCapture: unknown, context?: RedactionContext): JsonObject {
  if (!isPlainRecord(rawCapture)) {
    throw new Error("redactWindowsProbeCapture expects a plain JSON object capture.");
  }
  const rules = collectKnownSecrets(rawCapture, context);
  const redacted = redactNode(rawCapture, rules);
  if (!isPlainRecord(redacted)) {
    throw new Error("Redacted probe capture did not produce a JSON object.");
  }
  return redacted as JsonObject;
}

function isAllowedRedactedIdentity(key: string, value: string): boolean {
  if (value.trim().length === 0) return true;
  if (key === "userProfilePath") return value === REDACTED_PROFILE_TOKEN || value === "<REDACTED-PROFILE-PATH>";
  const expected = IDENTITY_FIELD_REPLACEMENTS.get(key);
  if (expected !== undefined && value === expected) return true;
  return /^<REDACTED-[A-Z0-9_-]+>$/.test(value);
}

/** Inspect a capture for unredacted personal data, raw SIDs, unhashed content text, or planted secrets. */
export function findUnredactedPersonalData(
  capture: unknown,
  plantedSecrets?: readonly string[],
): readonly RedactionViolation[] {
  const violations: RedactionViolation[] = [];
  const normalizedSecrets = (plantedSecrets ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const checkString = (text: string, currentPath: string): void => {
    WINDOWS_PROFILE_PATH_RE.lastIndex = 0;
    if (WINDOWS_PROFILE_PATH_RE.test(text)) {
      violations.push({
        path: currentPath,
        code: "raw_profile_path",
        message: `Unredacted Windows user profile path found at ${currentPath}.`,
      });
    }
    WINDOWS_MACHINE_SID_RE.lastIndex = 0;
    if (WINDOWS_MACHINE_SID_RE.test(text)) {
      violations.push({
        path: currentPath,
        code: "raw_machine_sid",
        message: `Unredacted Windows machine/domain SID found at ${currentPath}.`,
      });
    }
    const lower = text.toLowerCase();
    for (const secret of normalizedSecrets) {
      if (lower.includes(secret.toLowerCase())) {
        violations.push({
          path: currentPath,
          code: "planted_secret_leaked",
          message: `Planted secret leaked at ${currentPath}.`,
        });
      }
    }
  };

  const walk = (node: unknown, currentPath: string, keyName?: string): void => {
    if (keyName !== undefined && CONTENT_TEXT_FIELDS.has(keyName)) {
      if (typeof node === "string") {
        violations.push({
          path: currentPath,
          code: "unredacted_content_text",
          message: `Content text field "${keyName}" at ${currentPath} was not reduced to { length, sha384 }.`,
        });
      } else if (isPlainRecord(node)) {
        if (typeof node["sha256"] === "string") {
          violations.push({
            path: `${currentPath}.sha256`,
            code: "disallowed_digest_algorithm",
            message: `Disallowed sha256 digest at ${currentPath}; CNSA 2.0 requires sha384.`,
          });
        }
        if (typeof node["sha384"] === "string" && !SHA384_DIGEST_RE.test(node["sha384"])) {
          violations.push({
            path: `${currentPath}.sha384`,
            code: "disallowed_digest_algorithm",
            message: `Invalid sha384 digest format at ${currentPath}.`,
          });
        }
      }
    }

    if (keyName !== undefined && typeof node === "string" && IDENTITY_FIELD_REPLACEMENTS.has(keyName)) {
      if (!isAllowedRedactedIdentity(keyName, node)) {
        violations.push({
          path: currentPath,
          code: "unredacted_identity_field",
          message: `Identity field "${keyName}" at ${currentPath} is not redacted.`,
        });
      }
    }

    if (typeof node === "string") {
      checkString(node, currentPath);
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${currentPath}[${i}]`);
      }
      return;
    }
    if (isPlainRecord(node)) {
      for (const [k, v] of Object.entries(node)) {
        for (const secret of normalizedSecrets) {
          if (k.toLowerCase().includes(secret.toLowerCase())) {
            violations.push({
              path: `${currentPath}.${k}`,
              code: "planted_secret_leaked",
              message: `Planted secret leaked in object key at ${currentPath}.${k}.`,
            });
          }
        }
        walk(v, `${currentPath}.${k}`, k);
      }
    }
  };

  walk(capture, "$");
  return violations;
}

/** CI assertion that fails if any personal data, raw SID, raw content text, or planted secret remains. */
export function assertNoUnredactedPersonalData(
  capture: unknown,
  plantedSecrets?: readonly string[],
): void {
  const violations = findUnredactedPersonalData(capture, plantedSecrets);
  if (violations.length > 0) {
    const details = violations.map((v) => `- [${v.code}] ${v.message}`).join("\n");
    throw new Error(`Windows probe redaction check failed (${violations.length} violation(s)):\n${details}`);
  }
}

function normalizeNode(value: unknown, keyName?: string): JsonValue {
  if (keyName !== undefined) {
    if (HANDLE_FIELDS.has(keyName) && value !== null) {
      return NORMALIZED_HANDLE_TOKEN;
    }
    if (PID_FIELDS.has(keyName) && value !== null) {
      return NORMALIZED_PID_TOKEN;
    }
    if (keyName === "runtimeId" && value !== null) {
      return Array.isArray(value) ? [NORMALIZED_RUNTIME_ID_TOKEN] : NORMALIZED_RUNTIME_ID_TOKEN;
    }
    if (TIMESTAMP_FIELDS.has(keyName) && typeof value === "string") {
      return NORMALIZED_TIMESTAMP_TOKEN;
    }
    if ((TIMING_FIELDS.has(keyName) || keyName.endsWith("Ms")) && typeof value === "number") {
      return 0;
    }
    if (RECT_FIELDS.has(keyName) && value !== null) {
      if (isPlainRecord(value)) {
        return { x: 0, y: 0, width: 0, height: 0 };
      }
      if (typeof value === "string") {
        return NORMALIZED_RECT_TOKEN;
      }
    }
    if (keyName === "patterns" && Array.isArray(value) && value.every((item): item is string => typeof item === "string")) {
      return [...value].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    }
  }

  if (value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "number") {
    return cloneJsonPrimitive(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeNode(item));
  }
  if (isPlainRecord(value)) {
    const out: JsonObject = {};
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const k of keys) {
      const child = value[k];
      if (child === undefined) continue;
      out[k] = normalizeNode(child, k);
    }
    return out;
  }
  return null;
}

/**
 * Generate the normalized twin of a redacted capture by canonicalizing volatile
 * window handles, runtime IDs, process IDs, timestamps, timings, and screen coordinates.
 */
export function normalizeProbeCapture(capture: unknown): JsonObject {
  if (!isPlainRecord(capture)) {
    throw new Error("normalizeProbeCapture expects a plain JSON object capture.");
  }
  const normalized = normalizeNode(capture);
  if (!isPlainRecord(normalized)) {
    throw new Error("Normalized probe capture did not produce a JSON object.");
  }
  return normalized as JsonObject;
}

/** Produce deterministic canonical JSON (RFC 8785) for a normalized probe twin. */
export function serializeNormalizedTwin(capture: unknown): string {
  return canonicalize(normalizeProbeCapture(capture));
}

export const probeIdSchema: z.ZodType<ProbeId> = z.enum(PROBE_IDS);

export const ledgerVerdictSchema: z.ZodType<LedgerVerdict> = z.enum([
  "confirms",
  "contradicts",
  "new_edge",
  "deferred",
]);

export const probeCaptureEnvelopeSchema = z.looseObject({
  schemaVersion: z.string().min(1),
  probeId: probeIdSchema,
  readOnly: z.literal(true),
  capturedAt: z.string().min(1),
  data: z.looseObject({}),
});

export const probeCaptureDeclarationSchema: z.ZodType<ProbeCaptureDeclaration> = z.looseObject({
  probeId: probeIdSchema,
  capturePath: z.string().min(1),
  normalizedPath: z.string().min(1).optional(),
});

export const probeRunManifestSchema: z.ZodType<ProbeRunManifest> = z.looseObject({
  schemaVersion: z.string().min(1),
  runId: z.string().min(1),
  environmentLabel: z.string().min(1),
  captures: z.array(probeCaptureDeclarationSchema).min(1),
});

export const findingsLedgerProbeEntrySchema: z.ZodType<FindingsLedgerProbeEntry> = z.looseObject({
  id: probeIdSchema,
  script: z.string().min(1),
  title: z.string().min(1),
  readOnly: z.literal(true),
});

export const findingsLedgerRowSchema: z.ZodType<FindingsLedgerRow> = z.looseObject({
  id: z.string().regex(/^W[1-5]-\d+$/, "Row id must match W<1-5>-<n> (for example W1-1)."),
  probeId: probeIdSchema,
  question: z.string().min(1),
  assumed: z.string().min(1),
  observed: z.string().min(1),
  environment: z.string().min(1),
  verdict: ledgerVerdictSchema,
  captureRef: z.string().min(1).nullable(),
  deferredReason: z.string().min(1).optional(),
}).superRefine((row, ctx) => {
  if (!row.id.startsWith(`${row.probeId}-`)) {
    ctx.addIssue({
      code: "custom",
      path: ["id"],
      message: `Row id "${row.id}" must start with its probeId "${row.probeId}-".`,
    });
  }
  if (row.verdict === "deferred") {
    if (!row.deferredReason || row.deferredReason.trim().length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["deferredReason"],
        message: `Deferred row "${row.id}" must explain why in deferredReason.`,
      });
    }
  } else if (row.captureRef === null || row.captureRef.trim().length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["captureRef"],
      message: `Non-deferred row "${row.id}" (${row.verdict}) must cite a captureRef.`,
    });
  }
});

export const findingsLedgerSchema: z.ZodType<FindingsLedger> = z.looseObject({
  schemaVersion: z.string().min(1),
  issueRef: z.string().min(1),
  updatedAt: z.string().min(1),
  probes: z.array(findingsLedgerProbeEntrySchema).min(1),
  rows: z.array(findingsLedgerRowSchema).min(1),
}).superRefine((ledger, ctx) => {
  const seenRowIds = new Set<string>();
  const coveredProbes = new Set<ProbeId>();
  for (let i = 0; i < ledger.rows.length; i++) {
    const row = ledger.rows[i];
    if (!row) continue;
    if (seenRowIds.has(row.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["rows", i, "id"],
        message: `Duplicate ledger row id "${row.id}".`,
      });
    }
    seenRowIds.add(row.id);
    coveredProbes.add(row.probeId);
  }

  const declaredProbes = new Set<ProbeId>();
  for (let i = 0; i < ledger.probes.length; i++) {
    const probe = ledger.probes[i];
    if (!probe) continue;
    if (declaredProbes.has(probe.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["probes", i, "id"],
        message: `Duplicate probe declaration "${probe.id}".`,
      });
    }
    declaredProbes.add(probe.id);
  }

  for (const probeId of PROBE_IDS) {
    if (!declaredProbes.has(probeId)) {
      ctx.addIssue({
        code: "custom",
        path: ["probes"],
        message: `Ledger probes list is missing required probe "${probeId}".`,
      });
    }
    if (!coveredProbes.has(probeId)) {
      ctx.addIssue({
        code: "custom",
        path: ["rows"],
        message: `Ledger rows must cover probe "${probeId}".`,
      });
    }
  }
});

function detectPlaceholderReasons(value: unknown, currentPath = "$"): readonly string[] {
  const reasons: string[] = [];
  if (typeof value === "string") {
    if (PLACEHOLDER_TEXT_RE.test(value)) {
      reasons.push(`Placeholder marker "${value.trim()}" found at ${currentPath}.`);
    }
    return reasons;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      reasons.push(...detectPlaceholderReasons(value[i], `${currentPath}[${i}]`));
    }
    return reasons;
  }
  if (isPlainRecord(value)) {
    if (value["placeholder"] === true) {
      reasons.push(`Explicit placeholder flag set at ${currentPath}.placeholder.`);
    }
    if (typeof value["status"] === "string" && PLACEHOLDER_STATUS_VALUES.has(value["status"].trim().toLowerCase())) {
      reasons.push(`Placeholder status "${value["status"]}" at ${currentPath}.status.`);
    }
    for (const [k, v] of Object.entries(value)) {
      reasons.push(...detectPlaceholderReasons(v, `${currentPath}.${k}`));
    }
  }
  return reasons;
}

function validateCaptureFile(
  declaredProbeId: ProbeId,
  filePath: string,
  label: string,
  requireRedacted: boolean,
  plantedSecrets?: readonly string[],
): readonly string[] {
  const errors: string[] = [];
  if (!existsSync(filePath)) {
    return [`${declaredProbeId} (${label}): declared capture file is missing: ${filePath}`];
  }
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    return [`${declaredProbeId} (${label}): declared capture path is not a file: ${filePath}`];
  }
  const raw = readFileSync(filePath, "utf8");
  if (raw.trim().length === 0) {
    return [`${declaredProbeId} (${label}): declared capture file is empty: ${filePath}`];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return [`${declaredProbeId} (${label}): invalid JSON in ${filePath}: ${detail}`];
  }

  const envelope = probeCaptureEnvelopeSchema.safeParse(parsed);
  if (!envelope.success) {
    const issueText = envelope.error.issues.map((i) => `${i.path.join(".") || "$"}: ${i.message}`).join("; ");
    errors.push(`${declaredProbeId} (${label}): capture schema invalid in ${filePath}: ${issueText}`);
  } else {
    if (envelope.data.probeId !== declaredProbeId) {
      errors.push(
        `${declaredProbeId} (${label}): capture probeId "${envelope.data.probeId}" does not match manifest "${declaredProbeId}".`,
      );
    }
    if (Object.keys(envelope.data.data).length === 0) {
      errors.push(`${declaredProbeId} (${label}): capture data object is empty in ${filePath}.`);
    }
  }

  for (const placeholderReason of detectPlaceholderReasons(parsed)) {
    errors.push(`${declaredProbeId} (${label}): ${placeholderReason}`);
  }

  if (requireRedacted) {
    for (const violation of findUnredactedPersonalData(parsed, plantedSecrets)) {
      errors.push(`${declaredProbeId} (${label}): [${violation.code}] ${violation.message}`);
    }
  }

  return errors;
}

/**
 * Missing-is-a-failure capture gate.
 *
 * Fails closed if the manifest is malformed, omits required probes, declares a
 * missing/empty/invalid-JSON/placeholder capture, or leaks unredacted personal data.
 */
export function validateProbeRunManifest(
  rawManifest: unknown,
  options?: ValidateManifestOptions,
): ManifestValidationResult {
  const parsedManifest = probeRunManifestSchema.safeParse(rawManifest);
  if (!parsedManifest.success) {
    const errors = parsedManifest.error.issues.map(
      (issue) => `manifest.${issue.path.join(".") || "$"}: ${issue.message}`,
    );
    return { ok: false, errors, validatedProbes: [] };
  }

  const manifest = parsedManifest.data;
  const baseDir = options?.baseDir ?? process.cwd();
  const requireAllProbes = options?.requireAllProbes ?? true;
  const requireRedacted = options?.requireRedacted ?? true;

  const errors: string[] = [];
  const validatedProbes: ProbeId[] = [];
  const seenProbes = new Set<ProbeId>();

  for (const decl of manifest.captures) {
    if (seenProbes.has(decl.probeId)) {
      errors.push(`Duplicate capture declaration for probe "${decl.probeId}".`);
      continue;
    }
    seenProbes.add(decl.probeId);

    const captureFullPath = path.isAbsolute(decl.capturePath)
      ? decl.capturePath
      : path.resolve(baseDir, decl.capturePath);

    const captureErrors = validateCaptureFile(
      decl.probeId,
      captureFullPath,
      "capture",
      requireRedacted,
      options?.plantedSecrets,
    );
    errors.push(...captureErrors);

    let normalizedErrors: readonly string[] = [];
    if (decl.normalizedPath !== undefined) {
      const normalizedFullPath = path.isAbsolute(decl.normalizedPath)
        ? decl.normalizedPath
        : path.resolve(baseDir, decl.normalizedPath);
      normalizedErrors = validateCaptureFile(
        decl.probeId,
        normalizedFullPath,
        "normalized",
        requireRedacted,
        options?.plantedSecrets,
      );
      errors.push(...normalizedErrors);
    }

    if (captureErrors.length === 0 && normalizedErrors.length === 0) {
      validatedProbes.push(decl.probeId);
    }
  }

  if (requireAllProbes) {
    for (const requiredProbe of PROBE_IDS) {
      if (!seenProbes.has(requiredProbe)) {
        errors.push(`Missing required probe declaration "${requiredProbe}" in manifest.`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    validatedProbes,
  };
}

/** Validate a findings ledger object against `findingsLedgerSchema`. */
export function validateFindingsLedger(rawLedger: unknown): LedgerValidationResult {
  const parsed = findingsLedgerSchema.safeParse(rawLedger);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "$"}: ${issue.message}`),
    };
  }
  return {
    ok: true,
    ledger: parsed.data,
    errors: [],
  };
}
