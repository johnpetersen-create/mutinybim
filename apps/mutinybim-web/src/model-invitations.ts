import type { DatabaseSync } from "node:sqlite";
import { answeredInvitationSchema, readRows, recordSqliteShareEvent, type AnsweredInvitation } from "./model-audience";

/**
 * Invitations to a native hosted model (#26, #27). The inviter names an email
 * address; nothing looks up whether an account uses it. A share is made only
 * when an account whose confirmed address matches accepts, while the inviter
 * still has sufficient access. Only the digest of the invitation link is kept.
 */
export const SQLITE_INVITATION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS model_invitations (
    id TEXT PRIMARY KEY,
    model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
    email TEXT NOT NULL CHECK (email = lower(email)),
    role TEXT NOT NULL CHECK (role IN ('view','edit')),
    token_hash TEXT NOT NULL UNIQUE,
    invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open','accepted','declined','cancelled')),
    answered_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    answered_at TEXT,
    CHECK ((state = 'open') = (answered_at IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS model_invitations_open ON model_invitations(model_id, email) WHERE state = 'open';
  CREATE INDEX IF NOT EXISTS model_invitations_inbox ON model_invitations(email, expires_at) WHERE state = 'open';
  -- A handover ends the open invitations, so they can't come back if the model is handed back.
  CREATE TRIGGER IF NOT EXISTS end_invitations_on_handover AFTER UPDATE OF owner_id ON models
  WHEN OLD.owner_id <> NEW.owner_id BEGIN
    UPDATE model_invitations SET state = 'cancelled', answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE model_id = NEW.id AND state = 'open';
  END;
`;

/** How long an invitation can be accepted. */
export const INVITATION_DAYS = 7;

export type InvitationRole = "view" | "edit";
export type InvitationState = "open" | "accepted" | "declined" | "cancelled";
export type InvitationAction = "accept" | "decline";
/** What answering an invitation did. "unavailable" covers every refusal alike. */
export type InvitationAnswer = "accepted" | "declined" | "unavailable";

/** An invitation as its model's owner sees it. */
export interface Invitation {
  readonly id: string;
  readonly model_id: string;
  readonly email: string;
  readonly role: InvitationRole;
  readonly invited_by: string;
  readonly created_at: string;
  readonly expires_at: string;
}

/** An open invitation as the invited person sees it. */
export interface InvitationCard extends Invitation {
  readonly model_name: string;
  readonly inviter_name: string;
}

export interface NewInvitation {
  readonly id: string;
  readonly modelId: string;
  readonly inviterId: string;
  readonly email: string;
  readonly role: InvitationRole;
  readonly tokenHash: string;
  readonly expiresAt: Date;
}

export interface Invitations {
  /** Checks current access. Only the owner can replace another sender's live invitation. */
  create(input: NewInvitation): Promise<boolean>;
  /** The owner's open invitations for a model, expired ones included, oldest first. */
  outgoing(modelId: string, ownerId: string): Promise<readonly Invitation[]>;
  /** The owner's latest accepted, declined and cancelled invitations for a model, newest first. */
  answered(modelId: string, ownerId: string, limit: number): Promise<readonly AnsweredInvitation[]>;
  /** Every accepted invitation on a model whose account still exists, from any sender, newest first. */
  accepted(modelId: string): Promise<readonly AnsweredInvitation[]>;
  /** The model owner may cancel any open invitation. */
  cancel(id: string, modelId: string, ownerId: string): Promise<boolean>;
  /** An open, unexpired invitation that its link names, while its inviter still has sufficient access. */
  byToken(tokenHash: string): Promise<InvitationCard | null>;
  /** The open, unexpired invitations for an address, while each inviter has sufficient access. */
  inbox(email: string): Promise<readonly InvitationCard[]>;
  /**
   * In one database operation: answers an open, unexpired invitation for the
   * account's current, confirmed address, while the inviter still has sufficient
   * access. Only an owner invitation can update an existing personal grant.
   */
  respond(id: string, userId: string, action: InvitationAction): Promise<InvitationAnswer>;
}

export function normalizeInviteEmail(email: string): string {
  return email.trim().toLowerCase();
}

function field(r: Record<string, unknown>, key: string): string {
  const v = r[key];
  if (typeof v !== "string") throw new Error(`Invalid model invitation field ${key}`);
  return v;
}

export function invitationRow(value: unknown): Invitation {
  if (!value || typeof value !== "object") throw new Error("Missing model invitation");
  const r = value as Record<string, unknown>;
  const role = r.role;
  if (role !== "view" && role !== "edit") throw new Error("Invalid invitation role");
  return { id: field(r, "id"), model_id: field(r, "model_id"), email: field(r, "email"), role,
    invited_by: field(r, "invited_by"), created_at: field(r, "created_at"), expires_at: field(r, "expires_at") };
}

export function invitationCard(value: unknown): InvitationCard {
  const r = value as Record<string, unknown>;
  return { ...invitationRow(value), model_name: field(r, "model_name"), inviter_name: field(r, "inviter_name") };
}

export function invitationAnswer(value: unknown): InvitationAnswer {
  return value === "accepted" || value === "declined" ? value : "unavailable";
}

/** The columns an answered invitation is read with. Never the link's digest. */
export const ANSWERED_COLUMNS = "id,email,role,state,created_at,answered_at,answered_by";

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
// Use the same direct and organization grants as accessTo. Check them again
// when reading and accepting invitations, including after a downgrade.
const CAN_INVITE = `(m.owner_id = i.invited_by OR EXISTS (
  SELECT 1 FROM model_share_sources g WHERE g.model_id = i.model_id AND g.user_id = i.invited_by
    AND (g.role = 'edit' OR i.role = 'view')
))`;
const CARDS = `SELECT i.*, m.name AS model_name, u.display_name AS inviter_name
  FROM model_invitations i JOIN models m ON m.id = i.model_id JOIN users u ON u.id = i.invited_by
  WHERE ${CAN_INVITE} AND i.state = 'open' AND i.expires_at > ${NOW}`;

export function sqliteInvitations(db: DatabaseSync, write: <T>(f: () => T) => T): Invitations {
  return {
    async create(input) {
      return write(() => {
        const sender = db.prepare(`SELECT m.owner_id FROM models m
          JOIN (SELECT ? AS model_id, ? AS invited_by, ? AS role) i ON m.id = i.model_id
          WHERE ${CAN_INVITE}`).get(input.modelId, input.inviterId, input.role);
        if (!sender) return false;
        if (sender.owner_id !== input.inviterId && db.prepare(
          `${CARDS} AND i.model_id = ? AND i.email = ? AND i.invited_by <> ?`
        ).get(input.modelId, input.email, input.inviterId)) return false;
        const at = new Date().toISOString();
        db.prepare("UPDATE model_invitations SET state = 'cancelled', answered_at = ? WHERE model_id = ? AND email = ? AND state = 'open'")
          .run(at, input.modelId, input.email);
        db.prepare(`INSERT INTO model_invitations (id, model_id, email, role, token_hash, invited_by, created_at, expires_at, state)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')`)
          .run(input.id, input.modelId, input.email, input.role, input.tokenHash, input.inviterId, at, input.expiresAt.toISOString());
        return true;
      });
    },
    async outgoing(modelId, ownerId) {
      return db.prepare(`SELECT i.* FROM model_invitations i JOIN models m ON m.id = i.model_id
        WHERE i.model_id = ? AND m.owner_id = ? AND i.state = 'open' ORDER BY i.created_at, i.id`)
        .all(modelId, ownerId).map(invitationRow);
    },
    async answered(modelId, ownerId, limit) {
      return readRows(answeredInvitationSchema, db.prepare(`SELECT ${ANSWERED_COLUMNS} FROM model_invitations
        WHERE model_id = ? AND invited_by = ? AND state <> 'open' ORDER BY answered_at DESC, id DESC LIMIT ?`)
        .all(modelId, ownerId, limit), "answered invitations");
    },
    async accepted(modelId) {
      return readRows(answeredInvitationSchema, db.prepare(`SELECT ${ANSWERED_COLUMNS} FROM model_invitations
        WHERE model_id = ? AND state = 'accepted' AND answered_by IS NOT NULL ORDER BY answered_at DESC, id DESC`)
        .all(modelId), "accepted invitations");
    },
    async cancel(id, modelId, ownerId) {
      return db.prepare(`UPDATE model_invitations SET state = 'cancelled', answered_at = ?
        WHERE id = ? AND model_id = ? AND state = 'open'
          AND EXISTS (SELECT 1 FROM models WHERE id = model_invitations.model_id AND owner_id = ?)`)
        .run(new Date().toISOString(), id, modelId, ownerId).changes === 1;
    },
    async byToken(tokenHash) {
      const row = db.prepare(`${CARDS} AND i.token_hash = ?`).get(tokenHash);
      return row ? invitationCard(row) : null;
    },
    async inbox(email) {
      return db.prepare(`${CARDS} AND i.email = ? ORDER BY i.created_at, i.id`).all(normalizeInviteEmail(email)).map(invitationCard);
    },
    async respond(id, userId, action) {
      return write(() => {
        const eligible = db.prepare(`SELECT i.model_id, i.role, i.invited_by, m.owner_id FROM model_invitations i
          JOIN users u ON u.id = ? AND lower(u.email) = i.email AND u.email_confirmed_at IS NOT NULL
          JOIN models m ON m.id = i.model_id AND m.owner_id <> u.id
          WHERE i.id = ? AND ${CAN_INVITE} AND i.state = 'open' AND i.expires_at > ${NOW}`).get(userId, id);
        if (!eligible || typeof eligible.model_id !== "string" || typeof eligible.role !== "string" || typeof eligible.invited_by !== "string" || typeof eligible.owner_id !== "string") return "unavailable";
        const role: InvitationRole = eligible.role === "edit" ? "edit" : "view";
        const at = new Date().toISOString();
        const state = action === "accept" ? "accepted" : "declined";
        db.prepare("UPDATE model_invitations SET state = ?, answered_by = ?, answered_at = ? WHERE id = ?").run(state, userId, at, id);
        if (action === "accept") {
          const existing = db.prepare("SELECT role FROM model_shares WHERE model_id = ? AND user_id = ?").get(eligible.model_id, userId);
          if (!existing || typeof existing.role !== "string") {
            db.prepare("INSERT INTO model_shares (model_id, user_id, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?)")
              .run(eligible.model_id, userId, role, eligible.invited_by, at);
            recordSqliteShareEvent(db, {
              modelId: eligible.model_id, targetUserId: userId, actorUserId: eligible.invited_by,
              eventKind: "granted", previousRole: null, role, recordedAt: at,
            });
          } else if (eligible.invited_by === eligible.owner_id && existing.role !== role) {
            const previousRole: InvitationRole = existing.role === "edit" ? "edit" : "view";
            db.prepare("UPDATE model_shares SET role = ? WHERE model_id = ? AND user_id = ?")
              .run(role, eligible.model_id, userId);
            recordSqliteShareEvent(db, {
              modelId: eligible.model_id, targetUserId: userId, actorUserId: eligible.invited_by,
              eventKind: "role_changed", previousRole, role, recordedAt: at,
            });
          }
        }
        return state;
      });
    },
  };
}
