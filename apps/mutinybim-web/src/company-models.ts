// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ShareRole } from "./db";
import { hostedCompanyRecovery, sqliteCompanyRecovery, SQLITE_COMPANY_RECOVERY_SCHEMA, type CompanyRecoveryStore } from "./company-recovery";
import { occupiedSlots } from "./model-transfers";
import { authority, can } from "./organization-permissions";
import { type ForkRequest, forkRequests } from "./fork-permissions";
import {
  hostedPersonalShare, hostedCompanyFork, sqlitePersonalShare, sqliteCompanyFork, hostedCompanyAnswer, sqliteCompanyAnswer,
  hostedCompanyCancel, sqliteCompanyCancel, type ChangePersonalShare, type ChangeCompanyFork, type ChangeCompanyAnswer, type ChangeCompanyInvite,
} from "./company-personal-shares";

const binding = z.object({ team: z.string(), name: z.string(), creatorId: z.string(), canManage: z.boolean() });
const offers = z.array(z.object({ team: z.string(), name: z.string(), grantId: z.string(), offeredBy: z.string() }));
const partners = z.array(z.object({ team: z.string(), name: z.string(), grant: z.enum(["view", "edit"]) }));
export type CompanyModel = z.infer<typeof binding>;

export interface CompanyModels extends CompanyRecoveryStore {
  read(actor: string, modelId: string): Promise<CompanyModel | null>;
  list(actor: string): Promise<ReadonlyMap<string, CompanyModel>>;
  custodian(actor: string, team: string): Promise<string | null>;
  adoptionBlocked(actor: string, modelId: string, team: string, limit: number): Promise<boolean>;
  adopt(actor: string, modelId: string, team: string, limit: number): Promise<boolean>;
  offer(actor: string, modelId: string, team: string, grantId: string, active: boolean): Promise<boolean>;
  offers(actor: string, modelId: string): Promise<z.infer<typeof offers>>;
  partners(actor: string, modelId: string): Promise<z.infer<typeof partners>>;
  share(actor: string, modelId: string, team: string, previous: ShareRole | null, grant: ShareRole | null): Promise<boolean>;
  personal: ChangePersonalShare;
  fork: ChangeCompanyFork;
  answerFork: ChangeCompanyAnswer;
  cancelInvite: ChangeCompanyInvite;
  /** Additional inbox entries only. Custodians and recipients already use the personal inbox. */
  requests(actor: string): Promise<readonly ForkRequest[]>;
}

export function hostedCompanyModels(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): CompanyModels {
  async function list(actor: string, modelId: string | null = null) {
    const result = await rpc("web_company_models", { p_actor: actor, p_model: modelId });
    return new Map(Object.entries(z.record(z.string(), binding).parse(result ?? {})));
  }
  return {
    ...hostedCompanyRecovery(rpc),
    list,
    async read(actor, modelId) { return (await list(actor, modelId)).get(modelId) ?? null; },
    async custodian(actor, team) {
      return z.string().nullable().parse(await rpc("web_company_custodian", { p_actor: actor, p_team: team }));
    },
    async adoptionBlocked(actor, modelId, team, limit) {
      return await rpc("web_can_adopt_company_model", { p_actor: actor, p_model: modelId, p_team: team, p_limit: limit }) !== true;
    },
    async adopt(actor, modelId, team, limit) {
      return await rpc("web_adopt_company_model", { p_actor: actor, p_model: modelId, p_team: team, p_limit: limit }) === true;
    },
    async offer(actor, modelId, team, grantId, active) {
      return await rpc("web_offer_company_partner", {
        p_actor: actor, p_model: modelId, p_team: team, p_grant: grantId, p_active: active,
      }) === true;
    },
    async offers(actor, modelId) {
      return offers.parse(await rpc("web_company_partner_offers", { p_actor: actor, p_model: modelId }) ?? []);
    },
    async partners(actor, modelId) {
      return partners.parse(await rpc("web_company_partners", { p_actor: actor, p_model: modelId }) ?? []);
    },
    async share(actor, modelId, team, previous, grant) {
      return await rpc("web_change_company_partner", {
        p_actor: actor, p_model: modelId, p_team: team, p_previous: previous, p_grant: grant,
      }) === true;
    },
    personal: hostedPersonalShare(rpc),
    fork: hostedCompanyFork(rpc),
    answerFork: hostedCompanyAnswer(rpc),
    cancelInvite: hostedCompanyCancel(rpc),
    async requests(actor) {
      return forkRequests.parse(await rpc("web_company_fork_inbox", { p_actor: actor }) ?? []);
    },
  };
}

