// SPDX-License-Identifier: Apache-2.0
/**
 * Web-layer helpers for versioned portable native model export & restore (#1000).
 *
 * Uses the canonical kernel primitive (`@permitzip/bim-kernel` `createPortableNativePackage` /
 * `readPortableNativePackage`) so hosted and self-hosted MutinyBIM instances share one
 * versioned format, integrity policy, sanitization rule, and asset report.
 */
import type { IncomingMessage } from "node:http";
import type { DecodedPortableAsset, ModelState, PortableAssetIssue, PortablePackageScope, SavedVersion } from "@permitzip/bim-kernel";
import type { ModelContent } from "./model-content";
import { keepMeshFile } from "./model-mesh-files";
import { HOST_STARTER_ADDONS } from "./models";

export interface PortableExportBranchTarget {
  readonly branchId: string;
  readonly modelId: string;
  readonly name: string;
  readonly state: string;
  readonly headRevision: number;
  readonly baseRevision: number;
  readonly parentBranchId: string | null;
}

export interface PortableExportTargets {
  readonly mainRevision: number;
  readonly savedVersions: readonly SavedVersion[];
  readonly branches: readonly PortableExportBranchTarget[];
}

export interface PortableRevisionRead {
  readonly scope: PortablePackageScope;
  readonly branchName?: string;
  readonly revision: number;
  readonly model: ModelState;
}

export type PortableRevisionReadOutcome =
  | PortableRevisionRead
  | "not_found"
  | "revision_unavailable"
  | "history_unavailable";

export class BodyTooLargeError extends Error {
  constructor(readonly limitBytes: number) {
    super(`The uploaded package exceeds the ${Math.round(limitBytes / (1024 * 1024))} MiB limit.`);
    this.name = "BodyTooLargeError";
  }
}

/** Reads raw request bytes while enforcing `limit` before buffering unbounded payloads. */
export async function readBodyBytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > limit) throw new BodyTooLargeError(limit);
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export interface MultipartFilePart {
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Buffer;
}

export interface ParsedMultipartForm {
  readonly fields: ReadonlyMap<string, string>;
  readonly files: ReadonlyMap<string, MultipartFilePart>;
}

const MAX_MULTIPART_PARTS = 32;

function extractBoundary(contentType: string): string | null {
  const match = contentType.match(/;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = (match?.[1] ?? match?.[2] ?? "").trim();
  if (!boundary || boundary.length > 128) return null;
  return boundary;
}

function parseDisposition(header: string): { readonly name: string; readonly filename?: string } | null {
  const nameMatch = header.match(/;\s*name="([^"]+)"/i);
  if (!nameMatch?.[1]) return null;
  const filenameMatch = header.match(/;\s*filename="([^"]*)"/i);
  return {
    name: nameMatch[1],
    ...(filenameMatch ? { filename: filenameMatch[1] } : {}),
  };
}

/**
 * Bounded, binary-safe RFC 7578 `multipart/form-data` parser for browser file
 * uploads without third-party dependencies.
 */
