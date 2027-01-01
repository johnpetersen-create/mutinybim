// SPDX-License-Identifier: Apache-2.0
/**
 * Versioned portable native model package (`mutinybim/native-model-package@1`).
 *
 * Carries one sanitized native `ModelState` snapshot (at a selected saved Main
 * or branch revision) plus any content-addressed native mesh/skin/visual assets
 * needed to restore an independent, private, editable model on another
 * MutinyBIM instance.
 *
 * Security & portability guarantees:
 * - Never carries source accounts, credentials, session tokens, sharing grants,
 *   private notes, element authorship history, or unattended branch-approval
 *   overrides (`independentFork` runs on both export and import).
 * - Protects package payload integrity with a CNSA 2.0 SHA-384 (or SHA-512)
 *   digest over RFC-style canonical JSON (`canonicalJson`). Weak digests
 *   (`md5`, `sha1`, `sha256`) and tampered payloads are refused.
 * - Audits and reports missing or unsupported assets (missing mesh files,
 *   unsupported asset formats, unbundled drawing underlays, pinned external
 *   evidence documents, linked-model space references, missing add-on packs)
 *   rather than silently dropping them or crashing.
 */
import { z } from "zod";
import { matchesContentDigest, parseContentDigest, sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import { canonicalJson } from "./canonical";
import { independentFork } from "./graph/audience-projection";
import { evidenceOfRecord } from "./graph/record-bedrock";
import { modelEnvelopeSchema } from "./model-snapshot";
import { missingPinWords } from "./packs/set";
import { decodeMeshFile, MESH_FILE_FORMAT, MESH_FILE_KIND, MESH_FILE_MAX_BYTES, storedFileInfoOf } from "./part-model/mesh-file";
import { isSkinFile, readSkinFile, SKIN_FILE_FORMAT, skinPictureDigests } from "./part-model/skin-file";
import { isVisualFile, readVisualFile, VISUAL_FILE_FORMAT } from "./part-model/visual-file";
import { underlayHasVectorSource } from "./spaces/underlay-vectors";
import { elementCount, elementValues } from "./store";
import { storedField } from "./stored-record";
import { readModelSettings, writeModelSettings, type ModelState } from "./types";

export const PORTABLE_NATIVE_PACKAGE_FORMAT = "mutinybim/native-model-package@1" as const;
export const PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION = 1 as const;
export const PORTABLE_PACKAGE_MODEL_ID = "portable-model" as const;

export const PORTABLE_PACKAGE_LIMITS = {
  /** Maximum serialized package size accepted on import (64 MiB). */
  maxPackageBytes: 64 * 1024 * 1024,
  /** Maximum elements permitted in one portable native package. */
  maxElements: 100_000,
  /** Maximum connections permitted in one portable native package. */
  maxConnections: 200_000,
  /** Maximum embedded binary assets per package. */
  maxAssets: 512,
  /** Maximum size of any single embedded asset file. */
  maxAssetBytes: MESH_FILE_MAX_BYTES,
} as const;

export const SUPPORTED_PORTABLE_ASSET_FORMATS: ReadonlySet<string> = new Set([
  MESH_FILE_FORMAT,
  SKIN_FILE_FORMAT,
  VISUAL_FILE_FORMAT,
]);

/**
 * Top-level keys that belong to host identity/authorization and must never
 * cross instance boundaries. If an untrusted package contains any of these,
 * they are stripped and ignored on import.
 */
export const FORBIDDEN_PORTABLE_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  "accounts",
  "apiKeys",
  "cookies",
  "credentials",
  "grants",
  "hostOrigin",
  "hostUrl",
  "invitations",
  "members",
  "mergeRecords",
  "oauth",
  "owner",
  "ownerId",
  "owner_id",
  "passwords",
  "privateCopyShares",
  "secrets",
  "sessions",
  "shares",
  "tokens",
  "transfers",
  "users",
]);

export type PortablePackageScope = "main" | "branch";

export interface PortablePackageSource {
  readonly label?: string;
  readonly scope: PortablePackageScope;
  readonly branchName?: string;
  readonly revision: number;
}

export interface PortableAssetEntry {
  readonly kind: string;
  readonly digest: string;
  readonly format: string;
  readonly bytes: number;
  readonly encoding: "base64";
  readonly data: string;
}