// A binding protects the existing share. It never grants access on its own.
// Deleting a model still cascades to its binding and all its shares together.
export const SQLITE_COMPANY_SCHEMA = `
CREATE TABLE IF NOT EXISTS company_models (
  model_id TEXT PRIMARY KEY NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  FOREIGN KEY(model_id, team_id) REFERENCES team_shares(model_id, team_id)
);
CREATE INDEX IF NOT EXISTS company_models_team ON company_models(team_id);
${SQLITE_COMPANY_RECOVERY_SCHEMA}

-- A recipient can nominate their own team as a target. Only the source
-- company can grant access, through the ordinary team_shares table.
CREATE TABLE IF NOT EXISTS company_partner_offers (
  grant_id TEXT NOT NULL REFERENCES model_shares(grant_id) ON DELETE CASCADE,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  offered_by TEXT NOT NULL,
  PRIMARY KEY(grant_id,team_id)
);
CREATE INDEX IF NOT EXISTS company_partner_delegate ON company_partner_offers(team_id,offered_by);
CREATE TRIGGER IF NOT EXISTS retire_company_partner_offers AFTER DELETE ON organization_permissions
  WHEN OLD.permission='admin' BEGIN
    DELETE FROM company_partner_offers WHERE team_id=OLD.team_id AND offered_by=OLD.user_id;
  END;
CREATE VIEW IF NOT EXISTS company_offer_targets AS
  SELECT s.model_id, s.grant_id, s.user_id AS offered_by, a.team_id
  FROM model_shares s JOIN company_models c ON c.model_id=s.model_id
  JOIN models m ON m.id=s.model_id AND NOT m.is_template
  JOIN users u ON u.id=s.user_id AND u.email_confirmed_at IS NOT NULL
  JOIN organization_authority a ON a.user_id=s.user_id AND a.team_id<>c.team_id
  WHERE (a.role='owner' OR a.rights='admin')
    AND NOT EXISTS (SELECT 1 FROM model_transfers WHERE model_id=s.model_id AND state='open');
CREATE VIEW IF NOT EXISTS live_company_offers AS
  SELECT x.* FROM company_offer_targets x JOIN company_partner_offers USING(grant_id,team_id,offered_by);

CREATE TRIGGER IF NOT EXISTS protect_company_share BEFORE UPDATE OF role ON team_shares
  WHEN NEW.role <> 'edit' AND EXISTS (SELECT 1 FROM company_models WHERE model_id=OLD.model_id AND team_id=OLD.team_id)
  BEGIN SELECT RAISE(ABORT,'The owning company keeps edit access'); END;
CREATE TRIGGER IF NOT EXISTS protect_company_model BEFORE UPDATE OF owner_id ON models
  WHEN NEW.owner_id <> OLD.owner_id AND EXISTS (SELECT 1 FROM company_models WHERE model_id=OLD.id)
  BEGIN SELECT RAISE(ABORT,'A company model cannot be transferred'); END;
CREATE TRIGGER IF NOT EXISTS protect_company_custodian BEFORE UPDATE OF owner_id ON teams
  WHEN NEW.owner_id <> OLD.owner_id AND EXISTS (SELECT 1 FROM company_models WHERE team_id=OLD.id)
  BEGIN SELECT RAISE(ABORT,'Company model custody must be maintained'); END;
`;

export function companyMembership(db: DatabaseSync, actor: string, team: string) {
  const row = db.prepare(`SELECT t.owner_id, r.created_at FROM teams t JOIN organization_roster r ON t.id=r.team_id
    JOIN users u ON u.id=r.user_id WHERE r.user_id=? AND r.team_id=? AND u.email_confirmed_at IS NOT NULL`).get(actor, team);
  return row && { custodian: z.string().parse(row.owner_id), since: z.string().parse(row.created_at) };
}

