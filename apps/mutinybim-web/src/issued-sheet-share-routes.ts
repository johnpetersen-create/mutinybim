// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { StoredObject } from "@permitzip/bim-object-store";
import type { ObjectStoreError } from "@permitzip/bim-object-store/errors";
import type { Result } from "@permitzip/bim-object-store/result";
import type { WebConfig } from "./config";
import type { Db, ModelRow, UserRow } from "./db";
import {
  DEFAULT_ISSUED_SHEET_SHARE_DAYS,
  ISSUED_SHEET_TOKEN,
  MAX_INTEGRITY_BUFFER_BYTES,
  createIssuedSheetShareBodySchema,
  isShareableIssuedFile,
  isValidShareEmail,
  issuedSheetDownloadName,
  issuedSheetShareStatus,
  normalizeShareEmail,
  resolveIssuedArtifactBinding,
  resolveShareExpiry,
  sha256Hex,
  toManagementView,
  toRecipientView,
  type IssuedSheetShare,
} from "./issued-sheet-shares";
import { sharedSheetPage } from "./issued-sheet-share-views";
import type { ModelFileStore } from "./model-file-store";
import { MODEL_FILE_ID } from "./model-files";
import { digest, randomToken } from "./secrets";

const SHARE_PAGE_HEADERS = {
  "cache-control": "private, no-store",
  "referrer-policy": "strict-origin",
  "x-robots-tag": "noindex, nofollow",
} as const;

const SHARE_API_HEADERS = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
} as const;

export interface IssuedSheetShareRouteDeps {
  readonly config: WebConfig;
  readonly db: Db;
  readonly fileStore: ModelFileStore;
  readonly sessionUser: (req: IncomingMessage) => Promise<UserRow | null>;
  readonly sameOrigin: (req: IncomingMessage) => boolean;
  readonly allowCreate: (userId: string) => boolean;
  readonly readJsonBody: (req: IncomingMessage) => Promise<unknown>;
  readonly readForm: (req: IncomingMessage) => Promise<URLSearchParams>;
  readonly sendHtml: (res: ServerResponse, status: number, body: string, headers?: Record<string, string>) => void;
  readonly sendRedirect: (res: ServerResponse, location: string, headers?: Record<string, string>) => void;
  readonly sendStored: (res: ServerResponse, stored: StoredObject, headers: Record<string, string>, status?: number) => Promise<void>;
  readonly openedOrRefuse: <T>(opened: Result<T, ObjectStoreError>, fileId: string) => T;
}

export interface MintedIssuedSheetShare {
  readonly grant: IssuedSheetShare;
  readonly shareUrl: string;
  readonly downloadUrl: string;
  readonly metadataUrl: string;
}

export type MintResult =
  | { readonly ok: true; readonly minted: MintedIssuedSheetShare }
  | { readonly ok: false; readonly status: number; readonly error: string };

function sendShareJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...SHARE_API_HEADERS, ...extraHeaders });
  res.end(JSON.stringify(body));
}

async function readStreamAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    chunks.push(next.value);
    total += next.value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function digestAndSize(stream: ReadableStream<Uint8Array>, copy?: FileHandle): Promise<{ readonly sizeBytes: number; readonly sha256: string }> {
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256");
  let sizeBytes = 0;
  const reader = stream.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    if (copy) await copy.writeFile(next.value);
    hash.update(next.value);
    sizeBytes += next.value.byteLength;
  }
  return { sizeBytes, sha256: hash.digest("hex") };
}

/**
 * Shared authorized primitive for creating a recipient-specific grant on one
 * immutable issued sheet PDF. Both the JSON API and the Files page HTML form
 * call this exact function so rules cannot diverge.
 */
