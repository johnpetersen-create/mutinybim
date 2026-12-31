// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import type { Db } from "./db";

/** A receipt attests to the initial snapshot only. Never infer a source revision from later copy edits. */
export interface ForkOrigin {
  readonly modelId: string;
  readonly revision: number;
}

interface NamedOrigin extends ForkOrigin {
  readonly name: string;
}

export interface ForkUpdate extends NamedOrigin {
  readonly head: number | null;
  readonly revisionsSinceFork: number | null;
}

/** A live link needs the same personal share and both original owners. Ending permission
 * to make more copies alone does not remove read access or invalidate the initial snapshot. */
export async function forkOrigin(db: Pick<Db, "forks">, userId: string, copyId: string): Promise<ForkOrigin | null> {
  const origin = (await db.forks?.origins(userId, copyId))?.get(copyId);
  return origin ? { modelId: origin.modelId, revision: origin.revision } : null;
}

/** Shared by My models and forkStatus. Read each distinct Main at most once and recheck
 * the live grants after the potentially slow reads. A failed head read is never "current". */
export async function forkUpdates(db: Pick<Db, "forks">, userId: string, readHead: (modelId: string) => Promise<number>, copyId?: string) {
  const updates = new Map<string, ForkUpdate>();
  const origins = await db.forks?.origins(userId, copyId);
  if (!origins?.size) return updates;
  const heads = new Map<string, number | null>();
  for (const { modelId } of origins.values()) {
    if (!heads.has(modelId)) heads.set(modelId, await readHead(modelId).catch(() => null));
  }
  const current = await db.forks?.origins(userId, copyId);
  for (const [id, origin] of origins) {
    const live = current?.get(id);
    if (!live || origin.modelId !== live.modelId || origin.revision !== live.revision) continue;
    const revision = heads.get(origin.modelId);
    const head = revision != null && revision >= origin.revision ? revision : null;
    updates.set(id, { ...live, head, revisionsSinceFork: head === null ? null : head - origin.revision });
  }
  return updates;
}

/** Permission to retain a snapshot, independent of the right to edit the source. */
export interface ForkPin {
  readonly id: string;
  readonly modelId: string;
  readonly ownerId: string;
  readonly recipientId: string;
  readonly grantId: string;
  readonly revision: number;
}

export interface ForkPermissions {
  origins(userId: string, copyId?: string): Promise<ReadonlyMap<string, NamedOrigin>>;
  list(userId: string): Promise<readonly ForkPin[] | null>;
  /** A stopped permission prevents an earlier approval from granting the same share again. */
  previous(ownerId: string, modelId: string): Promise<ReadonlyMap<string, string>>;
  set(pin: ForkPin, allow: boolean, previous?: string | null): Promise<boolean>;
}