function bindings(db: DatabaseSync, actor: string, modelId: string | null) {
  const rows = db.prepare(`SELECT c.model_id, c.team_id AS team, t.name, c.created_by, a.role, a.rights, s.policy, u.email_confirmed_at
    FROM company_models c JOIN teams t ON t.id=c.team_id JOIN users u ON u.id=$actor
    LEFT JOIN organization_authority a ON a.team_id=c.team_id AND a.user_id=u.id
    LEFT JOIN organization_role_settings s ON s.team_id=c.team_id
    WHERE (${modelId === null ? "1" : "c.model_id=$model"})
      AND (a.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM model_share_sources g WHERE g.model_id=c.model_id AND g.user_id=u.id))`)
    .all(modelId === null ? { $actor: actor } : { $actor: actor, $model: modelId });
  return new Map(rows.map(row => {
    const member = row.role && authority.parse({
      role: row.role, rights: row.rights, policy: row.policy && (JSON.parse(z.string().parse(row.policy)) as unknown),
    });
    return [z.string().parse(row.model_id), binding.parse({
      team: row.team, name: row.name, creatorId: member ? row.created_by : "",
      canManage: !!member && !!row.email_confirmed_at && can(member, "admin"),
    })] as const;
  }));
}

function canManageCompany(db: DatabaseSync, actor: string, modelId: string) {
  return bindings(db, actor, modelId).get(modelId)?.canManage === true;
}

