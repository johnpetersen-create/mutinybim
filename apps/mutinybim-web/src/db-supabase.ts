/**
 * Supabase / Postgres metadata store implementing `WebStore` over PostgREST
 * and the atomic RPCs defined in `db/migrations/`.
 *
 * Uses built-in fetch with zero extra dependencies, keeping the open-source
 * app self-contained while letting hosted deployments store accounts, sessions,
 * shares and assistant state in managed Postgres instead of a single SQLite file.
 */
import { isBranchId, isReadonlyArray } from "@permitzip/bim-kernel";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  isMainReviewMarker,
  shareRole,
  toAgentKey,
  toApproval,
  toAssistantClient,
  toAssistantSession,
  toGrant,
  toLinkedGrant,
  toLinkedModel,
  toModel,
  toModelAccess,
  toModelCreation,
  toSharedModel,
  toUser,
  type ActiveSessionRow,
  type AssistantCodeRow,
  type OAuthClientRow,
  type OAuthStateRow,
  type ShareRow,
  type UnlinkIdentityResult,
  type WebStore,
} from "./db";
import type { Fetch } from "./oauth";
import { forkRequests, type ForkPin } from "./fork-permissions";
import { withinLimit } from "./answer-limit";
import { hostedReconciliationReviews } from "./reconciliation-reviews";
import { hostedPrivateEstimates } from "./private-estimates";
import { hostedLibrary } from "./organization-library-store";
import { hostedCompanyModels } from "./company-models";
import { hostedOrganizations } from "./organizations";
import { ANSWERED_COLUMNS, invitationAnswer, invitationCard, invitationRow, normalizeInviteEmail } from "./model-invitations";
import { answeredInvitationSchema, readRows, shareEventSchema, teamGrantSchema } from "./model-audience";
import { modelFileId, modelFileRow, recordedFile } from "./model-files";
import { createIssuedSheetShareResult, issuedSheetShareRow, normalizeShareEmail, revokeIssuedSheetShareResult } from "./issued-sheet-shares";
import { transferResult, transferRow } from "./model-transfers";

const REST_TIMEOUT_MS = 10_000;

function now(): string {
  return new Date().toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error(`[mutinybim-web supabase-db] column ${key} is not text`);
  return value;
}

/** Escapes PostgREST filter values (`eq.`, `gt.`, etc.). */
function eq(value: string): string {
  return `eq.${value}`;
}

export interface SupabaseStoreOptions {
  readonly url: string;
  /** Server-side Supabase secret / service_role key (never exposed to browsers). */
  readonly secretKey: string;
  readonly fetchImpl?: Fetch;
}

/** The database answered with an error. `code` is PostgREST's or Postgres's own, or "" when it gave none. */
export class RestError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}
const restFailure = z.looseObject({ code: z.string() });
function failureCode(text: string): string {
  try { return restFailure.safeParse(JSON.parse(text)).data?.code ?? ""; }
  catch { return ""; }
}

export type WebRest = ReturnType<typeof webRest>;

async function selectData(request: WebRest["request"], table: string, params: Record<string, string>): Promise<unknown> {
  const query = new URLSearchParams(params).toString();
  const { data } = await request(`/rest/v1/${table}${query ? `?${query}` : ""}`);
  return data;
}

export function webRest(options: SupabaseStoreOptions) {
  const baseUrl = options.url.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;

  async function request(
    pathAndQuery: string,
    init: {
      readonly method?: "GET" | "POST" | "PATCH" | "DELETE" | "HEAD";
      readonly body?: unknown;
      readonly prefer?: string;
    } = {},
  ): Promise<{ readonly data: unknown; readonly contentRange: string | null }> {
    const headers: Record<string, string> = {
      apikey: options.secretKey,
      authorization: `Bearer ${options.secretKey}`,
      accept: "application/json",
    };
    if (init.prefer) headers.prefer = init.prefer;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const { response, text } = await withinLimit(REST_TIMEOUT_MS, async (signal) => {
      const response = await fetchImpl(`${baseUrl}${pathAndQuery}`, {
        method: init.method ?? "GET",
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal,
      });
      return { response, text: init.method === "HEAD" ? "" : await response.text() };
    });
    if (!response.ok) {
      throw new RestError(`[mutinybim-web supabase-db] ${init.method ?? "GET"} ${pathAndQuery.split("?")[0]} failed (${response.status}): ${text.slice(0, 300)}`, failureCode(text));
    }
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { data, contentRange: response.headers.get("content-range") };
  }

  async function selectRows(table: string, params: Record<string, string>): Promise<readonly unknown[]> {
    const data = await selectData(request, table, params);
    return isReadonlyArray(data) ? data : [];
  }

  async function selectOne(table: string, params: Record<string, string>): Promise<unknown> {
    const rows = await selectRows(table, { ...params, limit: "1" });
    return rows[0] ?? null;
  }

  async function countRows(table: string, params: Record<string, string>): Promise<number> {
    const query = new URLSearchParams({ select: "id", ...params }).toString();
    const { contentRange } = await request(`/rest/v1/${table}?${query}`, { method: "HEAD", prefer: "count=exact" });
    if (!contentRange) return 0;
    const total = contentRange.split("/")[1];
    const parsed = total ? Number(total) : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  }

  async function rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    const { data } = await request(`/rest/v1/rpc/${fn}`, { method: "POST", body: args });
    return data;
  }

  return { request, selectRows, selectOne, countRows, rpc };
}

const forkPins = z.array(z.object({
  id: z.string(), modelId: z.string(), ownerId: z.string(), recipientId: z.string(), grantId: z.string(),
  revision: z.int().nonnegative(),
}));

const forkOrigins = z.array(z.object({
  copyId: z.string(), modelId: z.string(), revision: z.int().nonnegative(), name: z.string(),
}));

const stoppedForks = z.array(z.object({ grantId: z.string(), permissionId: z.string() }));