export async function mintIssuedSheetShare(
  deps: Pick<IssuedSheetShareRouteDeps, "config" | "db" | "fileStore" | "allowCreate" | "openedOrRefuse">,
  user: UserRow,
  modelId: string,
  input: {
    readonly fileId: string;
    readonly recipientEmail: string;
    readonly expiresAt?: string | undefined;
    readonly expiresInDays?: number | undefined;
    readonly sheetNumber?: string | undefined;
    readonly wholeSet?: boolean | undefined;
  },
): Promise<MintResult> {
  const access = await deps.db.accessTo(user.id, modelId);
  if (!access || (access.access !== "owner" && access.access !== "edit")) {
    return { ok: false, status: 403, error: "Only model owners and editors can share issued sheets." };
  }
  if (!user.email_confirmed_at) {
    return { ok: false, status: 403, error: "Confirm your email address before sharing issued sheets." };
  }
  if (!MODEL_FILE_ID.test(input.fileId)) {
    return { ok: false, status: 400, error: "Choose a valid stored issued sheet." };
  }
  if (!isValidShareEmail(input.recipientEmail)) {
    return { ok: false, status: 400, error: "Enter one recipient email address, like consultant@firm.example." };
  }
  const recipientEmail = normalizeShareEmail(input.recipientEmail);
  const expiry = resolveShareExpiry({ expiresAt: input.expiresAt, expiresInDays: input.expiresInDays });
  if (!expiry.ok) return { ok: false, status: 400, error: expiry.error };
  if (!deps.allowCreate(user.id)) {
    return { ok: false, status: 429, error: "Too many issued sheet links created this hour. Wait a while and try again." };
  }

  const file = await deps.db.files.byId(input.fileId);
  if (!file || file.model_id !== modelId) {
    return { ok: false, status: 404, error: "That stored file is not in this model." };
  }
  if (!isShareableIssuedFile(file) || file.revision === null) {
    return { ok: false, status: 400, error: "Only immutable issued sheet PDFs can be shared through recipient links." };
  }

  // Read and verify the stored issue manifest (when present) to extract exact sheet binding & linked source revisions.
  let manifestBytes: Uint8Array | null = null;
  if (file.kind === "issued_set" && /\/issues\/[^/]+\/[^/]+\.pdf$/.test(file.storage_key)) {
    const manifestKey = file.storage_key.replace(/[^/]+$/, "manifest.json");
    const manifestObj = deps.openedOrRefuse(await deps.fileStore.open({ storage_key: manifestKey }), file.id);
    if (manifestObj) {
      manifestBytes = await readStreamAll(manifestObj.body);
    }
  }
  const resolved = resolveIssuedArtifactBinding(file, manifestBytes, input.sheetNumber, input.wholeSet);
  if (!resolved.ok) return resolved;
  const { binding } = resolved;

  // Verify the exact immutable PDF bytes exist in storage and match the expected SHA-256 digest.
  const opened = deps.openedOrRefuse(await deps.fileStore.open({ storage_key: binding.storageKey }), file.id);
  if (!opened) {
    return { ok: false, status: 404, error: "The stored PDF bytes for this issued sheet are no longer available." };
  }
  const verified = await digestAndSize(opened.body);
  if (verified.sizeBytes <= 0 || verified.sha256 !== binding.sha256) {
    return { ok: false, status: 409, error: "The stored PDF bytes do not match the issued SHA-256 digest." };
  }

  const id = randomUUID();
  const token = randomToken();
  const createdAt = new Date().toISOString();
  const saved = await deps.db.issuedSheetShares.create({
    id,
    modelId,
    fileId: file.id,
    storageKey: binding.storageKey,
    fileName: file.name,
    sheetNumber: binding.sheetNumber,
    sha256: verified.sha256,
    sizeBytes: verified.sizeBytes,
    modelRevision: file.revision,
    linkedSourceRevisions: binding.linkedSourceRevisions,
    recipientEmail,
    tokenHash: digest(token),
    grantedBy: user.id,
    createdAt,
    expiresAt: expiry.expiresAt,
  });
  if (saved === "forbidden") return { ok: false, status: 403, error: "Only model owners and editors can share issued sheets." };
  if (saved === "no_file") return { ok: false, status: 404, error: "That stored file is not in this model." };
  if (saved === "limit") return { ok: false, status: 409, error: "This model has reached its limit of active issued sheet links. Revoke an unused link first." };

  const grant = await deps.db.issuedSheetShares.byId(id);
  if (!grant) return { ok: false, status: 500, error: "The issued sheet link could not be loaded after saving." };
  return {
    ok: true,
    minted: {
      grant,
      shareUrl: `${deps.config.origin}/shared-sheets/${token}`,
      downloadUrl: `${deps.config.origin}/shared-sheets/${token}/download`,
      metadataUrl: `${deps.config.origin}/api/shared-sheets/${token}`,
    },
  };
}