export function sqliteCompanyModels(db: DatabaseSync, write: <T>(body: () => T) => T): CompanyModels {
  function adoption(actor: string, modelId: string, team: string, limit: number) {
    const custodian = companyMembership(db, actor, team)?.custodian;
    if (!custodian || !Number.isInteger(limit) || limit < 0 || (actor !== custodian && occupiedSlots(db, custodian) >= limit)) return null;
    // Do not let normal handover triggers silently cancel invitations,
    // delegation or fork rights, or detach an independent copy.
    const model = db.prepare(`SELECT COALESCE(r.owner_id,m.owner_id) AS creator FROM models m
      JOIN team_shares s ON s.model_id=m.id AND s.team_id=$team AND s.role='edit'
      LEFT JOIN model_creations r ON r.model_id=m.id WHERE m.id=$id AND m.owner_id=$actor AND NOT m.is_template
      AND NOT EXISTS (SELECT 1 FROM company_models WHERE model_id=m.id)
      AND NOT EXISTS (SELECT 1 FROM model_transfers WHERE model_id=m.id AND state='open')
      AND NOT EXISTS (SELECT 1 FROM model_shares WHERE model_id=m.id AND user_id=$custodian)
      AND NOT EXISTS (SELECT 1 FROM model_invitations WHERE model_id=m.id AND state='open')
      AND NOT EXISTS (SELECT 1 FROM organization_delegations WHERE model_id=m.id)
      AND NOT EXISTS (SELECT 1 FROM model_fork_origins WHERE copy_id=m.id OR model_id=m.id)
      AND NOT EXISTS (SELECT 1 FROM model_fork_permissions WHERE model_id=m.id AND active=1)
      AND NOT EXISTS (SELECT 1 FROM model_fork_requests WHERE model_id=m.id AND state='pending')`)
      .get({ $team: team, $id: modelId, $actor: actor, $custodian: custodian });
    if (!model) return null;
    return { custodian, creator: z.string().parse(model.creator) };
  }
  function bind(modelId: string, team: string, plan: { custodian: string; creator: string }) {
    db.prepare("UPDATE models SET owner_id=? WHERE id=?").run(plan.custodian, modelId);
    db.prepare("INSERT INTO company_models(model_id, team_id, created_by) VALUES (?,?,?)").run(modelId, team, plan.creator);
  }
  return {
    ...sqliteCompanyRecovery(db, write, adoption, bind),
    async adoptionBlocked(actor, modelId, team, limit) { return !adoption(actor, modelId, team, limit); },
    async read(actor, modelId) { return bindings(db, actor, modelId).get(modelId) ?? null; },
    async list(actor) { return bindings(db, actor, null); },
    async custodian(actor, team) { return companyMembership(db, actor, team)?.custodian ?? null; },
    async adopt(actor, modelId, team, limit) {
      return write(() => {
        const plan = adoption(actor, modelId, team, limit);
        if (!plan) return false;
        bind(modelId, team, plan);
        return true;
      });
    },
    async offer(actor, modelId, team, grantId, active) {
      return write(() => {
        if (!db.prepare(`SELECT 1 FROM company_offer_targets WHERE model_id=? AND team_id=? AND grant_id=? AND offered_by=?`)
          .get(modelId, team, grantId, actor)) return false;
        const sql = active
          ? "INSERT INTO company_partner_offers(grant_id,team_id,offered_by) VALUES(?,?,?) ON CONFLICT DO NOTHING"
          : "DELETE FROM company_partner_offers WHERE grant_id=? AND team_id=? AND offered_by=?";
        return db.prepare(sql).run(grantId, team, actor).changes === 1;
      });
    },
    async offers(actor, modelId) {
      const manager = canManageCompany(db, actor, modelId);
      return offers.parse(db.prepare(`SELECT x.team_id AS team,t.name,x.grant_id AS grantId,x.offered_by AS offeredBy
        FROM live_company_offers x JOIN teams t ON t.id=x.team_id WHERE x.model_id=? AND (? OR x.offered_by=?)
        ORDER BY t.name,t.id,x.grant_id`).all(modelId, Number(manager), actor));
    },
    async partners(actor, modelId) {
      if (!canManageCompany(db, actor, modelId)) return [];
      return partners.parse(db.prepare(`SELECT t.id AS team,t.name,s.role AS 'grant' FROM team_shares s
        JOIN teams t ON t.id=s.team_id WHERE s.model_id=? ORDER BY t.name,t.id`).all(modelId));
    },
    async share(actor, modelId, team, previous, grant) {
      return write(() => {
        const company = bindings(db, actor, modelId).get(modelId);
        if (!company?.canManage || company.team === team || previous === grant) return false;
        const row = db.prepare("SELECT role FROM team_shares WHERE model_id=? AND team_id=?").get(modelId, team);
        if ((row?.role ?? null) !== previous) return false;
        if (grant === null) return db.prepare("DELETE FROM team_shares WHERE model_id=? AND team_id=?").run(modelId, team).changes === 1;
        // Narrowing an existing grant is safe even after leaving the partner.
        if (!(previous === "edit" && grant === "view") && !companyMembership(db, actor, team) &&
            !db.prepare("SELECT 1 FROM live_company_offers WHERE model_id=? AND team_id=?").get(modelId, team)) return false;
        db.prepare(`INSERT INTO team_shares(model_id,team_id,role,shared_by,created_at) VALUES (?,?,?,?,?)
          ON CONFLICT(model_id,team_id) DO UPDATE SET role=excluded.role,shared_by=excluded.shared_by,created_at=excluded.created_at`)
          .run(modelId, team, grant, actor, new Date().toISOString());
        return true;
      });
    },
    personal: sqlitePersonalShare(db, write, canManageCompany),
    fork: sqliteCompanyFork(db, write, canManageCompany),
    answerFork: sqliteCompanyAnswer(db, write, canManageCompany),
    cancelInvite: sqliteCompanyCancel(db, write, canManageCompany),
    async requests(actor) {
      return forkRequests.parse(db.prepare(`SELECT r.id,r.model_id AS modelId,r.owner_id AS ownerId,r.grant_id AS grantId,
          r.recipient_id AS recipientId,r.revision,r.state FROM model_fork_requests r
        JOIN company_models c ON c.model_id=r.model_id
        JOIN organization_authority a ON a.team_id=c.team_id AND a.user_id=$actor
        JOIN users u ON u.id=a.user_id AND u.email_confirmed_at IS NOT NULL
        JOIN models m ON m.id=r.model_id AND m.owner_id=r.owner_id
        JOIN model_shares s ON s.grant_id=r.grant_id AND s.model_id=r.model_id AND s.user_id=r.recipient_id
        WHERE r.state='pending' AND $actor NOT IN (r.owner_id,r.recipient_id)
          AND (a.role='owner' OR a.rights='admin') ORDER BY r.id`).all({ $actor: actor }));
    },
  };
}
