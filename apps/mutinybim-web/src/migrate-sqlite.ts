/**
 * One-shot, idempotent migration of app metadata from local SQLite (`<dataDir>/accounts.sqlite`)
 * into Supabase Postgres (PostgREST). Run when moving an existing deployment off SQLite:
 *
 *   node --import tsx apps/mutinybim-web/src/migrate-sqlite.ts [--dry-run] [--sqlite=/path/to/accounts.sqlite]
 *
 * Reads `MUTINYBIM_WEB_DATA` (default `./mutinybim-web-data`), `MUTINYBIM_WEB_SUPABASE_URL`,
 * and `MUTINYBIM_WEB_SUPABASE_SECRET_KEY`. Finish all copy passes before enabling writes
 * on Postgres. A later pass can restore a share deleted on the destination.
 * If a user email already exists in Postgres under a different UUID (e.g. from an earlier
 * OAuth sign-in), foreign keys on copied models, identities, shares, files, keys, scripts and
 * grants are remapped to the existing Postgres user id ONLY when both the SQLite row and the
 * destination Postgres account have confirmed that email address. Unconfirmed duplicate-email
 * accounts are skipped rather than merged so an unverified registration cannot take over or
 * inject credentials into an existing account. Email confirmation follows the original user id
 * and address, and an existing destination confirmation is preserved.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { rolePolicy } from "./organization-permissions";
import type { Fetch } from "./oauth";

export interface MigrateOptions {
  readonly sqlitePath: string;
  readonly supabaseUrl: string;
  readonly secretKey: string;
  readonly dryRun?: boolean;
  readonly fetchImpl?: Fetch;
}

export interface MigrateSummary {
  readonly tables: Readonly<Record<string, number>>;
  readonly remappedUsers: number;
  readonly skippedUnconfirmedUsers: number;
  readonly dryRun: boolean;
}

type Row = Record<string, unknown>;

const TIMEOUT_MS = 15_000;

function readTable(db: DatabaseSync, table: string, projection = "*"): Row[] {
  const exists = db.prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) return [];
  return db.prepare(`SELECT ${projection} FROM ${table}`).all() as Row[];
}

function asIsoOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

/** A table's rows with one JSON column read. Damaged JSON stops the copy: saving an empty value in its place would lose what was there. */
function readJsonTable(db: DatabaseSync, table: string, idColumn: string, column: string, whenMissing: unknown): Row[] {
  // node:sqlite can truncate TEXT at a NUL or replace invalid characters. Parse the original
  // bytes in the database encoding. A BLOB in a TEXT column is not a JSON string either.
  const decoder = new TextDecoder(String(db.prepare("PRAGMA encoding").get()?.encoding), { fatal: true, ignoreBOM: true });
  return readTable(db, table, `*, CAST(${column} AS BLOB) AS jsonBytes`).map(({ jsonBytes, ...row }) => {
    if (row[column] === null) return { ...row, [column]: whenMissing };
    if (typeof row[column] === "string" && ArrayBuffer.isView(jsonBytes)) {
      try {
        return { ...row, [column]: JSON.parse(decoder.decode(jsonBytes)) as unknown };
      } catch {
        // Suppress the parser's message, which can quote a private value.
      }
    }
    throw new Error(`${table}.${column} holds damaged JSON in the row with ${idColumn} ${JSON.stringify(String(row[idColumn]))}. This run copied nothing. Repair or delete that row in the SQLite file, then run the copy again.`);
  });
}

function remap(map: ReadonlyMap<string, string>, id: unknown): string | null {
  if (typeof id !== "string") return null;
  return map.get(id) ?? id;
}

