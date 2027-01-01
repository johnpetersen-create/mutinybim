// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import type { ShareRole } from "./db";
import { approveSqliteForkRequest, setSqliteForkPermission, type ForkPin, type ForkRequest } from "./fork-permissions";
import { recordSqliteShareEvent } from "./model-audience";

/** A decision targets one existing personal grant, including the role the
 * administrator saw. Neither team shares nor new invitations use this path. */
export type ChangePersonalShare = (actor: string, model: string, recipient: string, grantId: string,
  previous: ShareRole, grant: ShareRole | null) => Promise<boolean>;

export function hostedPersonalShare(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): ChangePersonalShare {
  return async (actor, model, recipient, grantId, previous, grant) =>
    await rpc("web_manage_personal_share", {
      p_actor: actor, p_model: model, p_recipient: recipient, p_grant_id: grantId, p_previous: previous, p_role: grant,
    }) === true;
}

type CanManageCompany = (db: DatabaseSync, actor: string, modelId: string) => boolean;

export function sqlitePersonalShare(db: DatabaseSync, write: <T>(body: () => T) => T,
  canManageCompany: CanManageCompany): ChangePersonalShare {
  return async (actor, model, recipient, grantId, previous, grant) => write(() => {
    if (actor === recipient || previous === grant || (grant !== null && grant !== "edit" && grant !== "view")) return false;
    const row = db.prepare(`SELECT m.owner_id FROM models m JOIN users u ON u.id = ?
      WHERE u.email_confirmed_at IS NOT NULL AND m.id = ? AND m.owner_id <> ? AND NOT m.is_template`)
      .get(actor, model, recipient);
    if (!row || (row.owner_id !== actor && !canManageCompany(db, actor, model))) return false;
    const result = grant === null
      ? db.prepare("DELETE FROM model_shares WHERE model_id=? AND user_id=? AND grant_id=? AND role=?")
        .run(model, recipient, grantId, previous)
      : db.prepare("UPDATE model_shares SET role=? WHERE model_id=? AND user_id=? AND grant_id=? AND role=?")
        .run(grant, model, recipient, grantId, previous);
    if (result.changes !== 1) return false;
    recordSqliteShareEvent(db, {
      modelId: model, targetUserId: recipient, actorUserId: actor, eventKind: grant === null ? "removed" : "role_changed",
      previousRole: previous, role: grant, recordedAt: new Date().toISOString(),
    });
    return true;
  });
}

export type ChangeCompanyFork = (actor: string, pin: ForkPin, active: boolean, previous?: string | null) => Promise<boolean>;

export type ChangeCompanyAnswer = (actor: string, request: ForkRequest, permissionId: string | null) => Promise<boolean>;

function forkArgs(actor: string, pin: ForkPin) {
  return { p_actor: actor, p_source: pin.modelId, p_source_owner: pin.ownerId, p_recipient: pin.recipientId,
    p_grant: pin.grantId, p_revision: pin.revision };
}

export function hostedCompanyFork(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): ChangeCompanyFork {
  return async (actor, pin, active, previous = null) => await rpc("web_manage_company_fork", {
    ...forkArgs(actor, pin), p_permission: pin.id, p_allow: active, p_previous: previous, p_request: null,
  }) === true;
}

export function hostedCompanyAnswer(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): ChangeCompanyAnswer {
  return async (actor, request, permissionId) => request.state === "pending" && !!request.id &&
    await rpc("web_manage_company_fork", {
      ...forkArgs(actor, request), p_permission: permissionId, p_allow: permissionId !== null, p_previous: null, p_request: request.id,
    }) === true;
}

function canDecideFork(db: DatabaseSync, canManageCompany: CanManageCompany, actor: string, pin: ForkPin) {
  if (actor === pin.recipientId || pin.ownerId === pin.recipientId || !pin.id ||
      !Number.isSafeInteger(pin.revision) || pin.revision < 0 || !canManageCompany(db, actor, pin.modelId)) return false;
  return !!db.prepare(`SELECT 1 FROM models m JOIN users u ON u.id=? JOIN model_shares s ON s.model_id=m.id
    WHERE u.email_confirmed_at IS NOT NULL AND m.id=? AND m.owner_id=? AND NOT m.is_template
      AND s.user_id=? AND s.grant_id=?`).get(actor, pin.modelId, pin.ownerId, pin.recipientId, pin.grantId);
}

export function sqliteCompanyFork(db: DatabaseSync, write: <T>(body: () => T) => T,
  canManageCompany: CanManageCompany): ChangeCompanyFork {
  return async (actor, pin, active, previous = null) => write(() => typeof active === "boolean" &&
    canDecideFork(db, canManageCompany, actor, pin) && setSqliteForkPermission(db, pin, active, previous));
}

export function sqliteCompanyAnswer(db: DatabaseSync, write: <T>(body: () => T) => T,
  canManageCompany: CanManageCompany): ChangeCompanyAnswer {
  return async (actor, request, permissionId) => write(() => {
    if (request.state !== "pending" || !canDecideFork(db, canManageCompany, actor, request)) return false;
    const { id, grantId, revision } = request;
    if (permissionId === null)
      return db.prepare("UPDATE model_fork_requests SET state='declined' WHERE id=? AND grant_id=? AND revision=? AND state='pending'")
        .run(id, grantId, revision).changes === 1;
    if (!permissionId || !db.prepare("SELECT 1 FROM model_fork_requests WHERE id=? AND grant_id=? AND revision=? AND state='pending'")
      .get(id, grantId, revision)) return false;
    return approveSqliteForkRequest(db, { ...request, id: permissionId });
  });
}

export type ChangeCompanyInvite = (actor: string, model: string, invitationId: string) => Promise<boolean>;

export function hostedCompanyCancel(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): ChangeCompanyInvite {
  return async (actor, model, invitationId) => await rpc("web_cancel_company_invitation", {
    p_actor: actor, p_model: model, p_id: invitationId,
  }) === true;
}

export function sqliteCompanyCancel(db: DatabaseSync, write: <T>(body: () => T) => T,
  canManageCompany: CanManageCompany): ChangeCompanyInvite {
  return async (actor, model, invitationId) => write(() => canManageCompany(db, actor, model) &&
    db.prepare(`UPDATE model_invitations SET state='cancelled', answered_at=?
      WHERE id=? AND model_id=? AND state='open'
        AND EXISTS (SELECT 1 FROM models WHERE id=model_invitations.model_id AND NOT is_template)`)
      .run(new Date().toISOString(), invitationId, model).changes === 1);
}