export const SQLITE_FORK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS model_fork_permissions (
    id TEXT PRIMARY KEY NOT NULL,
    grant_id TEXT NOT NULL UNIQUE REFERENCES model_shares(grant_id) ON DELETE CASCADE,
    model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL, recipient_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    CHECK (owner_id <> recipient_id)
  );
  CREATE INDEX IF NOT EXISTS fork_owner ON model_fork_permissions(owner_id);
  CREATE INDEX IF NOT EXISTS fork_recipient ON model_fork_permissions(recipient_id);
  CREATE TRIGGER IF NOT EXISTS cancel_forks_on_handover AFTER UPDATE OF owner_id ON models
    WHEN NEW.owner_id <> OLD.owner_id BEGIN
      DELETE FROM model_fork_permissions WHERE model_id = OLD.id;
    END;
  -- Keep the origin with the creation receipt, outside the independent design.
  -- Removing a share or deleting the source cannot remove a recipient's copy.
  CREATE TABLE IF NOT EXISTS model_fork_origins (
    copy_id TEXT PRIMARY KEY NOT NULL REFERENCES model_creations(model_id) ON DELETE CASCADE,
    permission_id TEXT NOT NULL, grant_id TEXT NOT NULL,
    model_id TEXT NOT NULL, owner_id TEXT NOT NULL, recipient_id TEXT NOT NULL,
    revision INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS fork_origin_recipient ON model_fork_origins(recipient_id);
`;

const current = `FROM model_fork_permissions p
  JOIN model_shares s ON s.grant_id=p.grant_id AND s.model_id=p.model_id AND s.user_id=p.recipient_id
  JOIN models m ON m.id=p.model_id AND m.owner_id=p.owner_id`;

export function sqliteForks(db: DatabaseSync, write: <T>(body: () => T) => T): ForkPermissions {
  return {
    async origins(userId, copyId) {
      const rows = db.prepare(`SELECT o.copy_id,o.model_id,o.revision,m.name FROM model_fork_origins o
        JOIN models c ON c.id=o.copy_id AND c.owner_id=o.recipient_id
        JOIN models m ON m.id=o.model_id AND m.owner_id=o.owner_id
        JOIN model_shares s ON s.grant_id=o.grant_id AND s.model_id=o.model_id AND s.user_id=o.recipient_id
        WHERE o.recipient_id=? AND (? IS NULL OR o.copy_id=?)`).all(userId, copyId ?? null, copyId ?? null);
      return new Map(rows.map(row => [String(row.copy_id), { modelId: String(row.model_id), name: String(row.name), revision: Number(row.revision) }]));
    },
    async list(userId) {
      return db.prepare(`SELECT p.* ${current} WHERE p.active=1 AND (p.owner_id=? OR p.recipient_id=?)`)
        .all(userId, userId).map(row => ({
          id: String(row.id), grantId: String(row.grant_id), modelId: String(row.model_id),
          ownerId: String(row.owner_id), recipientId: String(row.recipient_id), revision: Number(row.revision),
        }));
    },
    async previous(ownerId, modelId) {
      const rows = db.prepare(`SELECT p.id,p.grant_id ${current} WHERE p.active=0 AND p.owner_id=? AND p.model_id=?`)
        .all(ownerId, modelId);
      return new Map(rows.map(row => [String(row.grant_id), String(row.id)]));
    },
    async set(pin, allow, previous = null) {
      return write(() => {
        const { id, grantId, modelId, ownerId, recipientId, revision } = pin;
        if (!allow) {
          return db.prepare(`UPDATE model_fork_permissions SET active=0
            WHERE active=1 AND id=? AND grant_id=? AND model_id=? AND owner_id=? AND recipient_id=? AND revision=?`)
            .run(id, grantId, modelId, ownerId, recipientId, revision).changes === 1;
        }
        if (previous !== null) {
          return id !== previous && db.prepare(`UPDATE model_fork_permissions SET id=?,revision=?,active=1
            WHERE active=0 AND id=? AND grant_id=? AND model_id=? AND owner_id=? AND recipient_id=?
              AND EXISTS (SELECT 1 ${current} WHERE p.id=?)`)
            .run(id, revision, previous, grantId, modelId, ownerId, recipientId, previous).changes === 1;
        }
        return db.prepare(`INSERT INTO model_fork_permissions (id,grant_id,model_id,owner_id,recipient_id,revision)
          SELECT ?,s.grant_id,m.id,m.owner_id,s.user_id,? FROM model_shares s JOIN models m ON m.id=s.model_id
          WHERE s.grant_id=? AND m.id=? AND m.owner_id=? AND s.user_id=?
          ON CONFLICT(grant_id) DO NOTHING`).run(id, revision, grantId, modelId, ownerId, recipientId).changes === 1;
      });
    },
  };
}

/** Call within the same immediate transaction as reserveCreation. */
export function mayReserveFork(db: DatabaseSync, pin: ForkPin): boolean {
  return Boolean(db.prepare(`SELECT 1 ${current}
    WHERE p.active=1 AND p.id=? AND p.grant_id=? AND p.model_id=? AND p.owner_id=? AND p.recipient_id=? AND p.revision=?`)
    .get(pin.id, pin.grantId, pin.modelId, pin.ownerId, pin.recipientId, pin.revision));
}

export function recordFork(db: DatabaseSync, copyId: string, pin: ForkPin): void {
  db.prepare(`INSERT INTO model_fork_origins (copy_id,permission_id,grant_id,model_id,owner_id,recipient_id,revision)
    VALUES (?,?,?,?,?,?,?)`).run(copyId, pin.id, pin.grantId, pin.modelId, pin.ownerId, pin.recipientId, pin.revision);
}

export function matchesForkOrigin(db: DatabaseSync, copyId: string, pin: ForkPin): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM model_fork_origins
    WHERE copy_id=? AND permission_id=? AND grant_id=? AND model_id=? AND owner_id=? AND recipient_id=? AND revision=?`)
    .get(copyId, pin.id, pin.grantId, pin.modelId, pin.ownerId, pin.recipientId, pin.revision));
}
