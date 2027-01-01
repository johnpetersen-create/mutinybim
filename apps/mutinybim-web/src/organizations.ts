// An organization is one reusable roster. Existing team shares remain the
// single source of model permissions for the editor, files and assistants.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ShareRole } from "./db";
import { assignableRole, authority, can, canAssign, canRemove, permissions, roleOf, rolePolicy, type RolePolicy, version } from "./organization-permissions";

const access = z.enum(["view", "edit"]);
const directory = z.looseObject({
  groups: z.array(z.looseObject({
    id: z.string(), name: z.string(), owner: z.string(), size: z.number(),
    // A pre-migration hosted server omits delegation. Keep existing controls
    // usable during an upgrade without offering any new authority.
    primaryOwner: z.string().optional(), primaryOwnerId: z.string().nullable().optional(),
    ownerRecovery: z.boolean().optional(), ownerRecoveryAvailable: z.boolean().optional(),
    settingsVersion: z.uuid().nullable().optional(), owners: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
    ...authority.shape, grant: access.nullable(), delegation: z.string().nullable().optional(),
  })),
  owned: z.array(z.looseObject({ model: z.string(), name: z.string() })),
  inbox: z.array(z.looseObject({ id: z.string(), name: z.string(), owner: z.string() })),
  members: z.array(z.looseObject({
    team: z.string(), id: z.string(), name: z.string(), ...authority.shape, role: authority.shape.role.unwrap(), since: z.string(),
  })),
  delegated: z.array(z.object({
    team: z.string(), model: z.string(), name: z.string(), owner: z.string(), grant: access, id: z.string(),
  })).default([]),
  pending: z.array(z.looseObject({ team: z.string(), id: z.string(), email: z.string() })),
}).transform(data => {
  const policies = new Map(data.groups.map(group => [group.id, group.policy]));
  for (const member of data.members) member.policy = policies.get(member.team);
  return data;
});
export type Directory = z.infer<typeof directory>;
export type Organization = Directory["groups"][number];
export type Audience = { organization_id: string; organization_role: ShareRole; company_owned?: boolean };
export type OrganizationChange =
  | { action: "create"; team: string; name: string }
  | { action: "invite"; team: string; invitations: { id: string; email: string }[] }
  | { action: "accept" | "decline" | "cancel"; id: string }
  | { action: "remove" | "promote" | "demote"; team: string; person: string; since: string }
  | { action: "permissions"; team: string; person: string; since: string; previous: string; rights: z.infer<typeof permissions>; policy?: RolePolicy | null }
  | { action: "roles"; team: string; previous: RolePolicy | null; policy: RolePolicy }
  | { action: "assignRole"; team: string; person: string; since: string; previous: string; role: z.infer<typeof assignableRole>; policy: RolePolicy | null }
  | { action: "delegate" | "revoke"; team: string; model: string; id: string; previous: ShareRole }
  | { action: "manageShare"; team: string; model: string; id: string; grant: ShareRole | null; previous: ShareRole }
  | { action: "share"; team: string; model: string; grant: ShareRole | null; previous: ShareRole | null };

export interface Organizations {
  read(actor: string, model?: string, roster?: boolean): Promise<Directory>;
  setOwnerSettings(actor: string, team: string, primary: string, recovery: boolean, previous: string): Promise<boolean>;
  change(actor: string, change: OrganizationChange): Promise<boolean>;
}

export function hostedOrganizations(rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown>): Organizations {
  return {
    async read(actor, model, roster = false) {
      const result = directory.safeParse(await rpc("web_organizations", { p_actor: actor, p_model: model ?? null, p_roster: roster }));
      if (!result.success) throw new Error("Invalid organization list from web_organizations");
      return result.data;
    },
    async setOwnerSettings(actor, team, primary, recovery, previous) {
      return await rpc("web_set_owner_settings", { p_actor: actor, p_team: team, p_primary: primary,
        p_recovery: recovery, p_previous: previous }) === true;
    },
    async change(actor, change) {
      return await rpc("web_change_organization", { p_actor: actor, p_change: change }) === true;
    },
  };
}