/**
 * Handles recipient redemption routes BEFORE the model-auth guard:
 * - GET /api/shared-sheets/:token            (JSON metadata for designated recipient)
 * - GET /api/shared-sheets/:token/download   (PDF bytes download for designated recipient)
 * - GET /shared-sheets/:token                (HTML page for designated recipient)
 * - GET /shared-sheets/:token/download       (PDF bytes download for designated recipient)
 */
export async function handleIssuedSheetRecipient(
  deps: IssuedSheetShareRouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  user: UserRow | null,
): Promise<boolean> {
  const apiMatch = pathname.match(/^\/api\/shared-sheets\/([^/]+)(\/download)?$/);
  const webMatch = apiMatch ? null : pathname.match(/^\/shared-sheets\/([^/]+)(\/download)?$/);
  const match = apiMatch ?? webMatch;
  if (!match?.[1]) return false;

  const isApi = Boolean(apiMatch);
  const isDownload = Boolean(match[2]);
  const token = match[1];

  if (req.method !== "GET") {
    sendShareJson(res, 405, { error: "Use GET to access a shared issued sheet." });
    return true;
  }

  // Bearer / assistant tokens can never redeem recipient-specific HTTPS issued sheet links.
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && /^bearer(?:\s|$)/i.test(authHeader)) {
    sendShareJson(res, 401, { error: "Sign in with the designated recipient browser session to access this issued sheet." });
    return true;
  }

  const prefersHtml = !isApi && !isDownload && typeof req.headers.accept === "string" && req.headers.accept.includes("text/html");
  if (!user) {
    if (prefersHtml) {
      deps.sendRedirect(res, `/login?return_to=${encodeURIComponent(pathname)}`, SHARE_PAGE_HEADERS);
      return true;
    }
    sendShareJson(res, 401, { error: "Sign in with the designated recipient account to access this issued sheet." });
    return true;
  }

  if (!ISSUED_SHEET_TOKEN.test(token)) {
    if (!isApi && !isDownload) {
      deps.sendHtml(res, 404, sharedSheetPage(deps.config, user, { state: "unavailable" }), SHARE_PAGE_HEADERS);
    } else {
      sendShareJson(res, 404, { error: "That issued sheet link is not available." });
    }
    return true;
  }

  const share = await deps.db.issuedSheetShares.byTokenHash(digest(token));
  if (!share) {
    if (!isApi && !isDownload) {
      deps.sendHtml(res, 404, sharedSheetPage(deps.config, user, { state: "unavailable" }), SHARE_PAGE_HEADERS);
    } else {
      sendShareJson(res, 404, { error: "That issued sheet link is not available." });
    }
    return true;
  }

  // Check recipient identity FIRST so forwarding to any other account NEVER discloses expiry, revocation, or file metadata.
  if (normalizeShareEmail(user.email) !== share.recipient_email) {
    if (!isApi && !isDownload) {
      deps.sendHtml(res, 403, sharedSheetPage(deps.config, user, { state: "forbidden" }), SHARE_PAGE_HEADERS);
    } else {
      sendShareJson(res, 403, { error: "This issued sheet link is restricted to its designated recipient account." });
    }
    return true;
  }

  if (!user.email_confirmed_at) {
    if (!isApi && !isDownload) {
      deps.sendHtml(res, 403, sharedSheetPage(deps.config, user, { state: "unconfirmed" }), SHARE_PAGE_HEADERS);
    } else {
      sendShareJson(res, 403, { error: "Confirm your email address before accessing this issued sheet." });
    }
    return true;
  }

  const status = issuedSheetShareStatus(share);
  if (status === "revoked") {
    if (!isApi && !isDownload) {
      deps.sendHtml(res, 410, sharedSheetPage(deps.config, user, { state: "revoked" }), SHARE_PAGE_HEADERS);
    } else {
      sendShareJson(res, 410, { error: "This issued sheet link has been revoked." });
    }
    return true;
  }
  if (status === "expired") {
    if (!isApi && !isDownload) {
      deps.sendHtml(res, 410, sharedSheetPage(deps.config, user, { state: "expired" }), SHARE_PAGE_HEADERS);
    } else {
      sendShareJson(res, 410, { error: "This issued sheet link has expired." });
    }
    return true;
  }

  // Verify the bound file record still exists on the same model and revision.
  const boundFile = await deps.db.files.byId(share.file_id);
  if (!boundFile || !isShareableIssuedFile(boundFile) || boundFile.model_id !== share.model_id || boundFile.revision !== share.model_revision
    || (boundFile.storage_key === share.storage_key && boundFile.sha256 !== share.sha256)) {
    if (!isApi && !isDownload) {
      deps.sendHtml(res, 404, sharedSheetPage(deps.config, user, { state: "unavailable" }), SHARE_PAGE_HEADERS);
    } else {
      sendShareJson(res, 404, { error: "The issued sheet bound to this link is no longer available." });
    }
    return true;
  }

  const verifyLiveGrant = async (): Promise<"ok" | "unauthenticated" | "forbidden" | "revoked" | "expired"> => {
    const liveUser = await deps.sessionUser(req);
    if (!liveUser) return "unauthenticated";
    if (liveUser.id !== user.id || !liveUser.email_confirmed_at || normalizeShareEmail(liveUser.email) !== share.recipient_email) {
      return "forbidden";
    }
    const latest = await deps.db.issuedSheetShares.byId(share.id);
    if (!latest) return "revoked";
    const latestStatus = issuedSheetShareStatus(latest);
    if (latestStatus === "revoked") return "revoked";
    if (latestStatus === "expired") return "expired";
    return "ok";
  };

  if (!isDownload) {
    const live = await verifyLiveGrant();
    if (live !== "ok") {
      const code = live === "unauthenticated" ? 401 : live === "forbidden" ? 403 : 410;
      if (!isApi) {
        const viewState = live === "revoked" ? "revoked" : live === "expired" ? "expired" : "forbidden";
        deps.sendHtml(res, code, sharedSheetPage(deps.config, user, { state: viewState }), SHARE_PAGE_HEADERS);
      } else {
        sendShareJson(res, code, { error: live === "revoked" ? "This issued sheet link has been revoked." : live === "expired" ? "This issued sheet link has expired." : "Access to this issued sheet is no longer permitted." });
      }
      return true;
    }
    const recipientView = toRecipientView(share);
    if (isApi) {
      sendShareJson(res, 200, {
        share: recipientView,
        downloadUrl: `${deps.config.origin}/shared-sheets/${token}/download`,
      });
    } else {
      deps.sendHtml(res, 200, sharedSheetPage(deps.config, user, { state: "active", token, share: recipientView }), SHARE_PAGE_HEADERS);
    }
    return true;
  }

  // Download exact bound bytes from storage.
  const stored = deps.openedOrRefuse(await deps.fileStore.open({ storage_key: share.storage_key }), share.file_id);
  if (!stored) {
    sendShareJson(res, 404, { error: "The stored PDF for this issued sheet is no longer on this server." });
    return true;
  }
  if (stored.info.sizeBytes !== share.size_bytes) {
    await stored.body.cancel().catch(() => undefined);
    sendShareJson(res, 409, { error: "The stored PDF no longer matches the issued sheet size." });
    return true;
  }

  const downloadHeaders: Record<string, string> = {
    "content-type": "application/pdf",
    "content-disposition": `attachment; filename="${issuedSheetDownloadName(share)}"`,
    etag: `"${share.sha256}"`,
    "x-issued-sheet-sha256": share.sha256,
    "x-issued-sheet-revision": String(share.model_revision),
    ...SHARE_API_HEADERS,
  };

  if (stored.info.sizeBytes <= MAX_INTEGRITY_BUFFER_BYTES) {
    const bytes = await readStreamAll(stored.body);
    if (bytes.byteLength !== share.size_bytes || sha256Hex(bytes) !== share.sha256) {
      sendShareJson(res, 409, { error: "The stored PDF no longer matches the issued sheet SHA-256 digest." });
      return true;
    }
    // Recheck session, recipient email, revocation, and expiry immediately before sending bytes.
    const live = await verifyLiveGrant();
    if (live !== "ok") {
      const code = live === "unauthenticated" ? 401 : live === "forbidden" ? 403 : 410;
      sendShareJson(res, code, {
        error: live === "revoked"
          ? "This issued sheet link has been revoked."
          : live === "expired"
            ? "This issued sheet link has expired."
            : "Access to this issued sheet is no longer permitted.",
      });
      return true;
    }
    res.writeHead(200, { "content-length": String(bytes.byteLength), ...downloadHeaders });
    res.end(bytes);
    return true;
  }

  // Keep a private copy of this exact stream. Reopening the object after
  // hashing would let a later version replace the verified bytes.
  const dir = await mkdtemp(join(tmpdir(), "issued-sheet-"));
  try {
    const copy = await open(join(dir, "issued.pdf"), "wx+", 0o600);
    try {
      const verified = await digestAndSize(stored.body, copy);
      if (verified.sizeBytes !== share.size_bytes || verified.sha256 !== share.sha256) {
        sendShareJson(res, 409, { error: "The stored PDF no longer matches the issued sheet SHA-256 digest." });
        return true;
      }
      const live = await verifyLiveGrant();
      if (live !== "ok") {
        const code = live === "unauthenticated" ? 401 : live === "forbidden" ? 403 : 410;
        sendShareJson(res, code, { error: live === "revoked" ? "This issued sheet link has been revoked." : live === "expired" ? "This issued sheet link has expired." : "Access to this issued sheet is no longer permitted." });
        return true;
      }
      // SAFETY: the Node and DOM declarations describe the same web stream.
      const body = Readable.toWeb(copy.createReadStream({ start: 0, autoClose: false })) as ReadableStream<Uint8Array>;
      await deps.sendStored(res, { ...stored, body }, downloadHeaders, 200);
    } finally {
      await copy.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return true;
}

/**
 * Handles JSON management endpoints for model owners and editors:
 * - GET    /api/models/:modelId/issued-sheet-shares
 * - POST   /api/models/:modelId/issued-sheet-shares
 * - POST   /api/models/:modelId/issued-sheet-shares/:grantId/revoke
 * - DELETE /api/models/:modelId/issued-sheet-shares/:grantId
 */
export async function handleIssuedSheetShareApi(
  deps: IssuedSheetShareRouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
  user: UserRow,
): Promise<boolean> {
  const collection = pathname.match(/^\/api\/models\/([a-z0-9-]+)\/issued-sheet-shares$/);
  const revokeRoute = collection ? null : pathname.match(/^\/api\/models\/([a-z0-9-]+)\/issued-sheet-shares\/([0-9a-f-]{36})(?:\/(revoke))?$/);
  if (!collection && !revokeRoute) return false;

  if (!user.email_confirmed_at) {
    sendShareJson(res, 403, { error: "Confirm your email address before managing issued sheet links." });
    return true;
  }
  const modelId = collection?.[1] ?? revokeRoute?.[1] ?? "";
  const access = await deps.db.accessTo(user.id, modelId);
  if (!access || (access.access !== "owner" && access.access !== "edit")) {
    sendShareJson(res, 403, { error: "Only model owners and editors can manage issued sheet links." });
    return true;
  }

  if (collection) {
    if (req.method === "GET") {
      const fileIdParam = url.searchParams.get("fileId");
      if (fileIdParam !== null && !MODEL_FILE_ID.test(fileIdParam)) {
        sendShareJson(res, 400, { error: "Invalid fileId query parameter." });
        return true;
      }
      const rows = await deps.db.issuedSheetShares.ofModel(modelId, fileIdParam);
      sendShareJson(res, 200, { grants: rows.map((row) => toManagementView(row)) });
      return true;
    }
    if (req.method === "POST") {
      if (!deps.sameOrigin(req)) {
        sendShareJson(res, 403, { error: "Cross-origin requests are not allowed." });
        return true;
      }
      const raw = await deps.readJsonBody(req);
      const parsed = createIssuedSheetShareBodySchema.safeParse(raw);
      if (!parsed.success) {
        sendShareJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid issued sheet share request." });
        return true;
      }
      const result = await mintIssuedSheetShare(deps, user, modelId, parsed.data);
      if (!result.ok) {
        sendShareJson(res, result.status, { error: result.error });
        return true;
      }
      sendShareJson(res, 201, {
        grant: toManagementView(result.minted.grant),
        shareUrl: result.minted.shareUrl,
        downloadUrl: result.minted.downloadUrl,
        metadataUrl: result.minted.metadataUrl,
      });
      return true;
    }
    sendShareJson(res, 405, { error: "Use GET or POST for issued sheet links." });
    return true;
  }

  const grantId = revokeRoute?.[2] ?? "";
  const isRevoke = (req.method === "POST" && revokeRoute?.[3] === "revoke") || (req.method === "DELETE" && !revokeRoute?.[3]);
  if (!isRevoke) {
    sendShareJson(res, 405, { error: "Use POST .../revoke or DELETE to revoke an issued sheet link." });
    return true;
  }
  if (!deps.sameOrigin(req)) {
    sendShareJson(res, 403, { error: "Cross-origin requests are not allowed." });
    return true;
  }
  const outcome = await deps.db.issuedSheetShares.revoke(grantId, modelId, user.id);
  if (outcome === "forbidden") {
    sendShareJson(res, 403, { error: "Only model owners and editors can revoke issued sheet links." });
    return true;
  }
  if (outcome === "not_found") {
    sendShareJson(res, 404, { error: "That issued sheet link was not found for this model." });
    return true;
  }
  const updated = await deps.db.issuedSheetShares.byId(grantId);
  sendShareJson(res, 200, {
    revoked: true,
    alreadyRevoked: outcome === "already_revoked",
    grant: updated ? toManagementView(updated) : null,
  });
  return true;
}

/**
 * Parses HTML form POSTs from `/models/:modelId/files`:
 * - POST /models/:modelId/issued-sheet-shares
 * - POST /models/:modelId/issued-sheet-shares/:grantId/revoke
 */
export async function parseIssuedSheetFormPost(
  deps: Pick<IssuedSheetShareRouteDeps, "config" | "db" | "fileStore" | "allowCreate" | "openedOrRefuse" | "readForm">,
  req: IncomingMessage,
  user: UserRow,
  model: ModelRow,
  action: { readonly kind: "create" } | { readonly kind: "revoke"; readonly grantId: string },
): Promise<{
  readonly status: number;
  readonly flash: { readonly kind: "ok" | "error"; readonly text: string };
  readonly createdLink?: { readonly recipientEmail: string; readonly url: string; readonly fileName: string; readonly expiresAt: string };
  readonly recipientEmail?: string;
}> {
  if (action.kind === "revoke") {
    const outcome = await deps.db.issuedSheetShares.revoke(action.grantId, model.id, user.id);
    if (outcome === "forbidden") return { status: 403, flash: { kind: "error", text: "Only model owners and editors can revoke issued sheet links." } };
    if (outcome === "not_found") return { status: 404, flash: { kind: "error", text: "That issued sheet link was not found." } };
    return {
      status: 200,
      flash: {
        kind: "ok",
        text: outcome === "already_revoked" ? "That issued sheet link was already revoked." : "Issued sheet link revoked. New downloads are blocked immediately.",
      },
    };
  }
  const form = await deps.readForm(req);
  const fileId = (form.get("file_id") ?? "").trim();
  const recipientEmail = (form.get("recipient_email") ?? "").trim();
  const rawDays = (form.get("expires_days") ?? "").trim();
  const rawExpiresAt = (form.get("expires_at") ?? "").trim();
  const sheetNumber = (form.get("sheet_number") ?? "").trim() || undefined;
  let expiresInDays: number | undefined;
  if (!rawExpiresAt) {
    const parsedDays = rawDays ? Number(rawDays) : DEFAULT_ISSUED_SHEET_SHARE_DAYS;
    if (!Number.isSafeInteger(parsedDays)) {
      return { status: 400, recipientEmail, flash: { kind: "error", text: "Enter a whole number of days for expiry." } };
    }
    expiresInDays = parsedDays;
  }
  const result = await mintIssuedSheetShare(deps, user, model.id, {
    fileId,
    recipientEmail,
    ...(rawExpiresAt ? { expiresAt: rawExpiresAt } : { expiresInDays }),
    ...(sheetNumber ? { sheetNumber } : {}),
    wholeSet: form.get("whole_set") === "yes",
  });
  if (!result.ok) {
    return { status: result.status, recipientEmail, flash: { kind: "error", text: result.error } };
  }
  return {
    status: 200,
    flash: { kind: "ok", text: `Created recipient-specific link for ${result.minted.grant.recipient_email}. It grants access only to this issued PDF.` },
    createdLink: {
      recipientEmail: result.minted.grant.recipient_email,
      url: result.minted.shareUrl,
      fileName: result.minted.grant.file_name,
      expiresAt: result.minted.grant.expires_at,
    },
  };
}