function forkArgs(pin: ForkPin) {
  return { p_permission: pin.id, p_source: pin.modelId, p_source_owner: pin.ownerId,
    p_recipient: pin.recipientId, p_grant: pin.grantId, p_revision: pin.revision };
}

export function openSupabaseStore(options: SupabaseStoreOptions): WebStore {
  const { request, selectRows, selectOne, countRows, rpc } = webRest(options);
  const userById = async (id: string) => toUser(await selectOne("users", { select: "*", id: eq(id) }));

  // Earlier installations can still list their models before the optional fork and review RPCs are installed.
  async function optionalRpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    try { return await rpc(name, args); }
    catch (error) {
      if (error instanceof RestError && error.code === "PGRST202") return null;
      throw error;
    }
  }

  return {
    forks: {
      requests: {
        async list(userId) {
          const rows = await optionalRpc("web_fork_requests", { p_user: userId });
          return rows === null ? null : forkRequests.parse(rows);
        },
        async save(request, action, previous, permissionId, actorId) {
          if (request.state !== "pending") return false;
          const { p_permission: p_request, ...pin } = forkArgs(request);
          return (await optionalRpc("web_save_fork_request", {
            ...pin, p_request, p_actor: actorId, p_action: action, p_previous: previous, p_permission: permissionId ?? null,
          })) === true;
        },
      },
      async origins(userId, copyId) {
        const rows = await optionalRpc("web_fork_origins", { p_user: userId, p_copy: copyId ?? null });
        return new Map(forkOrigins.parse(rows ?? []).map(row => [row.copyId, { modelId: row.modelId, revision: row.revision, name: row.name }] as const));
      },
      async list(userId) {
        const rows = await optionalRpc("web_fork_permissions", { p_user: userId });
        return rows === null ? null : forkPins.parse(rows);
      },
      async previous(ownerId, modelId) {
        const rows = await optionalRpc("web_previous_fork_permissions", { p_source_owner: ownerId, p_source: modelId });
        return new Map(stoppedForks.parse(rows ?? []).map(row => [row.grantId, row.permissionId] as const));
      },
      async set(pin, allow, previous = null) {
        return (await optionalRpc("web_set_fork_permission", { ...forkArgs(pin), p_allow: allow, p_previous: previous })) === true;
      },
    },
    companyModels: hostedCompanyModels(optionalRpc),
    organizations: hostedOrganizations(rpc),
    organizationLibrary: hostedLibrary(rpc),
    privateEstimates: hostedPrivateEstimates(rpc),
    reconciliationReviews: hostedReconciliationReviews(optionalRpc),
    transfers: {
      async forRecipient(id, person) {
        const row = await selectOne("model_transfers", { select: "*", id: eq(id), recipient_id: eq(person) });
        return row ? transferRow(row) : null;
      },
      async outgoing(modelId) {
        const row = await selectOne("model_transfers", { select: "*", model_id: eq(modelId), state: eq("open"), expires_at: "gt.now" });
        return row ? transferRow(row) : null;
      },
      async inbox(recipientId) {
        return (await selectRows("model_transfers", { select: "*", recipient_id: eq(recipientId), state: eq("open"),
          expires_at: "gt.now", order: "expires_at,id" })).map(transferRow);
      },
      async offer(id, modelId, sender, recipient, retained) {
        return transferResult(await rpc("web_offer_model_transfer", { p_id: id, p_model: modelId, p_sender: sender, p_recipient: recipient, p_retained: retained }));
      },
      async respond(id, actor, action, limit) {
        return transferResult(await rpc("web_respond_model_transfer", { p_id: id, p_actor: actor, p_action: action, p_limit: limit }));
      },
    },
    invitations: {
      async create(input) {
        return (await rpc("web_create_model_invitation", { p_id: input.id, p_model: input.modelId, p_owner: input.inviterId,
          p_email: normalizeInviteEmail(input.email), p_role: input.role, p_token_hash: input.tokenHash, p_expires_at: input.expiresAt.toISOString() })) === true;
      },
      async outgoing(modelId, ownerId) {
        const rows = await rpc("web_outgoing_model_invitations", { p_model: modelId, p_owner: ownerId });
        if (!Array.isArray(rows)) throw new Error("[mutinybim-web supabase-db] expected an invitation list");
        return rows.map(invitationRow);
      },
      async answered(modelId, ownerId, limit) {
        return readRows(answeredInvitationSchema, await selectData(request, "model_invitations", { select: ANSWERED_COLUMNS,
          model_id: eq(modelId), invited_by: eq(ownerId), state: "neq.open", order: "answered_at.desc,id.desc", limit: String(limit) }), "answered invitations");
      },
      async accepted(modelId) {
        return readRows(answeredInvitationSchema, await selectData(request, "model_invitations", { select: ANSWERED_COLUMNS,
          model_id: eq(modelId), state: eq("accepted"), answered_by: "not.is.null", order: "answered_at.desc,id.desc" }), "accepted invitations");
      },
      async cancel(id, modelId, ownerId) {
        return (await rpc("web_cancel_model_invitation", { p_id: id, p_model: modelId, p_owner: ownerId })) === true;
      },
      async byToken(tokenHash) {
        const rows = await rpc("web_open_model_invitations", { p_email: null, p_token_hash: tokenHash });
        return Array.isArray(rows) && rows[0] ? invitationCard(rows[0]) : null;
      },
      async inbox(email) {
        const rows = await rpc("web_open_model_invitations", { p_email: normalizeInviteEmail(email), p_token_hash: null });
        if (!Array.isArray(rows)) throw new Error("[mutinybim-web supabase-db] expected an invitation list");
        return rows.map(invitationCard);
      },
      async respond(id, userId, action) {
        return invitationAnswer(await rpc("web_respond_model_invitation", { p_id: id, p_user: userId, p_action: action }));
      },
    },
    files: {
      async record(file) {
        return recordedFile(await rpc("web_record_model_file", { p_id: modelFileId(file.storageKey), p_model: file.modelId, p_created_by: file.createdBy,
          p_kind: file.kind, p_name: file.name, p_content_type: file.contentType, p_size_bytes: file.sizeBytes, p_sha256: file.sha256,
          p_revision: file.revision, p_created_at: file.createdAt, p_storage_key: file.storageKey }));
      },
      async of(modelId) {
        const rows = await rpc("web_model_files", { p_model: modelId, p_id: null });
        if (!Array.isArray(rows)) throw new Error("[mutinybim-web supabase-db] expected a model file list");
        return rows.map(modelFileRow);
      },
      async byId(id) {
        const rows = await rpc("web_model_files", { p_model: null, p_id: id });
        return Array.isArray(rows) && rows[0] ? modelFileRow(rows[0]) : null;
      },
    },
    issuedSheetShares: {
      async create(input) {
        return createIssuedSheetShareResult(await rpc("web_create_issued_sheet_share", {
          p_id: input.id,
          p_model: input.modelId,
          p_file: input.fileId,
          p_storage_key: input.storageKey,
          p_file_name: input.fileName,
          p_sheet_number: input.sheetNumber,
          p_sha256: input.sha256,
          p_size_bytes: input.sizeBytes,
          p_model_revision: input.modelRevision,
          p_linked_source_revisions: input.linkedSourceRevisions,
          p_recipient_email: normalizeShareEmail(input.recipientEmail),
          p_token_hash: input.tokenHash,
          p_granted_by: input.grantedBy,
          p_created_at: input.createdAt,
          p_expires_at: input.expiresAt,
        }));
      },
      async ofModel(modelId, fileId = null) {
        const rows = await rpc("web_issued_sheet_shares", { p_model: modelId, p_file: fileId, p_id: null, p_token_hash: null });
        if (!Array.isArray(rows)) throw new Error("[mutinybim-web supabase-db] expected an issued sheet share list");
        return rows.map(issuedSheetShareRow);
      },
      async byId(id) {
        const rows = await rpc("web_issued_sheet_shares", { p_model: null, p_file: null, p_id: id, p_token_hash: null });
        return Array.isArray(rows) && rows[0] ? issuedSheetShareRow(rows[0]) : null;
      },
      async byTokenHash(tokenHash) {
        const rows = await rpc("web_issued_sheet_shares", { p_model: null, p_file: null, p_id: null, p_token_hash: tokenHash });
        return Array.isArray(rows) && rows[0] ? issuedSheetShareRow(rows[0]) : null;
      },
      async revoke(id, modelId, actorId) {
        return revokeIssuedSheetShareResult(await rpc("web_revoke_issued_sheet_share", { p_id: id, p_model: modelId, p_actor: actorId }));
      },
    },
    async close() {
      // Stateless HTTPS client; nothing to tear down.
    },

    async createUser(input) {
      const { data } = await request("/rest/v1/users", {
        method: "POST",
        prefer: "return=representation",
        body: { id: input.id, email: input.email.toLowerCase(), display_name: input.displayName, password_hash: input.passwordHash, created_at: now() },
      });
      const user = toUser(isReadonlyArray(data) ? data[0] : data);
      if (!user) throw new Error("[mutinybim-web supabase-db] the new account was not saved");
      return user;
    },
    async createSupabaseUser({ id, email, displayName }) {
      return (await rpc("web_create_supabase_user", { p_id: id, p_email: email, p_display_name: displayName })) === true;
    },
    async userByEmail(email) {
      const rows = await rpc("web_user_by_email", { p_email: email.trim() });
      return toUser(Array.isArray(rows) ? rows[0] : null);
    },
    userById,
    async renameUser(id, displayName) {
      await request(`/rest/v1/users?${new URLSearchParams({ id: eq(id) })}`, { method: "PATCH", body: { display_name: displayName } });
    },
    async setColorScheme(id, scheme) {
      await request(`/rest/v1/users?${new URLSearchParams({ id: eq(id) })}`, { method: "PATCH", body: { color_scheme: scheme } });
    },
    async mainReviewMarker(userId, modelId) {
      const row = await selectOne("main_review_markers", { select: "versionId:version_id,revision", user_id: eq(userId), model_id: eq(modelId) });
      return isMainReviewMarker(row) ? { versionId: row.versionId, revision: row.revision } : null;
    },
    async setMainReviewMarker(userId, modelId, marker) {
      await request("/rest/v1/main_review_markers?on_conflict=user_id,model_id", {
        method: "POST", prefer: "resolution=merge-duplicates",
        body: { user_id: userId, model_id: modelId, version_id: marker.versionId, revision: marker.revision },
      });
    },
    async branchReviewMarker(userId, modelId, branchId) {
      if (!isBranchId(branchId)) return null;
      const row = await selectOne("branch_review_markers", { select: "versionId:version_id,revision", user_id: eq(userId), model_id: eq(modelId), branch_id: eq(branchId) });
      return isMainReviewMarker(row) ? { versionId: row.versionId, revision: row.revision } : null;
    },
    async setBranchReviewMarker(userId, modelId, branchId, marker) {
      if (!isBranchId(branchId)) throw new Error("Invalid branch id.");
      await request("/rest/v1/branch_review_markers?on_conflict=user_id,model_id,branch_id", {
        method: "POST", prefer: "resolution=merge-duplicates",
        body: { user_id: userId, model_id: modelId, branch_id: branchId, version_id: marker.versionId, revision: marker.revision },
      });
    },

    async userByIdentity(provider, subject) {
      const row = await selectOne("identities", { select: "user_id", provider: eq(provider), subject: eq(subject) });
      if (!isRecord(row) || typeof row.user_id !== "string") return null;
      return userById(row.user_id);
    },
    async linkIdentity(provider, subject, userId) {
      await request("/rest/v1/identities?on_conflict=provider,subject", {
        method: "POST",
        prefer: "resolution=ignore-duplicates",
        body: { provider, subject, user_id: userId, created_at: now() },
      });
    },
    async confirmIdentityEmail(provider, subject, userId, email) {
      await rpc("web_confirm_oidc_email", { p_provider: provider, p_subject: subject, p_user_id: userId, p_email: email });
    },
    async confirmEmail(userId, email) {
      return (await rpc("web_confirm_email_by_operator", { p_user_id: userId, p_email: email })) === true;
    },
    async identitySubject(userId, provider) {
      const row = await selectOne("identities", { select: "subject", user_id: eq(userId), provider: eq(provider) });
      return isRecord(row) && typeof row.subject === "string" ? row.subject : null;
    },
    async identitiesOf(userId) {
      const rows = await selectRows("identities", { select: "provider", user_id: eq(userId), order: "provider.asc" });
      return rows.flatMap((r) => (isRecord(r) && typeof r.provider === "string" ? [r.provider] : []));
    },
    async unlinkIdentity(userId, provider): Promise<UnlinkIdentityResult> {
      const result = await rpc("web_unlink_identity", { p_user_id: userId, p_provider: provider });
      return result === "deleted" || result === "last_auth_method" ? result : "not_found";
    },

    async createSession(tokenHash, userId, expiresAt, via, meta) {
      const id = meta?.id ?? randomUUID();
      const label = (meta?.label ?? "Browser").slice(0, 80);
      const at = now();
      await request("/rest/v1/sessions", {
        method: "POST",
        body: { id, token_hash: tokenHash, user_id: userId, created_at: at, last_seen_at: at, expires_at: expiresAt.toISOString(), via, label },
      });
      return id;
    },
    async userBySession(tokenHash) {
      const row = await selectOne("sessions", { select: "user_id", token_hash: eq(tokenHash), expires_at: `gt.${now()}` });
      if (!isRecord(row) || typeof row.user_id !== "string") return null;
      return userById(row.user_id);
    },
    async session(tokenHash) {
      const row = await selectOne("sessions", { select: "id,via,label,created_at,last_seen_at,user_id", token_hash: eq(tokenHash), expires_at: `gt.${now()}` });
      if (!isRecord(row)) return null;
      const user = await userById(str(row, "user_id"));
      const createdAt = str(row, "created_at");
      return user
        ? {
            id: typeof row.id === "string" ? row.id : tokenHash.slice(0, 12),
            user,
            via: str(row, "via"),
            label: typeof row.label === "string" ? row.label : "Browser",
            created_at: createdAt,
            last_seen_at: typeof row.last_seen_at === "string" ? row.last_seen_at : createdAt,
          }
        : null;
    },
    async sessionsOf(userId, currentTokenHash = null): Promise<readonly ActiveSessionRow[]> {
      const rows = await selectRows("sessions", {
        select: "id,token_hash,via,label,created_at,last_seen_at,expires_at",
        user_id: eq(userId),
        expires_at: `gt.${now()}`,
        order: "last_seen_at.desc,created_at.desc",
      });
      return rows.flatMap((r) => {
        if (!isRecord(r)) return [];
        const tokenHash = str(r, "token_hash");
        const createdAt = str(r, "created_at");
        return [{
          id: typeof r.id === "string" ? r.id : tokenHash.slice(0, 12),
          via: str(r, "via"),
          label: typeof r.label === "string" ? r.label : "Browser",
          created_at: createdAt,
          last_seen_at: typeof r.last_seen_at === "string" ? r.last_seen_at : createdAt,
          expires_at: str(r, "expires_at"),
          current: currentTokenHash !== null && tokenHash === currentTokenHash,
        }];
      });
    },
    async touchSession(tokenHash) {
      await request(`/rest/v1/sessions?${new URLSearchParams({ token_hash: eq(tokenHash) })}`, {
        method: "PATCH",
        body: { last_seen_at: now() },
      });
    },
    async deleteSession(tokenHash) {
      await request(`/rest/v1/sessions?${new URLSearchParams({ token_hash: eq(tokenHash) })}`, { method: "DELETE" });
    },
    async deleteSessionById(id, userId) {
      const { data } = await request(`/rest/v1/sessions?${new URLSearchParams({ id: eq(id), user_id: eq(userId), select: "id" })}`, {
        method: "DELETE",
        prefer: "return=representation",
      });
      return Array.isArray(data) && data.length === 1;
    },
    async deleteSessionsOf(userId, keepTokenHash = null) {
      const params: Record<string, string> = { user_id: eq(userId) };
      if (keepTokenHash) params.token_hash = `neq.${keepTokenHash}`;
      await request(`/rest/v1/sessions?${new URLSearchParams(params)}`, { method: "DELETE" });
    },
    async revokeAccountCredentials(userId, keepTokenHash = null) {
      await rpc("web_revoke_account_credentials", { p_user_id: userId, p_keep_session_hash: keepTokenHash });
    },
    async setPassword(userId, passwordHash) {
      await request(`/rest/v1/users?${new URLSearchParams({ id: eq(userId) })}`, { method: "PATCH", body: { password_hash: passwordHash } });
    },

    async createPasswordReset(tokenHash, userId, expiresAt) {
      await request(`/rest/v1/password_resets?${new URLSearchParams({ or: `(user_id.eq.${userId},expires_at.lt.${now()})` })}`, { method: "DELETE" });
      await request("/rest/v1/password_resets", {
        method: "POST",
        body: { token_hash: tokenHash, user_id: userId, created_at: now(), expires_at: expiresAt.toISOString() },
      });
    },
    async userByPasswordReset(tokenHash) {
      const row = await selectOne("password_resets", { select: "user_id", token_hash: eq(tokenHash), expires_at: `gt.${now()}` });
      if (!isRecord(row) || typeof row.user_id !== "string") return null;
      return userById(row.user_id);
    },
    async redeemPasswordReset(tokenHash, passwordHash) {
      const userId = await rpc("web_redeem_password_reset", { p_token_hash: tokenHash, p_password_hash: passwordHash });
      return typeof userId === "string" ? userById(userId) : null;
    },

    async createEmailConfirmation(tokenHash, userId, email, expiresAt) {
      await rpc("web_stage_email_confirmation", { p_token_hash: tokenHash, p_user_id: userId, p_email: email, p_expires_at: expiresAt.toISOString() });
    },
    async finishEmailConfirmationMail(tokenHash, delivered) {
      if (delivered) await rpc("web_deliver_email_confirmation", { p_token_hash: tokenHash });
      else await request(`/rest/v1/email_confirmations?${new URLSearchParams({ token_hash: eq(tokenHash) })}`, { method: "DELETE" });
    },
    async redeemEmailConfirmation(tokenHash, userId) {
      return (await rpc("web_redeem_email_confirmation", { p_token_hash: tokenHash, p_user_id: userId })) === true;
    },

    async createModel(input) {
      const at = now();
      const { data } = await request("/rest/v1/models", {
        method: "POST",
        prefer: "return=representation",
        body: { id: input.id, owner_id: input.ownerId, name: input.name, created_at: at, updated_at: at },
      });
      const model = toModel(isReadonlyArray(data) ? data[0] : data);
      if (!model) throw new Error("[mutinybim-web supabase-db] the new model was not saved");
      return model;
    },
    async creationByKey(ownerId, key) {
      const row = await selectOne("model_creations", { select: "*", owner_id: eq(ownerId), creation_key: eq(key) });
      return row ? toModelCreation(row) : null;
    },
    async pendingCreations(ownerId) {
      return (await selectRows("model_creations", { select: "*", owner_id: eq(ownerId), state: eq("reserved"), order: "model_id" })).map(toModelCreation);
    },
    async reserveCreation(input, limit, fork) {
      if (fork && (input.audience || input.starter !== "blank" || input.owner_id !== fork.recipientId)) return "conflict";
      const args = { p_owner: input.owner_id, p_key: input.creation_key, p_model: input.model_id, p_name: input.name,
        p_starter: input.starter, p_hash: input.starter_hash, p_limit: limit };
      if (input.audience?.company_owned && input.audience.organization_role !== "edit") return "conflict";
      const result = input.audience?.company_owned
        ? await optionalRpc("web_reserve_company_model", { ...args, p_team: input.audience.organization_id }) ?? "conflict"
        : fork
        ? await optionalRpc("web_reserve_model_fork", { ...args, ...forkArgs(fork) }) ?? "conflict"
        : input.audience
          ? await rpc("web_reserve_shared_model", { ...args, p_team: input.audience.organization_id, p_role: input.audience.organization_role })
          : await rpc("web_reserve_model_creation", args);
      if (result === "quota" || result === "conflict" || result === "id_used") return result;
      const saved = toModelCreation(result);
      return !!saved.audience?.company_owned === !!input.audience?.company_owned &&
        saved.audience?.organization_id === input.audience?.organization_id &&
        saved.audience?.organization_role === input.audience?.organization_role ? saved : "conflict";
    },
    async finishCreation(ownerId, key, state) {
      return toModelCreation(await rpc("web_finish_model_creation", { p_owner: ownerId, p_key: key, p_state: state }));
    },
    async modelsOf(userId) {
      return (await selectRows("models", { select: "*", owner_id: eq(userId), order: "updated_at.desc" })).flatMap((r) => toModel(r) ?? []);
    },
    async modelById(id) {
      return toModel(await selectOne("models", { select: "*", id: eq(id) }));
    },
    async countModelsOf(userId) {
      return countRows("models", { owner_id: eq(userId) });
    },
    async renameModel(id, name, ownerId) {
      const { data } = await request(`/rest/v1/models?${new URLSearchParams({ id: eq(id), owner_id: eq(ownerId), select: "id" })}`,
        { method: "PATCH", body: { name, updated_at: now() }, prefer: "return=representation" });
      return Array.isArray(data) && data.length === 1;
    },
    async markTemplate(id, ownerId) {
      const { data } = await request(`/rest/v1/models?${new URLSearchParams({ id: eq(id), owner_id: eq(ownerId), select: "id" })}`,
        { method: "PATCH", body: { is_template: true }, prefer: "return=representation" });
      return Array.isArray(data) && data.length === 1;
    },
    async touchModel(id) {
      await request(`/rest/v1/models?${new URLSearchParams({ id: eq(id) })}`, { method: "PATCH", body: { updated_at: now() } });
    },
    async deleteModel(id, ownerId) {
      const { data } = await request(`/rest/v1/models?${new URLSearchParams({ id: eq(id), owner_id: eq(ownerId), select: "id" })}`,
        { method: "DELETE", prefer: "return=representation" });
      return Array.isArray(data) && data.length === 1;
    },

    async accessTo(userId, modelId) {
      return toModelAccess(await rpc("web_access_to", { p_user: userId, p_model: modelId }), userId);
    },
    async sharedWith(userId) {
      const rows = await rpc("web_shared_with", { p_user: userId });
      if (!Array.isArray(rows)) throw new Error("[mutinybim-web supabase-db] expected a shared model list");
      return rows.flatMap((r) => toSharedModel(r) ?? []);
    },
    async modelEditors(modelId) {
      // The same union as web_access_to. PostgREST cannot embed users in a
      // UNION view, so fetch names only for ids granted edit on this model.
      const editors: { id: string; display_name: string }[] = [];
      let after: string | undefined;
      const pageSize = 50;
      for (;;) {
        const rows = await selectRows("model_share_sources", {
          select: "user_id", model_id: eq(modelId), role: eq("edit"), order: "user_id.asc", limit: String(pageSize),
          ...(after ? { user_id: `gt.${after}` } : {}),
        });
        if (!rows.length) break;
        const ids = new Set(rows.flatMap(r => isRecord(r) ? [str(r, "user_id")] : []));
        if (!ids.size) break;
        const people = await selectRows("users", {
          select: "id,display_name", id: `in.(${Array.from(ids, id => JSON.stringify(id)).join(",")})`, order: "id.asc",
        });
        for (const person of people) {
          if (!isRecord(person)) continue;
          const id = str(person, "id");
          if (ids.has(id)) editors.push({ id, display_name: str(person, "display_name") });
        }
        if (rows.length < pageSize) break;
        // A person may be in many teams. Skip every grant for this last id.
        after = [...ids].at(-1);
      }
      return editors;
    },
    async teamGrantsOf(modelId) {
      return readRows(teamGrantSchema, await selectData(request, "team_shares", { select: "role,created_at", model_id: eq(modelId), order: "created_at.asc" }), "team grants");
    },
    async sharesOf(modelId) {
      const rows = await selectRows("model_shares", {
        select: "grant_id,user_id,role,created_at,users!model_shares_user_id_fkey(email,display_name)",
        model_id: eq(modelId),
        order: "created_at.asc",
      });
      const out: ShareRow[] = [];
      for (const r of rows) {
        if (!isRecord(r) || !isRecord(r.users)) continue;
        out.push({
          grant_id: str(r, "grant_id"),
          user_id: str(r, "user_id"),
          email: str(r.users, "email"),
          display_name: str(r.users, "display_name"),
          role: shareRole(r.role),
          created_at: str(r, "created_at"),
        });
      }
      return out;
    },
    async shareHistoryOf(modelId, ownerId, limit) {
      const bounded = Math.max(0, Math.min(200, Math.trunc(limit)));
      if (bounded === 0) return [];
      return readRows(
        shareEventSchema,
        await rpc("web_model_share_events", { p_model: modelId, p_owner: ownerId, p_limit: bounded }),
        "share history",
      );
    },
    async changeShareRole(modelId, userId, ownerId, grantId, role) {
      return (await rpc("web_update_model_share_role", {
        p_model: modelId, p_user: userId, p_owner: ownerId, p_grant: grantId, p_role: role,
      })) === true;
    },
    async share(input) {
      return (await rpc("web_change_model_share", { p_model: input.modelId, p_owner: input.invitedBy, p_user: input.userId, p_role: input.role })) === true;
    },
    async unshare(modelId, userId, ownerId) {
      return (await rpc("web_change_model_share", { p_model: modelId, p_owner: ownerId, p_user: userId, p_role: null })) === true;
    },

    async createAgentKey(input) {
      await request("/rest/v1/agent_keys", {
        method: "POST",
        body: { id: input.id, user_id: input.userId, key_hash: input.keyHash, label: input.label, last4: input.last4, created_at: now() },
      });
    },
    async agentKeysOf(userId) {
      return (await selectRows("agent_keys", { select: "*", user_id: eq(userId), order: "created_at.desc" })).flatMap((r) => toAgentKey(r) ?? []);
    },
    async userByAgentKey(keyHash) {
      const row = await selectOne("agent_keys", { select: "user_id", key_hash: eq(keyHash) });
      if (!isRecord(row) || typeof row.user_id !== "string") return null;
      await request(`/rest/v1/agent_keys?${new URLSearchParams({ key_hash: eq(keyHash) })}`, { method: "PATCH", body: { last_used_at: now() } });
      return userById(row.user_id);
    },
    async agentKeyByHash(keyHash) {
      const key = toAgentKey(await selectOne("agent_keys", { select: "*", key_hash: eq(keyHash) }));
      if (!key) return null;
      const user = await userById(key.user_id);
      if (!user) return null;
      await request(`/rest/v1/agent_keys?${new URLSearchParams({ key_hash: eq(keyHash) })}`, { method: "PATCH", body: { last_used_at: now() } });
      return { key, user };
    },
    async deleteAgentKey(id, userId) {
      await request(`/rest/v1/agent_keys?${new URLSearchParams({ id: eq(id), user_id: eq(userId) })}`, { method: "DELETE" });
    },
    async deleteAgentKeysOf(userId) {
      await request(`/rest/v1/agent_keys?${new URLSearchParams({ user_id: eq(userId) })}`, { method: "DELETE" });
    },

    async oauthClient(provider, redirectUri): Promise<OAuthClientRow | null> {
      const row = await selectOne("oauth_clients", { select: "*", provider: eq(provider), redirect_uri: eq(redirectUri) });
      if (!isRecord(row)) return null;
      return { provider: str(row, "provider"), client_id: str(row, "client_id"), redirect_uri: str(row, "redirect_uri"), registered_at: str(row, "registered_at") };
    },
    async saveOAuthClient(provider, redirectUri, clientId) {
      await request("/rest/v1/oauth_clients?on_conflict=provider,redirect_uri", {
        method: "POST",
        prefer: "resolution=merge-duplicates",
        body: { provider, redirect_uri: redirectUri, client_id: clientId, registered_at: now() },
      });
    },
    async forgetOAuthClient(provider, redirectUri) {
      await request(`/rest/v1/oauth_clients?${new URLSearchParams({ provider: eq(provider), redirect_uri: eq(redirectUri) })}`, { method: "DELETE" });
    },

    async saveAssistantClient(input) {
      await request("/rest/v1/assistant_clients?on_conflict=client_id", {
        method: "POST",
        prefer: "resolution=merge-duplicates",
        body: {
          client_id: input.clientId,
          client_name: input.clientName,
          redirect_uris: input.redirectUris,
          kind: input.kind,
          token_auth_method: input.tokenAuthMethod ?? "none",
          secret_hash: input.secretHash ?? null,
          created_at: now(),
        },
      });
    },
    async assistantClient(clientId) {
      return toAssistantClient(await selectOne("assistant_clients", { select: "*", client_id: eq(clientId) }));
    },
    async countAssistantClients() {
      const { contentRange } = await request("/rest/v1/assistant_clients?select=client_id", { method: "HEAD", prefer: "count=exact" });
      if (!contentRange) return 0;
      const total = contentRange.split("/")[1];
      const parsed = total ? Number(total) : 0;
      return Number.isFinite(parsed) ? parsed : 0;
    },

    async saveAssistantCode(codeHash, code, expiresAt) {
      await request(`/rest/v1/assistant_codes?${new URLSearchParams({ expires_at: `lt.${now()}` })}`, { method: "DELETE" });
      await request("/rest/v1/assistant_codes", {
        method: "POST",
        body: {
          code_hash: codeHash,
          client_id: code.client_id,
          user_id: code.user_id,
          redirect_uri: code.redirect_uri,
          code_challenge: code.code_challenge,
          resource: code.resource,
          scope: code.scope,
          expires_at: expiresAt.toISOString(),
        },
      });
    },
    async takeAssistantCode(codeHash): Promise<AssistantCodeRow | null> {
      const data = await rpc("web_take_assistant_code", { p_code_hash: codeHash });
      const row = isReadonlyArray(data) ? data[0] : data;
      if (!isRecord(row)) return null;
      return {
        client_id: str(row, "client_id"),
        user_id: str(row, "user_id"),
        redirect_uri: str(row, "redirect_uri"),
        code_challenge: str(row, "code_challenge"),
        resource: str(row, "resource"),
        scope: str(row, "scope"),
      };
    },

    async createAssistantGrant(input) {
      await request("/rest/v1/assistant_grants", {
        method: "POST",
        body: {
          id: input.id,
          user_id: input.userId,
          client_id: input.clientId,
          client_name: input.clientName,
          resource: input.resource,
          scope: input.scope,
          access_hash: input.accessHash,
          access_expires_at: input.accessExpiresAt.toISOString(),
          refresh_hash: input.refreshHash,
          refresh_expires_at: input.refreshExpiresAt.toISOString(),
          created_at: now(),
        },
      });
    },
    async assistantGrantByAccess(accessHash) {
      const grant = toGrant(await selectOne("assistant_grants", { select: "*", access_hash: eq(accessHash), access_expires_at: `gt.${now()}` }));
      if (!grant) return null;
      const user = await userById(grant.user_id);
      if (!user) return null;
      await request(`/rest/v1/assistant_grants?${new URLSearchParams({ id: eq(grant.id) })}`, { method: "PATCH", body: { last_used_at: now() } });
      return { grant, user };
    },
    async rotateAssistantRefresh(refreshHash, clientId, next) {
      const data = await rpc("web_rotate_assistant_refresh", {
        p_refresh_hash: refreshHash,
        p_client_id: clientId,
        p_next_access_hash: next.accessHash,
        p_next_access_expires_at: next.accessExpiresAt.toISOString(),
        p_next_refresh_hash: next.refreshHash,
        p_next_refresh_expires_at: next.refreshExpiresAt.toISOString(),
      });
      if (!isRecord(data)) return null;
      if (data.status === "reused") return { reused: true };
      if (data.status !== "ok") return null;
      const grant = toGrant(data.grant);
      return grant ? { grant } : null;
    },
    async assistantGrantsOf(userId) {
      return (await selectRows("assistant_grants", { select: "*", user_id: eq(userId), order: "created_at.desc" })).flatMap((r) => toGrant(r) ?? []);
    },
    async deleteAssistantGrant(id, userId) {
      await request(`/rest/v1/assistant_grants?${new URLSearchParams({ id: eq(id), user_id: eq(userId) })}`, { method: "DELETE" });
    },
    async deleteAssistantGrantsOf(userId) {
      await request(`/rest/v1/assistant_grants?${new URLSearchParams({ user_id: eq(userId) })}`, { method: "DELETE" });
    },
    async revokeAssistantToken(tokenHash) {
      const data = await rpc("web_revoke_assistant_token", { p_token_hash: tokenHash });
      return typeof data === "string" && data.length > 0 ? data : null;
    },
    async assistantGrantExists(id) {
      return (await selectOne("assistant_grants", { select: "id", id: eq(id) })) !== null;
    },

    async saveAssistantApproval(row) {
      await request("/rest/v1/assistant_approvals?on_conflict=id", {
        method: "POST",
        prefer: "resolution=merge-duplicates",
        body: {
          id: row.id,
          user_id: row.user_id,
          client_name: row.client_name,
          model_id: row.model_id,
          model_name: row.model_name,
          summary: row.summary,
          details: row.details,
          kind: row.kind,
          key: row.key,
          state: row.state,
          outcome: row.outcome,
          landing: row.landing ?? null,
          created_at: row.created_at,
        },
      });
    },
    async updateAssistantApproval(row, expected, expectedOutcome) {
      const params = new URLSearchParams({ id: eq(row.id), user_id: eq(row.user_id), state: eq(expected), select: "id" });
      if (expectedOutcome !== undefined) params.set("outcome", eq(expectedOutcome));
      const { data } = await request(`/rest/v1/assistant_approvals?${params}`, {
        method: "PATCH", prefer: "return=representation", body: { state: row.state, outcome: row.outcome, landing: row.landing ?? null },
      });
      return Array.isArray(data) && data.length === 1;
    },
    async assistantApproval(id) {
      return toApproval(await selectOne("assistant_approvals", { select: "*", id: eq(id) }));
    },
    async assistantApprovalsOf(userId, state) {
      return (await selectRows("assistant_approvals", { select: "*", user_id: eq(userId), ...(state ? { state: eq(state) } : {}), order: "created_at.desc" })).flatMap((r) => toApproval(r) ?? []);
    },
    async expireAssistantApprovals(cutoff, dropBefore, outcome) {
      await request(`/rest/v1/assistant_approvals?${new URLSearchParams({ state: eq("waiting"), created_at: `lt.${cutoff}` })}`, {
        method: "PATCH",
        body: { state: "expired", outcome, landing: null },
      });
      await request(`/rest/v1/assistant_approvals?${new URLSearchParams({ created_at: `lt.${dropBefore}` })}`, { method: "DELETE" });
    },

    async saveKeptScript(input) {
      await rpc("web_save_kept_script", {
        p_id: input.id,
        p_user_id: input.userId,
        p_body: input.body,
        p_expires_at: input.expiresAt,
        p_saved_at: Date.now(),
        p_keep: input.keep,
      });
    },
    async keptScript(id, userId) {
      const row = await selectOne("assistant_kept_scripts", { select: "body", id: eq(id), user_id: eq(userId), expires_at: `gt.${Date.now()}` });
      return isRecord(row) ? (row.body ?? null) : null;
    },

    async saveAssistantSession(row) {
      await request("/rest/v1/assistant_sessions?on_conflict=id", {
        method: "POST",
        prefer: "resolution=merge-duplicates",
        body: {
          id: row.id,
          user_id: row.user_id,
          grant_id: row.grant_id,
          family: row.family,
          families: row.families,
          run_id: row.run_id,
          init: row.init,
          created_at: Date.now(),
          last_seen_at: row.last_seen_at,
        },
      });
    },
    async assistantSession(id) {
      return toAssistantSession(await selectOne("assistant_sessions", { select: "*", id: eq(id) }));
    },
    async touchAssistantSession(id, at) {
      await request(`/rest/v1/assistant_sessions?${new URLSearchParams({ id: eq(id) })}`, { method: "PATCH", body: { last_seen_at: at } });
    },
    async deleteAssistantSession(id) {
      await request(`/rest/v1/assistant_sessions?${new URLSearchParams({ id: eq(id) })}`, { method: "DELETE" });
    },
    async deleteAssistantSessionsBefore(cutoff) {
      await request(`/rest/v1/assistant_sessions?${new URLSearchParams({ last_seen_at: `lt.${cutoff}` })}`, { method: "DELETE" });
    },
    async trimAssistantSessions(userId, keep) {
      await rpc("web_trim_assistant_sessions", { p_user_id: userId, p_keep: keep });
    },

    async linkedGrant(userId, provider) {
      return toLinkedGrant(await selectOne("linked_grants", { select: "*", user_id: eq(userId), provider: eq(provider) }));
    },
    async saveLinkedGrant(input) {
      const at = now();
      await request("/rest/v1/linked_grants?on_conflict=user_id,provider", {
        method: "POST",
        prefer: "resolution=merge-duplicates",
        body: {
          user_id: input.userId,
          provider: input.provider,
          client_id: input.clientId,
          access_cipher: input.accessCipher,
          refresh_cipher: input.refreshCipher,
          access_expires_at: input.accessExpiresAt.toISOString(),
          refresh_expires_at: input.refreshExpiresAt.toISOString(),
          state: "ok",
          last_error: null,
          created_at: at,
          updated_at: at,
        },
      });
    },
    async markLinkedReconnect(userId, provider, error) {
      await request(`/rest/v1/linked_grants?${new URLSearchParams({ user_id: eq(userId), provider: eq(provider) })}`, {
        method: "PATCH",
        body: { state: "reconnect", access_cipher: "", refresh_cipher: "", last_error: error.slice(0, 300), updated_at: now() },
      });
      await request(`/rest/v1/linked_models?${new URLSearchParams({ user_id: eq(userId), provider: eq(provider) })}`, { method: "DELETE" });
    },
    async deleteLinkedGrant(userId, provider) {
      await request(`/rest/v1/linked_grants?${new URLSearchParams({ user_id: eq(userId), provider: eq(provider) })}`, { method: "DELETE" });
      await request(`/rest/v1/linked_models?${new URLSearchParams({ user_id: eq(userId), provider: eq(provider) })}`, { method: "DELETE" });
    },
    async linkedModelsOf(userId, provider) {
      return (await selectRows("linked_models", { select: "*", user_id: eq(userId), provider: eq(provider), order: "label.asc" })).flatMap((r) => toLinkedModel(r) ?? []);
    },
    async linkedModelByAlias(userId, aliasId) {
      return toLinkedModel(await selectOne("linked_models", { select: "*", user_id: eq(userId), alias_id: eq(aliasId) }));
    },
    async replaceLinkedModels(userId, provider, rows, newAlias) {
      const payload = rows.map((r) => ({
        alias_id: newAlias(),
        remote_model_id: r.remoteModelId,
        remote_project_id: r.remoteProjectId,
        label: r.label,
        can_edit: r.canEdit,
        open_url: r.openUrl ?? "",
      }));
      const data = await rpc("web_replace_linked_models", { p_user_id: userId, p_provider: provider, p_rows: payload });
      return isReadonlyArray(data) ? data.flatMap((r) => toLinkedModel(r) ?? []) : [];
    },
    async linkedOfferAnswered(userId, provider) {
      return (await selectOne("linked_offers", { select: "user_id", user_id: eq(userId), provider: eq(provider) })) !== null;
    },
    async answerLinkedOffer(userId, provider) {
      await request("/rest/v1/linked_offers?on_conflict=user_id,provider", {
        method: "POST",
        prefer: "resolution=merge-duplicates",
        body: { user_id: userId, provider, answered_at: now() },
      });
    },

    async saveOAuthState(input) {
      await request(`/rest/v1/oauth_states?${new URLSearchParams({ created_at: `lt.${new Date(Date.now() - 15 * 60_000).toISOString()}` })}`, { method: "DELETE" });
      await request("/rest/v1/oauth_states", {
        method: "POST",
        body: { state: input.state, provider: input.provider, code_verifier: input.codeVerifier, return_to: input.returnTo, created_at: now() },
      });
    },
    async takeOAuthState(state): Promise<OAuthStateRow | null> {
      const data = await rpc("web_take_oauth_state", { p_state: state });
      const row = isReadonlyArray(data) ? data[0] : data;
      if (!isRecord(row)) return null;
      return {
        state: str(row, "state"),
        provider: str(row, "provider"),
        code_verifier: str(row, "code_verifier"),
        return_to: str(row, "return_to"),
        created_at: str(row, "created_at"),
      };
    },
  };
}