// Owner designation controls the contact on invitations. Existing company
// models and reservations always use the actual storage custodian.
const baseline = "00000000-0000-4000-8000-000000000000";
const rotate = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2)
  || '-8' || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))`;
const resetPolicy = ["organization_co_owners", "organization_owner_recovery_access"].flatMap(table =>
  ["UPDATE", "DELETE"].map(action => `
  CREATE TRIGGER IF NOT EXISTS reset_policy_${table}_${action} AFTER ${action} ON ${table} BEGIN
    INSERT INTO organization_owner_settings(team_id,primary_owner_id,owner_recovery,version)
      SELECT id,owner_id,0,${rotate} FROM teams WHERE id=OLD.team_id
      ON CONFLICT(team_id) DO UPDATE SET version=excluded.version, owner_recovery=0,
        primary_owner_id=CASE WHEN primary_owner_id=${table === "organization_co_owners" ? "OLD.user_id" : "NULL"}
          THEN excluded.primary_owner_id ELSE primary_owner_id END;
    INSERT INTO organization_owner_events(version,team_id,primary_owner_id,owner_recovery,source)
      SELECT version,team_id,primary_owner_id,owner_recovery,'revocation' FROM organization_owner_settings
      WHERE team_id=OLD.team_id AND changes()=1;
  END;`)).join("\n");

export const ORGANIZATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS organization_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  UNIQUE(team_id, email)
);
CREATE INDEX IF NOT EXISTS organization_inbox ON organization_invitations(email, expires_at);
-- Operator-assigned, attached to one continuous membership. The ordinary
-- member and permission editors cannot add, remove or demote these owners.
CREATE TABLE IF NOT EXISTS organization_co_owners (
  team_id TEXT NOT NULL, user_id TEXT NOT NULL,
  granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(team_id,user_id),
  FOREIGN KEY(team_id,user_id) REFERENCES team_members(team_id,user_id) ON DELETE CASCADE
);
CREATE VIEW IF NOT EXISTS organization_roster AS
  SELECT id AS team_id, owner_id AS user_id, 'owner' AS role, created_at FROM teams
  UNION ALL SELECT m.team_id, m.user_id, CASE WHEN c.user_id IS NULL THEN m.role ELSE 'owner' END, m.created_at
    FROM team_members m LEFT JOIN organization_co_owners c USING(team_id,user_id);
CREATE TABLE IF NOT EXISTS organization_owner_recovery_access (
  team_id TEXT PRIMARY KEY NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  enrolled_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS organization_owner_settings (
  team_id TEXT PRIMARY KEY NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  primary_owner_id TEXT NOT NULL, owner_recovery INTEGER NOT NULL CHECK(owner_recovery IN (0,1)),
  version TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS organization_owner_events (
  version TEXT PRIMARY KEY NOT NULL, team_id TEXT NOT NULL, primary_owner_id TEXT NOT NULL,
  owner_recovery INTEGER NOT NULL, actor_id TEXT, source TEXT NOT NULL CHECK(source IN ('owner','revocation')),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((source='owner')=(actor_id IS NOT NULL))
);
CREATE VIEW IF NOT EXISTS confirmed_organization_owners AS
  SELECT r.team_id,r.user_id,u.display_name FROM organization_roster r JOIN users u ON u.id=r.user_id
  WHERE r.role='owner' AND u.email_confirmed_at IS NOT NULL;
CREATE VIEW IF NOT EXISTS organization_owner_policy AS
  SELECT t.id AS team_id, COALESCE(c.user_id,t.owner_id) AS primary_owner_id, a.team_id IS NOT NULL AS available,
    (a.team_id IS NOT NULL AND c.user_id IS NOT NULL AND s.owner_recovery=1) AS enabled,
    COALESCE(s.version,'${baseline}') AS version
  FROM teams t LEFT JOIN organization_owner_settings s ON s.team_id=t.id
  LEFT JOIN organization_owner_recovery_access a ON a.team_id=t.id
  LEFT JOIN confirmed_organization_owners c ON c.team_id=t.id AND c.user_id=s.primary_owner_id;
${resetPolicy}
CREATE TABLE IF NOT EXISTS organization_permissions (
  team_id TEXT NOT NULL, user_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('admin','invite','remove','share')),
  PRIMARY KEY(team_id,user_id,permission),
  FOREIGN KEY(team_id,user_id) REFERENCES team_members(team_id,user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS organization_role_settings (
  team_id TEXT PRIMARY KEY NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  policy TEXT NOT NULL
);
CREATE VIEW IF NOT EXISTS organization_authority AS
  SELECT r.*, COALESCE((SELECT group_concat(permission, ',' ORDER BY permission)
    FROM organization_permissions p WHERE p.team_id=r.team_id AND p.user_id=r.user_id), '') AS rights
  FROM organization_roster r;
CREATE TABLE IF NOT EXISTS organization_delegations (
  model_id TEXT NOT NULL, team_id TEXT NOT NULL, id TEXT NOT NULL,
  PRIMARY KEY(model_id,team_id),
  FOREIGN KEY(model_id,team_id) REFERENCES team_shares(model_id,team_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS delegated_by_team ON organization_delegations(team_id,model_id);
CREATE TRIGGER IF NOT EXISTS reset_model_delegation AFTER UPDATE OF owner_id,is_template ON models
WHEN OLD.owner_id IS NOT NEW.owner_id OR NEW.is_template = 1
BEGIN
  DELETE FROM organization_delegations WHERE model_id = NEW.id;
END;
`;

