// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { issueManifestSchema, matchesIssuedFile } from "./issue-manifest";
import { MODEL_FILE_ID, type ModelFile } from "./model-files";

/**
 * Authenticated, recipient-specific HTTPS grants for one immutable issued
 * sheet PDF (#3237). Each grant is bound to an exact stored file, SHA-256
 * digest, model revision and linked source revisions, carries an expiry date
 * and can be revoked immediately. It never grants access to the model, its
 * history, other files, other exports or non-visible geometry.
 *
 * Only the SHA-256 digest of the link token is persisted (`token_hash`).
 */
export const SQLITE_ISSUED_SHEET_SHARES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS issued_sheet_shares (
    id TEXT PRIMARY KEY,
    model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES model_files(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL,
    file_name TEXT NOT NULL,
    sheet_number TEXT,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    model_revision INTEGER NOT NULL CHECK (model_revision >= 0),
    linked_source_revisions TEXT NOT NULL DEFAULT '[]',
    recipient_email TEXT NOT NULL CHECK (recipient_email = lower(recipient_email)),
    token_hash TEXT NOT NULL UNIQUE,
    granted_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    revoked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    CHECK (expires_at > created_at)
  );
  CREATE INDEX IF NOT EXISTS issued_sheet_shares_model ON issued_sheet_shares(model_id, created_at);
  CREATE INDEX IF NOT EXISTS issued_sheet_shares_file ON issued_sheet_shares(file_id, created_at);
  CREATE INDEX IF NOT EXISTS issued_sheet_shares_recipient ON issued_sheet_shares(recipient_email, expires_at) WHERE revoked_at IS NULL;
`;

export const DEFAULT_ISSUED_SHEET_SHARE_DAYS = 14;
export const MAX_ISSUED_SHEET_SHARE_DAYS = 365;
export const MIN_ISSUED_SHEET_SHARE_MS = 60_000;
export const MAX_ACTIVE_ISSUED_SHEET_SHARES_PER_MODEL = 200;
export const ISSUED_SHEET_TOKEN = /^[A-Za-z0-9_-]{20,80}$/;
export const MAX_INTEGRITY_BUFFER_BYTES = 50 * 1024 * 1024;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const linkedSourceRevisionSchema = z.object({
  id: z.string().trim().min(1).max(200),
  revision: z.union([z.number().int().nonnegative(), z.string().trim().min(1).max(120)]).nullable().optional(),
  versionId: z.string().trim().min(1).max(200).nullable().optional(),
  file: z.string().trim().min(1).max(300).nullable().optional(),
  sha256: z.string().trim().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
  views: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
});

export type LinkedSourceRevision = z.infer<typeof linkedSourceRevisionSchema>;

export const linkedSourceRevisionsSchema = z.array(linkedSourceRevisionSchema).max(64);

export interface IssuedSheetShare {
  readonly id: string;
  readonly model_id: string;
  readonly file_id: string;
  /** Stored object key of the exact immutable PDF bound to this grant. Never exposed to recipients. */
  readonly storage_key: string;
  readonly file_name: string;
  readonly sheet_number: string | null;
  readonly sha256: string;
  readonly size_bytes: number;
  readonly model_revision: number;
  readonly linked_source_revisions: readonly LinkedSourceRevision[];
  readonly recipient_email: string;
  readonly granted_by: string;
  readonly granted_by_name: string | null;
  readonly created_at: string;
  readonly expires_at: string;
  readonly revoked_at: string | null;
  readonly revoked_by: string | null;
}

export type IssuedSheetShareStatus = "active" | "expired" | "revoked";

/** What model owners and editors see when listing grants for their model. Never includes token_hash or storage_key. */
export interface IssuedSheetShareManagementView {
  readonly id: string;
  readonly modelId: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly sheetNumber: string | null;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly modelRevision: number;
  readonly linkedSourceRevisions: readonly LinkedSourceRevision[];
  readonly recipientEmail: string;
  readonly grantedBy: string;
  readonly grantedByName: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly revokedBy: string | null;
  readonly status: IssuedSheetShareStatus;
}

/** What the designated authenticated recipient sees. Never includes model_id, storage_key, or internal user IDs. */
export interface IssuedSheetShareRecipientView {
  readonly id: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly sheetNumber: string | null;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly modelRevision: number;
  readonly linkedSourceRevisions: readonly LinkedSourceRevision[];
  readonly recipientEmail: string;
  readonly grantedByName: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface NewIssuedSheetShare {
  readonly id: string;
  readonly modelId: string;
  readonly fileId: string;
  readonly storageKey: string;
  readonly fileName: string;
  readonly sheetNumber: string | null;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly modelRevision: number;
  readonly linkedSourceRevisions: readonly LinkedSourceRevision[];
  readonly recipientEmail: string;
  readonly tokenHash: string;
  readonly grantedBy: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export type CreateIssuedSheetShareResult = "saved" | "forbidden" | "no_file" | "limit";
export type RevokeIssuedSheetShareResult = "revoked" | "already_revoked" | "not_found" | "forbidden";

export interface IssuedSheetShares {
  /** Persists a grant only if grantedBy currently has owner or edit access to modelId and fileId belongs to modelId. */
  create(input: NewIssuedSheetShare): Promise<CreateIssuedSheetShareResult>;
  /** Lists grants for a model (newest first), optionally filtered by fileId. */
  ofModel(modelId: string, fileId?: string | null): Promise<readonly IssuedSheetShare[]>;
  /** Looks up one grant by its ID. */
  byId(id: string): Promise<IssuedSheetShare | null>;
  /** Looks up one grant by the SHA-256 digest of its link token. */
  byTokenHash(tokenHash: string): Promise<IssuedSheetShare | null>;
  /** Revokes a grant immediately if actorId currently has owner or edit access to modelId. */
  revoke(id: string, modelId: string, actorId: string): Promise<RevokeIssuedSheetShareResult>;
}

export function normalizeShareEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidShareEmail(email: string): boolean {
  const normalized = normalizeShareEmail(email);
  return normalized.length <= 254 && EMAIL_SHAPE.test(normalized);
}

export function issuedSheetShareStatus(share: Pick<IssuedSheetShare, "expires_at" | "revoked_at">, nowMs = Date.now()): IssuedSheetShareStatus {
  if (share.revoked_at !== null) return "revoked";
  const exp = Date.parse(share.expires_at);
  if (!Number.isFinite(exp) || exp <= nowMs) return "expired";
  return "active";
}

export function toManagementView(share: IssuedSheetShare, nowMs = Date.now()): IssuedSheetShareManagementView {
  return {
    id: share.id,
    modelId: share.model_id,
    fileId: share.file_id,
    fileName: share.file_name,
    sheetNumber: share.sheet_number,
    sha256: share.sha256,
    sizeBytes: share.size_bytes,
    modelRevision: share.model_revision,
    linkedSourceRevisions: share.linked_source_revisions,
    recipientEmail: share.recipient_email,
    grantedBy: share.granted_by,
    grantedByName: share.granted_by_name,
    createdAt: share.created_at,
    expiresAt: share.expires_at,
    revokedAt: share.revoked_at,
    revokedBy: share.revoked_by,
    status: issuedSheetShareStatus(share, nowMs),
  };
}

export function toRecipientView(share: IssuedSheetShare): IssuedSheetShareRecipientView {
  return {
    id: share.id,
    fileId: share.file_id,
    fileName: share.file_name,
    sheetNumber: share.sheet_number,
    sha256: share.sha256,
    sizeBytes: share.size_bytes,
    modelRevision: share.model_revision,
    linkedSourceRevisions: share.linked_source_revisions,
    recipientEmail: share.recipient_email,
    grantedByName: share.granted_by_name,
    createdAt: share.created_at,
    expiresAt: share.expires_at,
  };
}

/**
 * Only immutable issued PDF artifacts with a recorded model revision are
 * eligible for external recipient-specific sharing. Working prints, review
 * PDFs and 3D/IFC/render exports are refused.
 */
export function isShareableIssuedFile(file: Pick<ModelFile, "kind" | "content_type" | "revision">): boolean {
  return (file.kind === "issued_set" || file.kind === "issued_sheet")
    && file.content_type === "application/pdf"
    && file.revision !== null
    && Number.isSafeInteger(file.revision)
    && file.revision >= 0;
}

/** Safe attachment filename built only from the issued sheet metadata (never the private model name). */
export function issuedSheetDownloadName(share: Pick<IssuedSheetShare, "file_name" | "sheet_number" | "model_revision">): string {
  const part = (value: string) => value.normalize("NFKD").replace(/[^A-Za-z0-9._ -]/g, "").trim().replace(/\s+/g, "-").replace(/^[.-]+/, "").slice(0, 60);
  const rawName = share.file_name.toLowerCase().endsWith(".pdf") ? share.file_name.slice(0, -4) : share.file_name;
  const stem = [part(rawName), share.sheet_number ? part(share.sheet_number) : "", `rev${share.model_revision}`].filter(Boolean).join("-") || "issued-sheet";
  return `${stem}.pdf`;
}

export const createIssuedSheetShareBodySchema = z.strictObject({
  fileId: z.string().regex(MODEL_FILE_ID, "Choose a valid stored file id."),
  recipientEmail: z.string().trim().min(3).max(254),
  expiresAt: z.string().trim().min(1).max(64).optional(),
  expiresInDays: z.number().int().min(1).max(MAX_ISSUED_SHEET_SHARE_DAYS).optional(),
  sheetNumber: z.string().trim().min(1).max(60).optional(),
  wholeSet: z.boolean().optional(),
});

/** Resolves and validates the requested expiry timestamp against server time. */
export function resolveShareExpiry(input: { readonly expiresAt?: string | undefined; readonly expiresInDays?: number | undefined }, nowMs = Date.now()): { readonly ok: true; readonly expiresAt: string } | { readonly ok: false; readonly error: string } {
  const maxMs = nowMs + MAX_ISSUED_SHEET_SHARE_DAYS * 86_400_000;
  if (input.expiresAt !== undefined) {
    const parsed = Date.parse(input.expiresAt);
    if (!Number.isFinite(parsed)) return { ok: false, error: "Enter a valid ISO-8601 expiry date." };
    if (parsed < nowMs + MIN_ISSUED_SHEET_SHARE_MS) return { ok: false, error: "The expiry date must be at least one minute in the future." };
    if (parsed > maxMs) return { ok: false, error: `Expiry dates cannot be more than ${MAX_ISSUED_SHEET_SHARE_DAYS} days from now.` };
    return { ok: true, expiresAt: new Date(parsed).toISOString() };
  }
  const days = input.expiresInDays ?? DEFAULT_ISSUED_SHEET_SHARE_DAYS;
  if (!Number.isSafeInteger(days) || days < 1 || days > MAX_ISSUED_SHEET_SHARE_DAYS) {
    return { ok: false, error: `Choose an expiry between 1 and ${MAX_ISSUED_SHEET_SHARE_DAYS} days.` };
  }
  return { ok: true, expiresAt: new Date(nowMs + days * 86_400_000).toISOString() };
}

const manifestSheetFileSchema = z.object({
  sheetId: z.string().min(1).optional(),
  number: z.string().trim().min(1).max(60),
  file: z.string().trim().min(1).max(200),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const manifestReferenceSchema = z.object({
  id: z.string().trim().min(1).max(200),
  revision: z.union([z.number().int().nonnegative(), z.string().trim().min(1).max(120)]).nullable().optional(),
  versionId: z.string().trim().min(1).max(200).nullable().optional(),
  file: z.string().trim().min(1).max(300).nullable().optional(),
  sha256: z.string().trim().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
  views: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
});

// A drawing set records references across every sheet. Read its page-to-view
// mapping only for an individual link, leaving the Files manifest contract intact.
const issuedViewMap = z.object({
  sheets: z.array(z.object({ views: z.array(z.string().trim().min(1)) })),
});

const fullIssuedManifestSchema = issueManifestSchema.extend({
  references: z.array(manifestReferenceSchema).max(64).optional(),
  linkedSourceRevisions: z.array(manifestReferenceSchema).max(64).optional(),
  sheetFiles: z.array(manifestSheetFileSchema).max(500).optional(),
});

export interface VerifiedIssuedArtifactBinding {
  readonly storageKey: string;
  readonly sha256: string;
  readonly sheetNumber: string | null;
  readonly linkedSourceRevisions: readonly LinkedSourceRevision[];
}

function normalizeLinkedReferences(list: readonly z.infer<typeof manifestReferenceSchema>[]): LinkedSourceRevision[] {
  const deduped = new Map<string, LinkedSourceRevision>();
  for (const ref of list) {
    const entry: LinkedSourceRevision = {
      id: ref.id,
      ...(ref.revision !== undefined ? { revision: ref.revision } : {}),
      ...(ref.versionId !== undefined ? { versionId: ref.versionId } : {}),
      ...(ref.file !== undefined ? { file: ref.file } : {}),
      ...(ref.sha256 !== undefined ? { sha256: ref.sha256 } : {}),
      ...(ref.views !== undefined ? { views: [...ref.views].sort() } : {}),
    };
    deduped.set(ref.id, entry);
  }
  return [...deduped.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Verifies an issued artifact's stored manifest (when present) and derives the
 * exact immutable storage key, SHA-256, sheet number, and linked source
 * revisions server-side. Never trusts client assertions.
 */
export function resolveIssuedArtifactBinding(
  file: ModelFile,
  manifestBytes: Uint8Array | null,
  requestedSheetNumber?: string | null,
  wholeSet = false,
): { readonly ok: true; readonly binding: VerifiedIssuedArtifactBinding } | { readonly ok: false; readonly status: number; readonly error: string } {
  if (!isShareableIssuedFile(file)) {
    return { ok: false, status: 400, error: "Only immutable issued sheet PDFs can be shared through recipient links." };
  }
  const sheetRequested = requestedSheetNumber?.trim() || null;
  if (sheetRequested && wholeSet) {
    return { ok: false, status: 400, error: "Choose one sheet or the entire issued set." };
  }
  if (file.kind === "issued_sheet") {
    if (sheetRequested || wholeSet) return { ok: false, status: 400, error: "An individual issued PDF already contains one sheet." };
    return { ok: true, binding: { storageKey: file.storage_key, sha256: file.sha256, sheetNumber: null, linkedSourceRevisions: [] } };
  }
  const issueId = /\/issues\/([^/]+)\/[^/]+\.pdf$/.exec(file.storage_key)?.[1];
  if (!manifestBytes || !issueId) {
    return { ok: false, status: 409, error: "This issued set needs a verified issue manifest before sharing." };
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    return { ok: false, status: 409, error: "The stored issue manifest could not be verified." };
  }
  const parsed = fullIssuedManifestSchema.safeParse(parsedRaw);
  if (!parsed.success) {
    return { ok: false, status: 409, error: "The stored issue manifest does not match a verified issued drawing set." };
  }
  const manifest = parsed.data;
  if (!matchesIssuedFile(manifest, file, issueId)) {
    return { ok: false, status: 409, error: "The stored issue manifest does not match this model revision and file digest." };
  }
  if (manifest.sheets.length > 1 && !sheetRequested && !wholeSet) {
    return { ok: false, status: 400, error: "Enter a sheet number or explicitly select the entire issued set." };
  }
  const rawRefs = [...(manifest.references ?? []), ...(manifest.linkedSourceRevisions ?? [])];
  const unavailable = { ok: false, status: 409, error: "The issue does not identify linked versions for this selection." } as const;
  const scoped: z.infer<typeof manifestReferenceSchema>[] = [];
  if (sheetRequested && manifest.sheets.length > 1 && rawRefs.length) {
    const index = manifest.sheets.findIndex(sheet => sheet.number === sheetRequested);
    if (index < 0) return { ok: false, status: 400, error: 'Sheet "' + sheetRequested + '" is not in this issued set.' };
    const map = issuedViewMap.safeParse(parsedRaw);
    if (!map.success) return unavailable;
    const selected = new Set(map.data.sheets[index]?.views);
    const others = new Set(map.data.sheets.flatMap((sheet, i) => i === index ? [] : sheet.views));
    for (const ref of rawRefs) {
      if (!ref.views?.length || ref.views.some(view => !selected.has(view) && !others.has(view))) return unavailable;
      const views = ref.views.filter(view => selected.has(view));
      if (views.some(view => others.has(view))) return unavailable;
      if (views.length) scoped.push({ ...ref, views });
    }
  } else {
    scoped.push(...rawRefs);
  }
  const linkedSourceRevisions = normalizeLinkedReferences(scoped);
  if (linkedSourceRevisions.length !== scoped.length ||
      linkedSourceRevisions.some(ref => ref.revision == null && !ref.versionId && !ref.sha256)) return unavailable;
  const issueDir = file.storage_key.slice(0, file.storage_key.lastIndexOf("/"));

  if (sheetRequested) {
    const hasSheet = manifest.sheets.some((s) => s.number === sheetRequested);
    if (!hasSheet) {
      return { ok: false, status: 400, error: `Sheet "${sheetRequested}" is not in this issued set.` };
    }
    const matches = manifest.sheetFiles?.filter((sf) => sf.number === sheetRequested) ?? [];
    if (matches.length > 1) return { ok: false, status: 409, error: "The issue lists more than one PDF for that sheet." };
    const perSheet = matches[0];
    if (perSheet) {
      if (!/^sheets\/[^/\\]+\.pdf$/.test(perSheet.file)
        || manifest.sheetFiles?.some((other) => other.number !== sheetRequested && other.file === perSheet.file)
        || (manifest.sheets.length > 1 && perSheet.sha256 === manifest.pdfSha256)) {
        return { ok: false, status: 409, error: "The stored per-sheet path in the issue manifest is invalid." };
      }
      return {
        ok: true,
        binding: {
          storageKey: `${issueDir}/${perSheet.file}`,
          sha256: perSheet.sha256,
          sheetNumber: perSheet.number,
          linkedSourceRevisions,
        },
      };
    }
    if (manifest.sheets.length > 1) {
      return { ok: false, status: 409, error: `Sheet "${sheetRequested}" does not have an individual PDF in this multi-sheet set. Issue that sheet individually or share the full issued set.` };
    }
    return {
      ok: true,
      binding: {
        storageKey: file.storage_key,
        sha256: file.sha256,
        sheetNumber: sheetRequested,
        linkedSourceRevisions,
      },
    };
  }

  return {
    ok: true,
    binding: {
      storageKey: file.storage_key,
      sha256: file.sha256,
      sheetNumber: manifest.sheets.length === 1 ? (manifest.sheets[0]?.number ?? null) : null,
      linkedSourceRevisions,
    },
  };
}

/** Computes SHA-256 hex digest of raw bytes. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function text(r: Record<string, unknown>, key: string): string {
  const v = r[key];
  if (typeof v !== "string") throw new Error(`Invalid issued sheet share field ${key}`);
  return v;
}

function nullableText(r: Record<string, unknown>, key: string): string | null {
  const v = r[key];
  return typeof v === "string" ? v : null;
}

function whole(r: Record<string, unknown>, key: string): number {
  const v = typeof r[key] === "bigint" || typeof r[key] === "string" ? Number(r[key]) : r[key];
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new Error(`Invalid issued sheet share field ${key}`);
  return v;
}

function parseLinkedRevisions(raw: unknown): readonly LinkedSourceRevision[] {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); }
    catch { return []; }
  }
  const parsed = linkedSourceRevisionsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export function issuedSheetShareRow(value: unknown): IssuedSheetShare {
  if (!value || typeof value !== "object") throw new Error("Missing issued sheet share");
  const r = value as Record<string, unknown>;
  return {
    id: text(r, "id"),
    model_id: text(r, "model_id"),
    file_id: text(r, "file_id"),
    storage_key: text(r, "storage_key"),
    file_name: text(r, "file_name"),
    sheet_number: nullableText(r, "sheet_number"),
    sha256: text(r, "sha256"),
    size_bytes: whole(r, "size_bytes"),
    model_revision: whole(r, "model_revision"),
    linked_source_revisions: parseLinkedRevisions(r.linked_source_revisions),
    recipient_email: text(r, "recipient_email"),
    granted_by: text(r, "granted_by"),
    granted_by_name: nullableText(r, "granted_by_name"),
    created_at: text(r, "created_at"),
    expires_at: text(r, "expires_at"),
    revoked_at: nullableText(r, "revoked_at"),
    revoked_by: nullableText(r, "revoked_by"),
  };
}

export function createIssuedSheetShareResult(value: unknown): CreateIssuedSheetShareResult {
  if (value === "saved" || value === "forbidden" || value === "no_file" || value === "limit") return value;
  throw new Error("Invalid answer to creating an issued sheet share");
}

export function revokeIssuedSheetShareResult(value: unknown): RevokeIssuedSheetShareResult {
  if (value === "revoked" || value === "already_revoked" || value === "not_found" || value === "forbidden") return value;
  throw new Error("Invalid answer to revoking an issued sheet share");
}

const SELECT_SHARE = `SELECT s.*, u.display_name AS granted_by_name
  FROM issued_sheet_shares s
  LEFT JOIN users u ON u.id = s.granted_by`;

const CAN_MANAGE = `(EXISTS (SELECT 1 FROM models m WHERE m.id = ? AND m.owner_id = ?)
  OR EXISTS (SELECT 1 FROM model_share_sources g WHERE g.model_id = ? AND g.user_id = ? AND g.role = 'edit'))`;

export function sqliteIssuedSheetShares(db: DatabaseSync, write: <T>(f: () => T) => T): IssuedSheetShares {
  return {
    async create(input) {
      return write(() => {
        const canManage = db.prepare(`SELECT 1 AS ok WHERE ${CAN_MANAGE}`).get(input.modelId, input.grantedBy, input.modelId, input.grantedBy);
        if (!canManage) return "forbidden";
        const fileRow = db.prepare("SELECT 1 AS ok FROM model_files WHERE id = ? AND model_id = ?").get(input.fileId, input.modelId);
        if (!fileRow) return "no_file";
        const activeRow = db.prepare("SELECT count(*) AS n FROM issued_sheet_shares WHERE model_id = ? AND revoked_at IS NULL AND expires_at > ?")
          .get(input.modelId, input.createdAt);
        const activeCount = typeof activeRow?.n === "number" ? activeRow.n : Number(activeRow?.n ?? 0);
        if (activeCount >= MAX_ACTIVE_ISSUED_SHEET_SHARES_PER_MODEL) return "limit";
        db.prepare(`INSERT INTO issued_sheet_shares (
          id, model_id, file_id, storage_key, file_name, sheet_number, sha256, size_bytes,
          model_revision, linked_source_revisions, recipient_email, token_hash, granted_by, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(
            input.id,
            input.modelId,
            input.fileId,
            input.storageKey,
            input.fileName,
            input.sheetNumber,
            input.sha256,
            input.sizeBytes,
            input.modelRevision,
            JSON.stringify(input.linkedSourceRevisions),
            normalizeShareEmail(input.recipientEmail),
            input.tokenHash,
            input.grantedBy,
            input.createdAt,
            input.expiresAt,
          );
        return "saved";
      });
    },
    async ofModel(modelId, fileId = null) {
      const rows = fileId
        ? db.prepare(`${SELECT_SHARE} WHERE s.model_id = ? AND s.file_id = ? ORDER BY s.created_at DESC, s.id DESC`).all(modelId, fileId)
        : db.prepare(`${SELECT_SHARE} WHERE s.model_id = ? ORDER BY s.created_at DESC, s.id DESC`).all(modelId);
      return rows.map(issuedSheetShareRow);
    },
    async byId(id) {
      const row = db.prepare(`${SELECT_SHARE} WHERE s.id = ?`).get(id);
      return row ? issuedSheetShareRow(row) : null;
    },
    async byTokenHash(tokenHash) {
      const row = db.prepare(`${SELECT_SHARE} WHERE s.token_hash = ?`).get(tokenHash);
      return row ? issuedSheetShareRow(row) : null;
    },
    async revoke(id, modelId, actorId) {
      return write(() => {
        const canManage = db.prepare(`SELECT 1 AS ok WHERE ${CAN_MANAGE}`).get(modelId, actorId, modelId, actorId);
        if (!canManage) return "forbidden";
        const existing = db.prepare("SELECT revoked_at FROM issued_sheet_shares WHERE id = ? AND model_id = ?").get(id, modelId);
        if (!existing) return "not_found";
        if (existing.revoked_at !== null && existing.revoked_at !== undefined) return "already_revoked";
        db.prepare("UPDATE issued_sheet_shares SET revoked_at = ?, revoked_by = ? WHERE id = ? AND model_id = ? AND revoked_at IS NULL")
          .run(new Date().toISOString(), actorId, id, modelId);
        return "revoked";
      });
    },
  };
}