export type PortableAssetIssueKind =
  | "missing_mesh_file"
  | "unsupported_asset_format"
  | "invalid_asset_payload"
  | "unbundled_underlay"
  | "unbundled_evidence"
  | "unbundled_linked_model"
  | "missing_addon_pack"
  | "asset_storage_unavailable"
  | "asset_storage_full";

export interface PortableAssetIssue {
  readonly kind: string;
  readonly assetRef: string;
  readonly elementId?: string;
  readonly label?: string;
  readonly reason: string;
}

export interface PortablePackageAssets {
  readonly embedded: readonly PortableAssetEntry[];
  readonly unbundled: readonly PortableAssetIssue[];
}

export interface PortableNativePackagePayload {
  readonly format: typeof PORTABLE_NATIVE_PACKAGE_FORMAT;
  readonly schemaVersion: typeof PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly source: PortablePackageSource;
  readonly model: ModelState;
  readonly assets: PortablePackageAssets;
}

export interface PortableNativePackage extends PortableNativePackagePayload {
  /** CNSA 2.0 SHA-384 (or SHA-512) digest over `canonicalJson(payload)`. */
  readonly digest: string;
}

export interface PortablePackageMeshInput {
  readonly digest: string;
  readonly format: string;
  readonly bytes: Uint8Array;
}

export interface CreatePortableNativePackageInput {
  readonly model: ModelState;
  readonly source: PortablePackageSource;
  readonly exportedAt?: string;
  readonly meshFiles?: readonly PortablePackageMeshInput[];
  readonly builtinMeshDigests?: ReadonlySet<string>;
  readonly unbundled?: readonly PortableAssetIssue[];
}

export interface DecodedPortableAsset {
  readonly kind: "mesh_file";
  readonly digest: string;
  readonly format: string;
  readonly bytes: Uint8Array;
}

export type PortablePackageReadErrorCode =
  | "too_large"
  | "invalid_json"
  | "invalid_envelope"
  | "unsupported_format"
  | "unsupported_version"
  | "unsupported_digest"
  | "digest_mismatch"
  | "invalid_model"
  | "model_too_large";

export type PortablePackageReadResult =
  | {
      readonly ok: true;
      readonly pkg: PortableNativePackage;
      readonly model: ModelState;
      readonly source: PortablePackageSource;
      readonly embeddedAssets: readonly DecodedPortableAsset[];
      readonly issues: readonly PortableAssetIssue[];
      readonly strippedForeignFields: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code: PortablePackageReadErrorCode;
      readonly error: string;
    };

export interface ReadPortableNativePackageOptions {
  readonly maxBytes?: number;
  readonly availablePackIds?: ReadonlySet<string>;
  readonly builtinMeshDigests?: ReadonlySet<string>;
  readonly isBuiltinMeshDigest?: (digest: string) => boolean;
}

const portablePackageSourceSchema: z.ZodType<PortablePackageSource> = z.looseObject({
  label: z.string().max(200).optional(),
  scope: z.enum(["main", "branch"]),
  branchName: z.string().max(200).optional(),
  revision: z.number().int().nonnegative(),
});

const portableAssetEntrySchema: z.ZodType<PortableAssetEntry> = z.looseObject({
  kind: z.string().min(1).max(64),
  digest: z.string().min(1).max(256),
  format: z.string().min(1).max(64),
  bytes: z.number().int().nonnegative(),
  encoding: z.literal("base64"),
  data: z.string(),
});

const portableAssetIssueSchema: z.ZodType<PortableAssetIssue> = z.looseObject({
  kind: z.string().min(1).max(64),
  assetRef: z.string().min(1).max(256),
  elementId: z.string().max(256).optional(),
  label: z.string().max(256).optional(),
  reason: z.string().min(1).max(1000),
});

const portablePackageAssetsSchema: z.ZodType<PortablePackageAssets> = z.looseObject({
  embedded: z.array(portableAssetEntrySchema),
  unbundled: z.array(portableAssetIssueSchema),
});