function samePolicy(submitted: RolePolicy | null, current: RolePolicy | null) {
  const parsed = rolePolicy.nullable().safeParse(submitted);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(current);
}

export function sqliteOrganizations(db: DatabaseSync, write: <T>(body: () => T) => T): Organizations {
  function readPolicy(value: unknown) {
    if (value === null || value === undefined) return null;
    return rolePolicy.parse(JSON.parse(z.string().parse(value)));
  }
  function policyFor(team: string) {
    return readPolicy(db.prepare("SELECT policy FROM organization_role_settings WHERE team_id=?").get(team)?.policy);
  }
  function position(actor: string, team: string) {
    const row = db.prepare("SELECT role, rights, created_at FROM organization_authority WHERE user_id = ? AND team_id = ?").get(actor, team);
    return row && { ...authority.parse(row), policy: policyFor(team), since: row.created_at };
  }
  return {
    async read(actor, model, roster = false) {
      const now = new Date().toISOString();
      const rows = db.prepare(`WITH mine AS (SELECT team_id, role, rights FROM organization_authority WHERE user_id = ?),
        shared AS (SELECT s.team_id, s.role, d.id AS delegation FROM team_shares s LEFT JOIN organization_delegations d USING(model_id,team_id) JOIN models m ON s.model_id = m.id
          WHERE m.id = ? AND m.owner_id = ?),
        visible AS (SELECT team_id FROM mine UNION SELECT team_id FROM shared)
        SELECT t.id, t.name, u.display_name AS owner, r.role, COALESCE(r.rights,'') AS rights, settings.policy, s.role AS grant, s.delegation,
        CASE WHEN r.role IS NOT NULL THEN p.primary_owner_id END AS primaryOwnerId,
        CASE WHEN me.user_id IS NOT NULL THEN p.version END AS settingsVersion,
        (me.user_id IS NOT NULL AND p.enabled) AS ownerRecovery,
        (me.user_id IS NOT NULL AND p.available) AS ownerRecoveryAvailable,
        CASE WHEN me.user_id IS NOT NULL THEN (SELECT json_group_array(json_object('id',c.user_id,'name',c.display_name)
          ORDER BY c.display_name,c.user_id) FROM confirmed_organization_owners c WHERE c.team_id=t.id) END AS owners,
        (SELECT count(*) FROM team_members WHERE team_id = t.id) + 1 AS size
        FROM visible v JOIN teams t ON t.id = v.team_id
        JOIN organization_owner_policy p ON p.team_id=t.id JOIN users u ON u.id=p.primary_owner_id
        LEFT JOIN confirmed_organization_owners me ON me.team_id=t.id AND me.user_id=?
        LEFT JOIN mine r ON r.team_id = t.id LEFT JOIN shared s ON s.team_id = t.id
        LEFT JOIN organization_role_settings settings ON settings.team_id = r.team_id
        ORDER BY t.name, t.id`).all(actor, model ?? null, actor, actor);
      const groups = rows.map(row => ({ ...row, id: row.id, policy: readPolicy(row.policy),
        primaryOwner: row.owner, ownerRecovery: row.ownerRecovery === 1, ownerRecoveryAvailable: row.ownerRecoveryAvailable === 1,
        owners: typeof row.owners === "string" ? JSON.parse(row.owners) as unknown : [] }));
      const owned = !model && !roster ? db.prepare(`SELECT m.id AS model, t.name FROM models m
        JOIN team_shares s ON s.model_id = m.id JOIN teams t ON t.id = s.team_id
        WHERE m.owner_id = ? ORDER BY t.name`).all(actor) : [];
      const inbox = db.prepare(`SELECT i.id, t.name, o.display_name AS owner FROM organization_invitations i
        JOIN teams t ON t.id = i.team_id JOIN organization_owner_policy p ON p.team_id=t.id
        JOIN users o ON o.id = p.primary_owner_id
        JOIN users u ON i.email = lower(u.email) WHERE u.id = ? AND u.email_confirmed_at IS NOT NULL AND i.expires_at > ?`).all(actor, now);
      const members = roster ? db.prepare(`SELECT r.team_id AS team, r.user_id AS id, u.display_name AS name,
        r.role, r.rights, r.created_at AS since FROM organization_roster me JOIN organization_authority r ON me.team_id = r.team_id
        JOIN users u ON u.id = r.user_id WHERE me.user_id = ? ORDER BY u.display_name`).all(actor) : [];
      const allowed = (task: "invite" | "share") => groups.filter((g) => can(authority.parse(g), task)).map((g) => g.id);
      const pending = roster ? db.prepare(`SELECT team_id AS team, id, email FROM organization_invitations
        WHERE team_id IN (SELECT value FROM json_each(?)) AND expires_at > ? ORDER BY email`)
        .all(JSON.stringify(allowed("invite")), now) : [];
      const delegated = roster ? db.prepare(`SELECT d.team_id AS team, d.model_id AS model, d.id, m.name,
        u.display_name AS owner, s.role AS grant FROM organization_delegations d
        JOIN team_shares s USING(model_id,team_id) JOIN models m ON m.id=d.model_id JOIN users u ON u.id=m.owner_id
        WHERE d.team_id IN (SELECT value FROM json_each(?)) AND m.is_template=0 ORDER BY m.name`)
        .all(JSON.stringify(allowed("share"))) : [];
      return directory.parse({ groups, owned, inbox, members, pending, delegated });
    },
    async setOwnerSettings(actor, team, primary, recovery, previous) {
      return write(() => {
        const current = db.prepare(`SELECT p.* FROM organization_owner_policy p
          JOIN confirmed_organization_owners me ON me.team_id=p.team_id AND me.user_id=?
          JOIN confirmed_organization_owners target ON target.team_id=p.team_id AND target.user_id=?
          WHERE p.team_id=? AND p.version=?`).get(actor, primary, team, previous);
        if (!current || (recovery && !current.available) ||
            (current.primary_owner_id === primary && !!current.enabled === recovery)) return false;
        const version = randomUUID();
        db.prepare(`INSERT INTO organization_owner_settings(team_id,primary_owner_id,owner_recovery,version)
          VALUES(?,?,?,?) ON CONFLICT(team_id) DO UPDATE SET primary_owner_id=excluded.primary_owner_id,
          owner_recovery=excluded.owner_recovery,version=excluded.version`).run(team, primary, Number(recovery), version);
        db.prepare(`INSERT INTO organization_owner_events(version,team_id,primary_owner_id,owner_recovery,actor_id,source)
          VALUES(?,?,?,?,?,'owner')`).run(version, team, primary, Number(recovery), actor);
        return true;
      });
    },
    async change(actor, c) {
      return write(() => {
        const now = new Date().toISOString();
        const email = db.prepare("SELECT lower(email) AS email FROM users WHERE id = ? AND email_confirmed_at IS NOT NULL").get(actor)?.email;
        if (c.action === "accept" || c.action === "decline" || c.action === "cancel") {
          const i = db.prepare("SELECT * FROM organization_invitations WHERE id = ? AND expires_at > ?").get(c.id, now);
          if (!i || typeof i.team_id !== "string") return false;
          const mine = position(actor, i.team_id);
          if (c.action === "cancel" ? (!mine || !can(mine, "invite")) : email !== i.email) return false;
          if (c.action === "accept" && !mine) {
            db.prepare(`INSERT INTO team_members(team_id,user_id,role,added_by,created_at)
              SELECT team_id, ?, 'member', invited_by, ? FROM organization_invitations WHERE id = ?`).run(actor, now, c.id);
          }
          db.prepare("DELETE FROM organization_invitations WHERE id = ?").run(c.id);
          return true;
        }
        if (!("team" in c)) return false;
        if (c.action === "create") {
          if (!email) return false;
          db.prepare("INSERT INTO teams(id,name,owner_id,created_by,created_at) VALUES (?,?,?,?,?)").run(c.team, c.name, actor, actor, now);
          return true;
        }
        const mine = position(actor, c.team);
        if ("model" in c) {
          const model = db.prepare("SELECT owner_id FROM models WHERE id = ? AND is_template = 0").get(c.model);
          if (!model || db.prepare("SELECT 1 FROM company_models WHERE model_id=? AND team_id=?").get(c.model, c.team)) return false;
          const current = db.prepare(`SELECT role, d.id FROM team_shares LEFT JOIN organization_delegations d USING(model_id,team_id)
            WHERE model_id = ? AND team_id = ?`).get(c.model, c.team);
          if ((current?.role ?? null) !== c.previous) return false;
          if (c.action === "manageShare") {
            if (!email || !mine || !can(mine, "share") || !c.id || current?.id !== c.id) return false;
          } else if (model.owner_id !== actor) return false;
          if (c.action === "delegate" || c.action === "revoke") {
            if (!current || !c.id) return false;
            if (c.action === "revoke") return db.prepare("DELETE FROM organization_delegations WHERE model_id=? AND team_id=? AND id=?")
              .run(c.model, c.team, c.id).changes === 1;
            if (current.id || !mine || !email) return false;
            db.prepare("INSERT INTO organization_delegations(model_id,team_id,id) VALUES (?,?,?)").run(c.model, c.team, c.id);
            return true;
          }
          if (!("grant" in c)) return false;
          if (!c.grant) return db.prepare("DELETE FROM team_shares WHERE model_id = ? AND team_id = ?").run(c.model, c.team).changes === 1;
          if (!mine || !email) return false;
          db.prepare(`INSERT INTO team_shares(model_id,team_id,role,shared_by,created_at) VALUES (?,?,?,?,?)
            ON CONFLICT(model_id,team_id) DO UPDATE SET role=excluded.role,shared_by=excluded.shared_by,created_at=excluded.created_at`)
            .run(c.model, c.team, c.grant, actor, now);
          return true;
        }
        if (c.action === "invite") {
          if (!email || !mine || !can(mine, "invite")) return false;
          const expires = new Date(Date.now() + 7 * 86400_000).toISOString();
          const add = db.prepare(`INSERT INTO organization_invitations(id,team_id,email,invited_by,expires_at) VALUES (?,?,?,?,?)
            ON CONFLICT(team_id,email) DO UPDATE SET id=excluded.id,invited_by=excluded.invited_by,expires_at=excluded.expires_at`);
          for (const invitation of c.invitations) add.run(invitation.id, c.team, invitation.email, actor, expires);
          return true;
        }
        if (c.action === "roles") {
          if (!email || mine?.role !== "owner" || !rolePolicy.safeParse(c.policy).success ||
              !samePolicy(c.previous, mine.policy)) return false;
          db.prepare(`INSERT INTO organization_role_settings(team_id,policy) VALUES (?,?)
            ON CONFLICT(team_id) DO UPDATE SET policy=excluded.policy`).run(c.team, JSON.stringify(c.policy));
          const senders = db.prepare("SELECT DISTINCT invited_by FROM organization_invitations WHERE team_id=?").all(c.team);
          for (const row of senders) {
            const invitedBy = z.string().parse(row.invited_by);
            const sender = position(invitedBy, c.team);
            if (!sender || !can(sender, "invite")) db.prepare("DELETE FROM organization_invitations WHERE team_id=? AND invited_by=?")
              .run(c.team, invitedBy);
          }
          return true;
        }
        const target = position(c.person, c.team);
        if (!mine || !target || target.role === "owner" || target.since !== c.since) return false;
        if (c.action === "remove") {
          if (actor !== c.person && !canRemove(mine, target)) return false;
          db.prepare(`DELETE FROM organization_delegations WHERE team_id = ? AND model_id IN
            (SELECT id FROM models WHERE owner_id = ?)`).run(c.team, c.person);
          if (!db.prepare("DELETE FROM team_members WHERE team_id = ? AND user_id = ? AND created_at = ?").run(c.team, c.person, c.since).changes) return false;
          // A new invitation, even in the same millisecond, is a new membership.
          db.prepare(`UPDATE model_creations SET state='abandoned' WHERE owner_id=? AND organization_id=?
            AND company_custodian IS NOT NULL AND state='reserved'`).run(c.person, c.team);
          db.prepare(`DELETE FROM organization_invitations WHERE team_id = ? AND (invited_by = ?
            OR email = (SELECT lower(email) FROM users WHERE id = ?))`).run(c.team, c.person, c.person);
          return true;
        }
        if (!email || actor === c.person || !canAssign(mine, target)) return false;
        let rights: z.infer<typeof permissions> = [];
        let next: "member" | "manager" = "member";
        if (c.action === "assignRole") {
          if (version(target) !== c.previous || !samePolicy(c.policy, mine.policy) || !assignableRole.safeParse(c.role).success) return false;
          if (c.role === "admin") {
            if (mine.role !== "owner") return false;
            rights = ["admin"];
          } else next = c.role;
        } else if (c.action === "permissions") {
          if (version(target) !== c.previous || !permissions.safeParse(c.rights).success) return false;
          if (c.policy !== undefined) {
            if (!samePolicy(c.policy, mine.policy) || roleOf(target) !== "member" || c.rights.includes("admin")) return false;
            rights = c.rights;
          } else {
            // Old forms inferred a role from two checked boxes.
            if (mine.policy || (c.rights.includes("admin") && mine.role !== "owner")) return false;
            if (c.rights.length === 2 && c.rights.includes("invite") && c.rights.includes("remove")) next = "manager";
            else rights = c.rights;
          }
        } else {
          // Pre-upgrade forms cannot overwrite custom grants.
          if (mine.policy || mine.role !== "owner" || target.rights.length) return false;
          next = c.action === "promote" ? "manager" : "member";
          if (target.role === next) return false;
        }
        db.prepare("UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?").run(next, c.team, c.person);
        db.prepare("DELETE FROM organization_permissions WHERE team_id = ? AND user_id = ?").run(c.team, c.person);
        for (const right of rights) db.prepare("INSERT INTO organization_permissions(team_id,user_id,permission) VALUES (?,?,?)")
          .run(c.team, c.person, right);
        if (!can({ role: next, rights, policy: mine.policy }, "invite")) {
          db.prepare("DELETE FROM organization_invitations WHERE team_id = ? AND invited_by = ?").run(c.team, c.person);
        }
        return true;
      });
    },
  };
}