export function parseMultipartForm(contentType: string, body: Buffer): ParsedMultipartForm | null {
  const boundary = extractBoundary(contentType);
  if (!boundary) return null;
  const delimiter = Buffer.from(`--${boundary}`);
  const headerSeparator = Buffer.from("\r\n\r\n");

  const fields = new Map<string, string>();
  const files = new Map<string, MultipartFilePart>();

  let pos = body.indexOf(delimiter);
  if (pos === -1) return null;
  let parts = 0;

  while (pos !== -1) {
    pos += delimiter.length;
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break; // closing `--`
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) pos += 2;
    else if (body[pos] === 0x0a) pos += 1;
    else return null;

    const next = body.indexOf(delimiter, pos);
    if (next === -1) return null;
    if (++parts > MAX_MULTIPART_PARTS) return null;

    let partEnd = next;
    if (partEnd >= 2 && body[partEnd - 2] === 0x0d && body[partEnd - 1] === 0x0a) partEnd -= 2;
    else if (partEnd >= 1 && body[partEnd - 1] === 0x0a) partEnd -= 1;

    const headerEnd = body.indexOf(headerSeparator, pos);
    if (headerEnd === -1 || headerEnd > partEnd) return null;

    const headerText = body.subarray(pos, headerEnd).toString("utf8");
    const payload = body.subarray(headerEnd + headerSeparator.length, partEnd);

    let disposition = "";
    let partContentType = "application/octet-stream";
    for (const line of headerText.split(/\r?\n/)) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const val = line.slice(colon + 1).trim();
      if (key === "content-disposition") disposition = val;
      else if (key === "content-type") partContentType = val;
    }

    const parsed = parseDisposition(disposition);
    if (parsed) {
      if (parsed.filename !== undefined) {
        files.set(parsed.name, { filename: parsed.filename, contentType: partContentType, bytes: payload });
      } else {
        fields.set(parsed.name, payload.toString("utf8"));
      }
    }

    pos = next;
  }

  return { fields, files };
}

function slugPart(raw: string, fallback: string, maxLen: number): string {
  const cleaned = raw
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, maxLen);
  return cleaned || fallback;
}

/** Deterministic, safe download filename for a portable native package. */
export function portablePackageFilename(
  modelName: string,
  scope: PortablePackageScope,
  branchName: string | undefined,
  revision: number,
): string {
  const base = slugPart(modelName, "model", 60);
  const scopeSlug = scope === "branch" ? `branch-${slugPart(branchName ?? "branch", "branch", 40)}` : "main";
  return `${base}-${scopeSlug}-r${revision}.mutinybim.json`;
}

/** Built-in add-on pack IDs installed on this web host. */
export function webAvailablePackIds(): ReadonlySet<string> {
  return new Set(HOST_STARTER_ADDONS.map((addon) => addon.id));
}

/**
 * Restores validated embedded native assets into destination model storage,
 * reporting any unavailable storage or quota failures instead of dropping them.
 */
export async function restorePortableAssets(
  content: ModelContent | undefined,
  actorId: string,
  modelId: string,
  embeddedAssets: readonly DecodedPortableAsset[],
  existingIssues: readonly PortableAssetIssue[],
): Promise<{ readonly restoredCount: number; readonly issues: readonly PortableAssetIssue[] }> {
  if (embeddedAssets.length === 0) return { restoredCount: 0, issues: existingIssues };
  const issues: PortableAssetIssue[] = [...existingIssues];
  if (!content) {
    for (const asset of embeddedAssets) {
      issues.push({
        kind: "asset_storage_unavailable",
        assetRef: asset.digest,
        label: asset.format,
        reason: `Embedded ${asset.format} asset ${asset.digest} could not be stored because native asset storage is disabled on this instance.`,
      });
    }
    return { restoredCount: 0, issues };
  }

  let restoredCount = 0;
  for (const asset of embeddedAssets) {
    try {
      const kept = await keepMeshFile(content, actorId, modelId, asset.digest, asset.bytes);
      if (kept === "kept") {
        restoredCount += 1;
      } else if (kept === "full") {
        issues.push({
          kind: "asset_storage_full",
          assetRef: asset.digest,
          label: asset.format,
          reason: `Embedded ${asset.format} asset ${asset.digest} (${asset.bytes.byteLength} bytes) did not fit in available storage and was not stored.`,
        });
      } else {
        issues.push({
          kind: "asset_storage_unavailable",
          assetRef: asset.digest,
          label: asset.format,
          reason: `Embedded ${asset.format} asset ${asset.digest} could not be stored (${kept}).`,
        });
      }
    } catch (err) {
      issues.push({
        kind: "invalid_asset_payload",
        assetRef: asset.digest,
        label: asset.format,
        reason: `Embedded ${asset.format} asset ${asset.digest} could not be stored (${err instanceof Error ? err.message : String(err)}).`,
      });
    }
  }
  return { restoredCount, issues };
}