export async function migrateSqliteToSupabase(options: MigrateOptions): Promise<MigrateSummary> {
  if (!existsSync(options.sqlitePath)) {
    throw new Error(`SQLite database not found at ${options.sqlitePath}`);
  }
  const baseUrl = options.supabaseUrl.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const dryRun = Boolean(options.dryRun);

  async function request(endpoint: string, init: { method?: string; body?: unknown; prefer?: string } = {}): Promise<unknown> {
    const headers: Record<string, string> = {
      apikey: options.secretKey,
      authorization: `Bearer ${options.secretKey}`,
      accept: "application/json",
    };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.prefer) headers.prefer = init.prefer;
    const response = await fetchImpl(`${baseUrl}${endpoint}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Supabase PostgREST ${init.method ?? "GET"} ${endpoint} failed (${response.status}): ${text.slice(0, 300)}`);
    }
    if (!text) return null;
    return JSON.parse(text) as unknown;
  }

  async function upsertBatch(table: string, onConflict: string, rows: readonly Row[]): Promise<number> {
    if (rows.length === 0) return 0;
    if (dryRun) return rows.length;
    const CHUNK = 200;
    for (let i = 0; i < rows.length; i += CHUNK) {
      await request(`/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
        method: "POST",
        body: rows.slice(i, i + CHUNK),
        prefer: "resolution=ignore-duplicates,return=minimal",
      });
    }
    return rows.length;
  }

  const sqlite = new DatabaseSync(options.sqlitePath, { readOnly: true });
  try {
    // Importing only the custodian and grant would silently turn company
    // models into personal models and let the custodian transfer them away.
    if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='company_models'").get() &&
        (sqlite.prepare("SELECT 1 FROM company_models LIMIT 1").get() ||
         sqlite.prepare("SELECT 1 FROM model_creations WHERE company_custodian IS NOT NULL LIMIT 1").get())) {
      throw new Error("This importer cannot preserve company ownership. Nothing has been copied.");
    }
    if (["organization_co_owners", "company_model_recoveries", "organization_owner_settings",
      "organization_owner_events", "organization_owner_recovery_access", "company_owner_recoveries"].some(table =>
      sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) &&
      sqlite.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())) {
      throw new Error("This importer cannot preserve company co-owners or recovery history. Nothing has been copied.");
    }
    // Read these before anything is written, so a damaged row can't leave a copy half done.
    const assistantClients = readJsonTable(sqlite, "assistant_clients", "client_id", "redirect_uris", []);
    const keptScripts = readJsonTable(sqlite, "assistant_kept_scripts", "id", "body", {});
    const counts: Record<string, number> = {};
    const userIdMap = new Map<string, string>();
    const skippedUserIds = new Set<string>();
    const skippedModelIds = new Set<string>();
    const skippedTeamIds = new Set<string>();
    const nowIso = new Date().toISOString();

    const isSkippedUser = (value: unknown): boolean => typeof value === "string" && skippedUserIds.has(value);
    const remapOrNullIfSkipped = (value: unknown): string | null => {
      if (typeof value !== "string" || skippedUserIds.has(value)) return null;
      return userIdMap.get(value) ?? value;
    };

    // 1. Users — merge by lowercase email ONLY when the account UUID matches or both
    //    the SQLite row and the existing Postgres account have confirmed that email.
    const existingUsersRaw = await request("/rest/v1/users?select=id,email,password_hash,email_confirmed_at");
    const existingByEmail = new Map<string, { id: string; email: string; passwordHash: string | null; emailConfirmedAt: string | null }>();
    if (Array.isArray(existingUsersRaw)) {
      for (const row of existingUsersRaw) {
        if (row && typeof row === "object" && typeof (row as Row).email === "string" && typeof (row as Row).id === "string") {
          const r = row as Row;
          existingByEmail.set(String(r.email).toLowerCase(), {
            id: String(r.id),
            email: String(r.email),
            passwordHash: typeof r.password_hash === "string" ? r.password_hash : null,
            emailConfirmedAt: asIsoOrNull(r.email_confirmed_at),
          });
        }
      }
    }

    const usersToInsert: Row[] = [];
    for (const u of readTable(sqlite, "users")) {
      const id = String(u.id);
      const email = String(u.email).trim().toLowerCase();
      const confirmedAt = asIsoOrNull(u.email_confirmed_at);
      const existing = existingByEmail.get(email);
      if (existing) {
        if (existing.id !== id) {
          if (!confirmedAt || !existing.emailConfirmedAt) {
            skippedUserIds.add(id);
            console.warn("[mutinybim-web] skipping email-only merge for unconfirmed account", {
              sqliteUserId: id,
              existingUserId: existing.id,
              sqliteConfirmed: confirmedAt !== null,
              postgresConfirmed: existing.emailConfirmedAt !== null,
            });
            continue;
          }
          userIdMap.set(id, existing.id);
        }
        // An email-only remap must not confirm a different destination account.
        if (existing.id === id && confirmedAt && !dryRun) {
          const query = new URLSearchParams({ id: `eq.${id}`, email: `eq.${existing.email}`, email_confirmed_at: "is.null" });
          await request(`/rest/v1/users?${query}`, {
            method: "PATCH",
            body: { email_confirmed_at: confirmedAt },
            prefer: "return=minimal",
          });
        }
        if (!existing.passwordHash && typeof u.password_hash === "string" && u.password_hash && !dryRun) {
          await request(`/rest/v1/users?id=eq.${encodeURIComponent(existing.id)}`, {
            method: "PATCH",
            body: { password_hash: u.password_hash },
            prefer: "return=minimal",
          });
        }
      } else {
        usersToInsert.push({
          id,
          email,
          email_confirmed_at: confirmedAt,
          display_name: String(u.display_name ?? email.split("@")[0] ?? "User"),
          password_hash: typeof u.password_hash === "string" ? u.password_hash : null,
          color_scheme: u.color_scheme === "light" || u.color_scheme === "dark" ? u.color_scheme : "system",
          created_at: asIsoOrNull(u.created_at) ?? nowIso,
        });
      }
    }
    counts.users = await upsertBatch("users", "id", usersToInsert);

    // 2. Identities
    counts.identities = await upsertBatch(
      "identities",
      "provider,subject",
      readTable(sqlite, "identities")
        .filter((r) => !isSkippedUser(r.user_id))
        .map((r) => ({
          provider: String(r.provider),
          subject: String(r.subject),
          user_id: remap(userIdMap, r.user_id),
          created_at: asIsoOrNull(r.created_at) ?? nowIso,
        })),
    );

    // 3. Unexpired sessions
    counts.sessions = await upsertBatch(
      "sessions",
      "token_hash",
      readTable(sqlite, "sessions")
        .filter((r) => typeof r.expires_at === "string" && r.expires_at > nowIso && !isSkippedUser(r.user_id))
        .map((r) => ({
          token_hash: String(r.token_hash),
          user_id: remap(userIdMap, r.user_id),
          created_at: asIsoOrNull(r.created_at) ?? nowIso,
          expires_at: String(r.expires_at),
          via: typeof r.via === "string" && r.via ? r.via : "password",
        })),
    );

    // 4. Models
    const modelsToInsert: Row[] = [];
    for (const r of readTable(sqlite, "models")) {
      if (isSkippedUser(r.owner_id)) {
        skippedModelIds.add(String(r.id));
        continue;
      }
      modelsToInsert.push({
        id: String(r.id),
        owner_id: remap(userIdMap, r.owner_id),
        name: String(r.name),
        created_at: asIsoOrNull(r.created_at) ?? nowIso,
        updated_at: asIsoOrNull(r.updated_at) ?? nowIso,
        // A file from before templates has no such column.
        is_template: r.is_template === 1,
      });
    }
    counts.models = await upsertBatch("models", "id", modelsToInsert);

    counts.model_creations = await upsertBatch(
      "model_creations", "owner_id,creation_key",
      readTable(sqlite, "model_creations")
        .filter((r) => !isSkippedUser(r.owner_id))
        .map((r) => ({ ...r, owner_id: remap(userIdMap, r.owner_id) })),
    );

    // 5. Model shares
    counts.model_shares = await upsertBatch(
      "model_shares",
      "model_id,user_id",
      readTable(sqlite, "model_shares")
        .filter((r) => !skippedModelIds.has(String(r.model_id)) && !isSkippedUser(r.user_id))
        .map((r) => ({
          model_id: String(r.model_id),
          user_id: remap(userIdMap, r.user_id),
          role: r.role === "view" ? "view" : "edit",
          invited_by: r.invited_by === null ? null : remapOrNullIfSkipped(r.invited_by),
          ...(typeof r.grant_id === "string" ? { grant_id: r.grant_id } : {}),
          created_at: asIsoOrNull(r.created_at) ?? nowIso,
        })),
    );

    counts.model_share_events = await upsertBatch(
      "model_share_events",
      "id",
      readTable(sqlite, "model_share_events")
        .filter((r) => !skippedModelIds.has(String(r.model_id)))
        .sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0))
        .map(({ seq: _seq, ...r }) => ({
          ...r,
          target_user_id: r.target_user_id === null || r.target_user_id === undefined ? null : remapOrNullIfSkipped(r.target_user_id),
          actor_user_id: r.actor_user_id === null || r.actor_user_id === undefined ? null : remapOrNullIfSkipped(r.actor_user_id),
          recorded_at: asIsoOrNull(r.recorded_at) ?? nowIso,
        })),
    );

    counts.model_transfers = await upsertBatch(
      "model_transfers",
      "id",
      readTable(sqlite, "model_transfers")
        .filter((r) => !skippedModelIds.has(String(r.model_id)) && !isSkippedUser(r.sender_id) && !isSkippedUser(r.recipient_id))
        .map((r) => ({
          ...r, sender_id: remap(userIdMap, r.sender_id), recipient_id: remap(userIdMap, r.recipient_id),
        })),
    );

    // Invitations keep their link digests, so a link sent before the move still opens the same invitation.
    counts.model_invitations = await upsertBatch(
      "model_invitations",
      "id",
      readTable(sqlite, "model_invitations")
        .filter((r) => !skippedModelIds.has(String(r.model_id)) && !isSkippedUser(r.invited_by))
        .map((r) => ({
          ...r, invited_by: remap(userIdMap, r.invited_by), answered_by: r.answered_by === null ? null : remapOrNullIfSkipped(r.answered_by),
        })),
    );

    // Rows only: the files themselves stay where they are in the data folder, under the folder of the account that made them.
    counts.model_files = await upsertBatch(
      "model_files",
      "id",
      readTable(sqlite, "model_files")
        .filter((r) => !skippedModelIds.has(String(r.model_id)))
        .map((r) => ({
          ...r, created_by: r.created_by === null ? null : remapOrNullIfSkipped(r.created_by),
        })),
    );

    // Recipient-specific issued sheet grants keep their token digests and linked source revisions.
    counts.issued_sheet_shares = await upsertBatch(
      "issued_sheet_shares",
      "id",
      readTable(sqlite, "issued_sheet_shares")
        .filter((r) => !skippedModelIds.has(String(r.model_id)) && !isSkippedUser(r.granted_by))
        .map((r) => {
          let linked: unknown = [];
          if (typeof r.linked_source_revisions === "string") {
            try { linked = JSON.parse(r.linked_source_revisions) as unknown; }
            catch { linked = []; }
          } else if (Array.isArray(r.linked_source_revisions)) {
            linked = r.linked_source_revisions;
          }
          return {
            ...r,
            linked_source_revisions: linked,
            granted_by: remap(userIdMap, r.granted_by),
            revoked_by: r.revoked_by === null || r.revoked_by === undefined ? null : remapOrNullIfSkipped(r.revoked_by),
          };
        }),
    );

    const teamsToInsert: Row[] = [];
    for (const r of readTable(sqlite, "teams")) {
      if (isSkippedUser(r.owner_id) || isSkippedUser(r.created_by)) {
        skippedTeamIds.add(String(r.id));
        continue;
      }
      teamsToInsert.push({
        ...r, owner_id: remap(userIdMap, r.owner_id), created_by: remap(userIdMap, r.created_by),
      });
    }
    counts.teams = await upsertBatch("teams", "id", teamsToInsert);
    const members = readTable(sqlite, "team_members")
      .filter((r) => !skippedTeamIds.has(String(r.team_id)) && !isSkippedUser(r.user_id) && !isSkippedUser(r.added_by));
    const memberKey = (r: Row) => JSON.stringify([r.team_id, r.user_id]);
    const includedMembers = new Set(members.map(memberKey));
    counts.team_members = await upsertBatch(
      "team_members", "team_id,user_id",
      members.map((r) => ({
        ...r, user_id: remap(userIdMap, r.user_id), added_by: remap(userIdMap, r.added_by),
      })),
    );
    counts.organization_role_settings = await upsertBatch(
      "organization_role_settings", "team_id",
      readTable(sqlite, "organization_role_settings")
        .filter((r) => !skippedTeamIds.has(String(r.team_id)))
        .map((r) => ({ ...r, policy: rolePolicy.parse(JSON.parse(String(r.policy))) })),
    );
    counts.organization_permissions = await upsertBatch(
      "organization_permissions", "team_id,user_id,permission",
      readTable(sqlite, "organization_permissions")
        .filter((r) => includedMembers.has(memberKey(r)))
        .map((r) => ({ ...r, user_id: remap(userIdMap, r.user_id) })),
    );
    counts.organization_invitations = await upsertBatch(
      "organization_invitations", "team_id,email",
      readTable(sqlite, "organization_invitations")
        .filter((r) => !skippedTeamIds.has(String(r.team_id)) && !isSkippedUser(r.invited_by))
        .map((r) => ({ ...r, invited_by: remap(userIdMap, r.invited_by) })),
    );
    const shares = readTable(sqlite, "team_shares")
      .filter((r) => !skippedModelIds.has(String(r.model_id)) && !skippedTeamIds.has(String(r.team_id)) && !isSkippedUser(r.shared_by));
    const shareKey = (r: Row) => JSON.stringify([r.model_id, r.team_id]);
    const includedShares = new Set(shares.map(shareKey));
    counts.team_shares = await upsertBatch(
      "team_shares", "model_id,team_id",
      shares.map((r) => ({ ...r, shared_by: remap(userIdMap, r.shared_by) })),
    );
    counts.organization_delegations = await upsertBatch(
      "organization_delegations", "model_id,team_id",
      readTable(sqlite, "organization_delegations")
        .filter((r) => includedShares.has(shareKey(r))),
    );

    // 6. Dynamically registered OAuth clients
    counts.oauth_clients = await upsertBatch(
      "oauth_clients",
      "provider,redirect_uri",
      readTable(sqlite, "oauth_clients").map((r) => ({
        provider: String(r.provider),
        redirect_uri: String(r.redirect_uri),
        client_id: String(r.client_id),
        registered_at: asIsoOrNull(r.registered_at) ?? nowIso,
      })),
    );

    // 7. Agent keys
    counts.agent_keys = await upsertBatch(
      "agent_keys",
      "id",
      readTable(sqlite, "agent_keys")
        .filter((r) => !isSkippedUser(r.user_id))
        .map((r) => ({
          id: String(r.id),
          user_id: remap(userIdMap, r.user_id),
          key_hash: String(r.key_hash),
          label: String(r.label),
          last4: String(r.last4),
          created_at: asIsoOrNull(r.created_at) ?? nowIso,
          last_used_at: asIsoOrNull(r.last_used_at),
        })),
    );

    // 8. Assistant OAuth clients
    counts.assistant_clients = await upsertBatch(
      "assistant_clients",
      "client_id",
      assistantClients.map((r) => ({
        client_id: String(r.client_id),
        client_name: String(r.client_name),
        redirect_uris: r.redirect_uris,
        kind: r.kind === "metadata" ? "metadata" : "registered",
        token_auth_method:
          r.token_auth_method === "client_secret_post" || r.token_auth_method === "client_secret_basic"
            ? r.token_auth_method
            : "none",
        secret_hash: typeof r.secret_hash === "string" ? r.secret_hash : null,
        created_at: asIsoOrNull(r.created_at) ?? nowIso,
      })),
    );

    // 9. Assistant grants
    counts.assistant_grants = await upsertBatch(
      "assistant_grants",
      "id",
      readTable(sqlite, "assistant_grants")
        .filter((r) => !isSkippedUser(r.user_id))
        .map((r) => ({
          id: String(r.id),
          user_id: remap(userIdMap, r.user_id),
          client_id: String(r.client_id),
          client_name: String(r.client_name),
          resource: String(r.resource),
          scope: String(r.scope),
          access_hash: String(r.access_hash),
          access_expires_at: String(r.access_expires_at),
          refresh_hash: String(r.refresh_hash),
          previous_refresh_hash: typeof r.previous_refresh_hash === "string" ? r.previous_refresh_hash : null,
          refresh_expires_at: String(r.refresh_expires_at),
          created_at: asIsoOrNull(r.created_at) ?? nowIso,
          last_used_at: asIsoOrNull(r.last_used_at),
        })),
    );

    // 10. Kept scripts
    counts.assistant_kept_scripts = await upsertBatch(
      "assistant_kept_scripts",
      "id",
      keptScripts
        .filter((r) => !isSkippedUser(r.user_id))
        .map((r) => ({
          id: String(r.id),
          user_id: remap(userIdMap, r.user_id),
          body: r.body,
          expires_at: Number(r.expires_at),
          saved_at: Number(r.saved_at),
        })),
    );

    // 11. Linked host grants, cached models, and offers
    counts.linked_grants = await upsertBatch(
      "linked_grants",
      "user_id,provider",
      readTable(sqlite, "linked_grants")
        .filter((r) => !isSkippedUser(r.user_id))
        .map((r) => ({
          user_id: remap(userIdMap, r.user_id),
          provider: String(r.provider),
          client_id: String(r.client_id),
          access_cipher: String(r.access_cipher),
          refresh_cipher: String(r.refresh_cipher),
          access_expires_at: String(r.access_expires_at),
          refresh_expires_at: String(r.refresh_expires_at),
          state: r.state === "reconnect" ? "reconnect" : "ok",
          last_error: typeof r.last_error === "string" ? r.last_error : null,
          created_at: asIsoOrNull(r.created_at) ?? nowIso,
          updated_at: asIsoOrNull(r.updated_at) ?? nowIso,
        })),
    );

    counts.linked_models = await upsertBatch(
      "linked_models",
      "user_id,provider,remote_model_id",
      readTable(sqlite, "linked_models")
        .filter((r) => !isSkippedUser(r.user_id))
        .map((r) => ({
          alias_id: String(r.alias_id),
          user_id: remap(userIdMap, r.user_id),
          provider: String(r.provider),
          remote_model_id: String(r.remote_model_id),
          remote_project_id: String(r.remote_project_id),
          label: String(r.label),
          can_edit: asBool(r.can_edit),
          open_url: typeof r.open_url === "string" ? r.open_url : null,
          seen_at: asIsoOrNull(r.seen_at) ?? nowIso,
        })),
    );

    counts.linked_offers = await upsertBatch(
      "linked_offers",
      "user_id,provider",
      readTable(sqlite, "linked_offers")
        .filter((r) => !isSkippedUser(r.user_id))
        .map((r) => ({
          user_id: remap(userIdMap, r.user_id),
          provider: String(r.provider),
          answered_at: asIsoOrNull(r.answered_at) ?? nowIso,
        })),
    );

    return { tables: counts, remappedUsers: userIdMap.size, skippedUnconfirmedUsers: skippedUserIds.size, dryRun };
  } finally {
    sqlite.close();
  }
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const dataDir = path.resolve(process.env.MUTINYBIM_WEB_DATA ?? "mutinybim-web-data");
  const sqliteArg = process.argv.find((a) => a.startsWith("--sqlite="))?.slice("--sqlite=".length);
  const sqlitePath = sqliteArg ? path.resolve(sqliteArg) : path.join(dataDir, "accounts.sqlite");
  const supabaseUrl = process.env.MUTINYBIM_WEB_SUPABASE_URL?.trim();
  const secretKey = process.env.MUTINYBIM_WEB_SUPABASE_SECRET_KEY?.trim();
  if (!supabaseUrl || !secretKey) {
    console.error("Set MUTINYBIM_WEB_SUPABASE_URL and MUTINYBIM_WEB_SUPABASE_SECRET_KEY before running migrate-sqlite.");
    process.exit(1);
  }
  const summary = await migrateSqliteToSupabase({ sqlitePath, supabaseUrl, secretKey, dryRun });
  console.log("[mutinybim-web] sqlite -> supabase migration complete", summary);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error("[mutinybim-web] sqlite -> supabase migration failed:", err);
    process.exit(1);
  });
}