export const portableNativePackageSchema = z.looseObject({
  format: z.string(),
  schemaVersion: z.number().int(),
  exportedAt: z.string().min(1).max(64),
  source: portablePackageSourceSchema,
  model: modelEnvelopeSchema,
  assets: portablePackageAssetsSchema,
  digest: z.string().min(1).max(256),
});

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i += 1) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out +=
      (B64_ALPHABET[(n >>> 18) & 63] ?? "") +
      (B64_ALPHABET[(n >>> 12) & 63] ?? "") +
      (B64_ALPHABET[(n >>> 6) & 63] ?? "") +
      (B64_ALPHABET[n & 63] ?? "");
  }
  const rem = len - i;
  if (rem === 1) {
    const n = (bytes[i] ?? 0) << 16;
    out += (B64_ALPHABET[(n >>> 18) & 63] ?? "") + (B64_ALPHABET[(n >>> 12) & 63] ?? "") + "==";
  } else if (rem === 2) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8);
    out +=
      (B64_ALPHABET[(n >>> 18) & 63] ?? "") +
      (B64_ALPHABET[(n >>> 12) & 63] ?? "") +
      (B64_ALPHABET[(n >>> 6) & 63] ?? "") +
      "=";
  }
  return out;
}

function decodeBase64(text: string): Uint8Array | null {
  const len = text.length;
  if (len === 0) return new Uint8Array(0);
  if (len % 4 !== 0) return null;
  let pad = 0;
  if (text.endsWith("==")) pad = 2;
  else if (text.endsWith("=")) pad = 1;
  const out = new Uint8Array((len / 4) * 3 - pad);
  let at = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = text.charCodeAt(i);
    const c1 = text.charCodeAt(i + 1);
    const c2 = text.charCodeAt(i + 2);
    const c3 = text.charCodeAt(i + 3);
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const isLast = i + 4 === len;
    const v2 = isLast && pad === 2 ? 0 : c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1;
    const v3 = isLast && pad >= 1 ? 0 : c3 < 128 ? (B64_LOOKUP[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[at++] = (n >>> 16) & 0xff;
    if (at < out.length) out[at++] = (n >>> 8) & 0xff;
    if (at < out.length) out[at++] = n & 0xff;
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStrongDigestAlgorithm(digest: string): boolean {
  const parsed = parseContentDigest(digest);
  return parsed !== null && (parsed.alg === "sha384" || parsed.alg === "sha512");
}

async function verifyStrongDigest(bytes: Uint8Array, digest: string): Promise<boolean> {
  const parsed = parseContentDigest(digest);
  if (!parsed || (parsed.alg !== "sha384" && parsed.alg !== "sha512")) return false;
  if (parsed.alg === "sha384") return sha384Digest(bytes) === digest;
  return matchesContentDigest(bytes, digest);
}

function dedupeIssues(issues: readonly PortableAssetIssue[]): readonly PortableAssetIssue[] {
  const seen = new Set<string>();
  const out: PortableAssetIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.kind}|${issue.assetRef}|${issue.elementId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

/**
 * Inspects a native model for referenced external or add-on assets that are
 * missing, unsupported, or stored outside `ModelState`.
 */
export function auditModelExternalAssets(
  model: ModelState,
  options: {
    readonly availableMeshDigests?: ReadonlySet<string>;
    readonly builtinMeshDigests?: ReadonlySet<string>;
    readonly isBuiltinMeshDigest?: (digest: string) => boolean;
    readonly availablePackIds?: ReadonlySet<string>;
  } = {},
): readonly PortableAssetIssue[] {
  const availableMesh = options.availableMeshDigests ?? new Set<string>();
  const builtinMesh = options.builtinMeshDigests ?? new Set<string>();
  const isBuiltin = (digest: string): boolean => builtinMesh.has(digest) || Boolean(options.isBuiltinMeshDigest?.(digest));
  const issues: PortableAssetIssue[] = [];
  const seenEvidence = new Set<string>();
  const seenLinks = new Set<string>();

  for (const el of elementValues(model.elements)) {
    const rawKind = String(storedField(el, "kind"));
    if (rawKind === MESH_FILE_KIND) {
      const info = storedFileInfoOf(el);
      if (!info) {
        issues.push({
          kind: "unsupported_asset_format",
          assetRef: el.id,
          elementId: el.id,
          reason: `Stored mesh record "${el.id}" uses an unsupported or unreadable asset format.`,
        });
      } else if (!availableMesh.has(info.digest) && !isBuiltin(info.digest)) {
        issues.push({
          kind: "missing_mesh_file",
          assetRef: info.digest,
          elementId: el.id,
          label: info.format,
          reason: `Mesh file ${info.digest} (${info.format}, ${info.bytes} bytes) is missing from the portable package; parts referencing it will not show stored mesh geometry until re-imported.`,
        });
      }
      continue;
    }

    if (el.kind === "drawing_underlay") {
      const hasVectors = underlayHasVectorSource(el);
      issues.push({
        kind: "unbundled_underlay",
        assetRef: el.source.ref || el.id,
        elementId: el.id,
        label: el.source.name,
        reason: hasVectors
          ? `External ${el.source.format.toUpperCase()} underlay "${el.source.name}" is not bundled in portable packages; its extracted vector linework was preserved.`
          : `External ${el.source.format.toUpperCase()} underlay "${el.source.name}" is not bundled in portable packages and must be re-uploaded on this instance if needed.`,
      });
    }

    if (el.kind === "space" && el.origin.kind === "from_linked_room") {
      if (!seenLinks.has(el.origin.linkId)) {
        seenLinks.add(el.origin.linkId);
        issues.push({
          kind: "unbundled_linked_model",
          assetRef: el.origin.linkId,
          elementId: el.id,
          reason: `Linked external model "${el.origin.linkId}" is not bundled in portable packages; native spaces remain editable.`,
        });
      }
    }

    for (const anchor of evidenceOfRecord(el)) {
      const key = `${anchor.assetRef}|${anchor.digest}`;
      if (seenEvidence.has(key)) continue;
      seenEvidence.add(key);
      issues.push({
        kind: "unbundled_evidence",
        assetRef: anchor.assetRef,
        elementId: el.id,
        label: anchor.assetRef,
        reason: `Pinned evidence document "${anchor.assetRef}" (${anchor.digest}) lives outside the model and is not bundled in portable packages.`,
      });
    }
  }

  if (options.availablePackIds) {
    for (const pin of model.settings.packs ?? []) {
      if (!options.availablePackIds.has(pin.id)) {
        issues.push({
          kind: "missing_addon_pack",
          assetRef: pin.id,
          label: `${pin.id}@${pin.version}`,
          reason: missingPinWords(pin),
        });
      }
    }
  }

  return dedupeIssues(issues);
}

/**
 * Builds a deterministic, integrity-protected versioned portable native model
 * package from one saved `ModelState` snapshot.
 *
 * Runs `independentFork` so private notes, element authorship revisions, and
 * unattended branch approval settings are stripped before leaving the source.
 */
export function createPortableNativePackage(input: CreatePortableNativePackageInput): PortableNativePackage {
  if (input.model.partialRead) throw new Error("A package needs the whole model, and this copy holds only part of it.");
  const sanitized = independentFork(input.model, PORTABLE_PACKAGE_MODEL_ID);
  const label = input.source.label?.trim().slice(0, 200);
  const branchName = input.source.scope === "branch" ? input.source.branchName?.trim().slice(0, 200) : undefined;
  const source: PortablePackageSource = {
    ...(label ? { label } : {}),
    scope: input.source.scope,
    ...(branchName ? { branchName } : {}),
    revision: input.source.revision,
  };

  const embeddedByDigest = new Map<string, PortableAssetEntry>();
  const extraIssues: PortableAssetIssue[] = [...(input.unbundled ?? [])];
  for (const file of input.meshFiles ?? []) {
    if (embeddedByDigest.has(file.digest)) continue;
    if (embeddedByDigest.size >= PORTABLE_PACKAGE_LIMITS.maxAssets) {
      extraIssues.push({
        kind: "missing_mesh_file",
        assetRef: file.digest,
        label: file.format,
        reason: `Mesh file ${file.digest} exceeded the maximum embedded asset count (${PORTABLE_PACKAGE_LIMITS.maxAssets}) and was not bundled.`,
      });
      continue;
    }
    if (file.bytes.byteLength > PORTABLE_PACKAGE_LIMITS.maxAssetBytes) {
      extraIssues.push({
        kind: "missing_mesh_file",
        assetRef: file.digest,
        label: file.format,
        reason: `Mesh file ${file.digest} (${file.bytes.byteLength} bytes) exceeds the portable asset limit and was not bundled.`,
      });
      continue;
    }
    if (sha384Digest(file.bytes) !== file.digest) {
      extraIssues.push({
        kind: "invalid_asset_payload",
        assetRef: file.digest,
        label: file.format,
        reason: `Mesh file ${file.digest} did not match its content digest on export and was omitted.`,
      });
      continue;
    }
    embeddedByDigest.set(file.digest, {
      kind: MESH_FILE_KIND,
      digest: file.digest,
      format: file.format,
      bytes: file.bytes.byteLength,
      encoding: "base64",
      data: encodeBase64(file.bytes),
    });
  }

  const embedded = [...embeddedByDigest.values()].sort((a, b) => (a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0));
  const availableMeshDigests = new Set(embedded.map((entry) => entry.digest));
  const audited = auditModelExternalAssets(sanitized, {
    availableMeshDigests,
    ...(input.builtinMeshDigests ? { builtinMeshDigests: input.builtinMeshDigests } : {}),
  });
  const unbundled = dedupeIssues([...extraIssues, ...audited]);

  const modelPayload: ModelState = {
    modelId: sanitized.modelId,
    revision: sanitized.revision,
    elements: sanitized.elements,
    connections: sanitized.connections,
    settings: { ...sanitized.settings, ...writeModelSettings(sanitized.settings) },
  };

  const payload: PortableNativePackagePayload = {
    format: PORTABLE_NATIVE_PACKAGE_FORMAT,
    schemaVersion: PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    source,
    model: modelPayload,
    assets: { embedded, unbundled },
  };
  const digest = sha384Digest(utf8Bytes(canonicalJson(payload)));
  return { ...payload, digest };
}

/**
 * Serializes a portable native package as UTF-8 JSON with a trailing newline.
 */
export function serializePortableNativePackage(pkg: PortableNativePackage): string {
  return `${JSON.stringify(pkg)}\n`;
}

/**
 * Parses, verifies, sanitizes, and audits a portable native model package from
 * untrusted external bytes or JSON text.
 */
export async function readPortableNativePackage(
  raw: string | Uint8Array,
  options: ReadPortableNativePackageOptions = {},
): Promise<PortablePackageReadResult> {
  const maxBytes = options.maxBytes ?? PORTABLE_PACKAGE_LIMITS.maxPackageBytes;
  const byteLength = typeof raw === "string" ? utf8Bytes(raw).byteLength : raw.byteLength;
  if (byteLength === 0) {
    return { ok: false, code: "invalid_json", error: "The uploaded package file is empty." };
  }
  if (byteLength > maxBytes) {
    return {
      ok: false,
      code: "too_large",
      error: `This portable package is larger than the ${Math.round(maxBytes / (1024 * 1024))} MiB import limit.`,
    };
  }

  let parsedJson: unknown;
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw);
    parsedJson = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, code: "invalid_json", error: "This file is not valid UTF-8 JSON for a MutinyBIM portable package." };
  }
  if (!isPlainObject(parsedJson)) {
    return { ok: false, code: "invalid_envelope", error: "This file is not a MutinyBIM portable package object." };
  }

  const strippedForeignFields = Object.keys(parsedJson)
    .filter((key) => FORBIDDEN_PORTABLE_TOP_LEVEL_KEYS.has(key))
    .sort();

  const format = parsedJson.format;
  if (typeof format !== "string") {
    return { ok: false, code: "invalid_envelope", error: "This file is missing a MutinyBIM portable package format header." };
  }
  if (format !== PORTABLE_NATIVE_PACKAGE_FORMAT) {
    return {
      ok: false,
      code: "unsupported_format",
      error: `Unsupported portable package format "${format}". Expected "${PORTABLE_NATIVE_PACKAGE_FORMAT}".`,
    };
  }

  const schemaVersion = parsedJson.schemaVersion;
  if (schemaVersion !== PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION) {
    return {
      ok: false,
      code: "unsupported_version",
      error: `Unsupported portable package schema version "${String(schemaVersion)}". This instance supports schema version ${PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION}.`,
    };
  }

  const envelope = portableNativePackageSchema.safeParse(parsedJson);
  if (!envelope.success) {
    const field = envelope.error.issues[0]?.path.join(".") || "package envelope";
    return {
      ok: false,
      code: "invalid_envelope",
      error: `This portable package is malformed (${field}).`,
    };
  }

  const pkgData = envelope.data;
  if (!isStrongDigestAlgorithm(pkgData.digest)) {
    return {
      ok: false,
      code: "unsupported_digest",
      error: "This portable package must use a SHA-384 or SHA-512 integrity digest.",
    };
  }

  // Verify the integrity digest strictly over the 6 canonical payload fields
  // (excluding any injected foreign top-level keys such as accounts or grants).
  const canonicalPayload = {
    format: parsedJson.format,
    schemaVersion: parsedJson.schemaVersion,
    exportedAt: parsedJson.exportedAt,
    source: parsedJson.source,
    model: parsedJson.model,
    assets: parsedJson.assets,
  };
  let canonicalBytes: Uint8Array;
  try {
    canonicalBytes = utf8Bytes(canonicalJson(canonicalPayload));
  } catch {
    return { ok: false, code: "invalid_envelope", error: "This portable package contains values that cannot be canonicalized." };
  }
  if (!await verifyStrongDigest(canonicalBytes, pkgData.digest)) {
    return {
      ok: false,
      code: "digest_mismatch",
      error: "Portable package integrity check failed: the file contents do not match its digest.",
    };
  }

  let settings: ModelState["settings"];
  try {
    const rawModelObj = isPlainObject(parsedJson.model) ? parsedJson.model : null;
    settings = readModelSettings(rawModelObj?.settings);
  } catch (err) {
    return {
      ok: false,
      code: "invalid_model",
      error: `This portable package has invalid model settings (${err instanceof Error ? err.message : String(err)}).`,
    };
  }

  if (pkgData.model.partialRead) {
    return { ok: false, code: "invalid_model", error: "This portable package holds only part of a model. Export it again from the whole model." };
  }

  const rawModel: ModelState = { ...pkgData.model, settings };
  const elementsTotal = elementCount(rawModel.elements);
  if (elementsTotal > PORTABLE_PACKAGE_LIMITS.maxElements || rawModel.connections.length > PORTABLE_PACKAGE_LIMITS.maxConnections) {
    return {
      ok: false,
      code: "model_too_large",
      error: `This portable package exceeds the import size limit (${PORTABLE_PACKAGE_LIMITS.maxElements.toLocaleString("en-US")} elements and ${PORTABLE_PACKAGE_LIMITS.maxConnections.toLocaleString("en-US")} connections).`,
    };
  }

  // Defense in depth: re-sanitize on destination import so revision is 0,
  // private notes & authoredRev are stripped, and unattended branch approvals reset.
  const sanitizedModel = independentFork(rawModel, PORTABLE_PACKAGE_MODEL_ID);

  const embeddedAssets: DecodedPortableAsset[] = [];
  const assetIssues: PortableAssetIssue[] = [...pkgData.assets.unbundled];
  const validEmbeddedDigests = new Set<string>();

  const entries = pkgData.assets.embedded;
  if (entries.length > PORTABLE_PACKAGE_LIMITS.maxAssets) {
    assetIssues.push({
      kind: "unsupported_asset_format",
      assetRef: "assets.embedded",
      reason: `Package lists ${entries.length} embedded assets; only the first ${PORTABLE_PACKAGE_LIMITS.maxAssets} were inspected.`,
    });
  }

  for (const entry of entries.slice(0, PORTABLE_PACKAGE_LIMITS.maxAssets)) {
    if (entry.kind !== MESH_FILE_KIND || !SUPPORTED_PORTABLE_ASSET_FORMATS.has(entry.format)) {
      assetIssues.push({
        kind: "unsupported_asset_format",
        assetRef: entry.digest,
        label: `${entry.kind}/${entry.format}`,
        reason: `Embedded asset ${entry.digest} uses unsupported type "${entry.kind}" / format "${entry.format}" and was not restored.`,
      });
      continue;
    }
    if (!isStrongDigestAlgorithm(entry.digest)) {
      assetIssues.push({
        kind: "invalid_asset_payload",
        assetRef: entry.digest,
        label: entry.format,
        reason: `Embedded asset ${entry.digest} does not use an approved SHA-384 or SHA-512 digest and was skipped.`,
      });
      continue;
    }
    if (entry.bytes > PORTABLE_PACKAGE_LIMITS.maxAssetBytes) {
      assetIssues.push({
        kind: "invalid_asset_payload",
        assetRef: entry.digest,
        label: entry.format,
        reason: `Embedded asset ${entry.digest} (${entry.bytes} bytes) exceeds the maximum supported asset size and was skipped.`,
      });
      continue;
    }
    const decoded = decodeBase64(entry.data);
    if (!decoded || decoded.byteLength !== entry.bytes) {
      assetIssues.push({
        kind: "invalid_asset_payload",
        assetRef: entry.digest,
        label: entry.format,
        reason: `Embedded asset ${entry.digest} could not be decoded cleanly and was skipped.`,
      });
      continue;
    }
    if (!await verifyStrongDigest(decoded, entry.digest)) {
      assetIssues.push({
        kind: "invalid_asset_payload",
        assetRef: entry.digest,
        label: entry.format,
        reason: `Embedded asset ${entry.digest} failed its content digest check and was skipped.`,
      });
      continue;
    }

    const validationError = await validateEmbeddedAssetPayload(entry.format, entry.digest, decoded);
    if (validationError !== null) {
      assetIssues.push({
        kind: "invalid_asset_payload",
        assetRef: entry.digest,
        label: entry.format,
        reason: `Embedded ${entry.format} asset ${entry.digest} is invalid (${validationError}) and was skipped.`,
      });
      continue;
    }

    if (!validEmbeddedDigests.has(entry.digest)) {
      validEmbeddedDigests.add(entry.digest);
      embeddedAssets.push({
        kind: MESH_FILE_KIND,
        digest: entry.digest,
        format: entry.format,
        bytes: decoded,
      });
    }
  }

  const auditedIssues = auditModelExternalAssets(sanitizedModel, {
    availableMeshDigests: validEmbeddedDigests,
    ...(options.builtinMeshDigests ? { builtinMeshDigests: options.builtinMeshDigests } : {}),
    ...(options.isBuiltinMeshDigest ? { isBuiltinMeshDigest: options.isBuiltinMeshDigest } : {}),
    ...(options.availablePackIds ? { availablePackIds: options.availablePackIds } : {}),
  });

  const cleanSource: PortablePackageSource = {
    ...(pkgData.source.label?.trim() ? { label: pkgData.source.label.trim().slice(0, 200) } : {}),
    scope: pkgData.source.scope,
    ...(pkgData.source.scope === "branch" && pkgData.source.branchName?.trim()
      ? { branchName: pkgData.source.branchName.trim().slice(0, 200) }
      : {}),
    revision: pkgData.source.revision,
  };

  const pkg: PortableNativePackage = {
    format: PORTABLE_NATIVE_PACKAGE_FORMAT,
    schemaVersion: PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION,
    exportedAt: pkgData.exportedAt,
    source: cleanSource,
    model: sanitizedModel,
    assets: pkgData.assets,
    digest: pkgData.digest,
  };

  return {
    ok: true,
    pkg,
    model: sanitizedModel,
    source: cleanSource,
    embeddedAssets,
    issues: dedupeIssues([...assetIssues, ...auditedIssues]),
    strippedForeignFields,
  };
}

async function validateEmbeddedAssetPayload(format: string, digest: string, bytes: Uint8Array): Promise<string | null> {
  if (format === MESH_FILE_FORMAT) {
    const read = decodeMeshFile(bytes);
    return typeof read === "string" ? read : null;
  }
  if (format === SKIN_FILE_FORMAT) {
    if (!isSkinFile(bytes)) return "header is not a skin file";
    const read = readSkinFile(digest, bytes, await skinPictureDigests(bytes));
    return typeof read === "string" ? read : null;
  }
  if (format === VISUAL_FILE_FORMAT) {
    if (!isVisualFile(bytes)) return "header is not a GLB visual file";
    const read = readVisualFile(digest, bytes);
    return typeof read === "string" ? read : null;
  }
  return `unsupported format "${format}"`;
}
