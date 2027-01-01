// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { WebRest } from "./db-supabase";

/** Personal "reviewed through" markers. They confer no access, create no ancestry
 * and say nothing about which changes the person chose to adopt. The host checks
 * the two actual model heads before saving. Neither pin may move backwards. */
export interface ReconciliationReviews {
  list(userId: string, destination: string): Promise<Map<string, { revision: number; destinationRevision: number }>>;
  /** Only destination access matters. The source can be gone, inaccessible or never reviewed. */
  unlink(userId: string, destination: string, source: string): Promise<boolean>;
  unlinked(userId: string, destination: string): Promise<Set<string>>;
  /** An explicit successful review also relinks the source. */
  save(userId: string, destination: string, source: string, revision: number, destinationRevision: number): Promise<boolean>;
}

export const SQLITE_RECONCILIATION_REVIEWS = `
CREATE TABLE IF NOT EXISTS reconciliation_reviews (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  destination_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  destination_revision INTEGER NOT NULL CHECK (destination_revision BETWEEN 0 AND 9007199254740991),
  CHECK (source_id <> destination_id),
  PRIMARY KEY (user_id, destination_id, source_id)
);
CREATE INDEX IF NOT EXISTS reconciliation_reviews_destination ON reconciliation_reviews(destination_id);
CREATE INDEX IF NOT EXISTS reconciliation_reviews_source ON reconciliation_reviews(source_id);

-- No source FK. Forgetting a link must never reveal whether that model exists.
CREATE TABLE IF NOT EXISTS reconciliation_unlinks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  destination_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 120 AND source_id <> destination_id),
  PRIMARY KEY (user_id, destination_id, source_id)
);
CREATE INDEX IF NOT EXISTS reconciliation_unlinks_destination ON reconciliation_unlinks(destination_id);

-- A rejected or stale review never fires either trigger. Keep the old pins
-- through an unlink so a delayed review cannot roll them backwards.
CREATE TRIGGER IF NOT EXISTS relink_new_review AFTER INSERT ON reconciliation_reviews BEGIN
  DELETE FROM reconciliation_unlinks WHERE user_id = NEW.user_id
    AND destination_id = NEW.destination_id AND source_id = NEW.source_id;
END;
CREATE TRIGGER IF NOT EXISTS relink_updated_review AFTER UPDATE ON reconciliation_reviews BEGIN
  DELETE FROM reconciliation_unlinks WHERE user_id = NEW.user_id
    AND destination_id = NEW.destination_id AND source_id = NEW.source_id;
END;
`;

const pin = z.int().nonnegative();
const rows = z.array(z.object({ source: z.string(), revision: pin, destinationRevision: pin }));

function reviewMap(data: unknown) {
  return new Map(rows.parse(data).map(({ source, ...review }) => [source, review] as const));
}

function canUnlink(destination: string, source: string) {
  return source !== destination && source.length > 0 && source.length <= 120;
}

function valid(source: string, destination: string, revision: number, destinationRevision: number) {
  return source !== destination && pin.safeParse(revision).success && pin.safeParse(destinationRevision).success;
}

// Use the same direct and team grants as accessTo. Resolve both permissions and
// both pins within one statement, including when a second connection is writing.
const editable = `WITH editable AS (
  SELECT id FROM models WHERE owner_id = $user
  UNION SELECT model_id FROM model_share_sources WHERE user_id = $user AND role = 'edit'
)`;

export function sqliteReconciliationReviews(db: DatabaseSync): ReconciliationReviews {
  const list = db.prepare(`${editable}
    SELECT source_id AS source, revision, destination_revision AS destinationRevision
    FROM reconciliation_reviews r WHERE user_id = $user AND destination_id = $destination
      AND destination_id IN editable AND source_id IN editable
      AND NOT EXISTS (SELECT 1 FROM reconciliation_unlinks u WHERE u.user_id = $user
        AND u.destination_id = $destination AND u.source_id = r.source_id)
    ORDER BY source_id`);
  const unlinked = db.prepare(`${editable}
    SELECT source_id FROM reconciliation_unlinks WHERE user_id = $user AND destination_id = $destination
      AND destination_id IN editable ORDER BY source_id`);
  const unlink = db.prepare(`${editable}
    INSERT INTO reconciliation_unlinks(user_id, destination_id, source_id)
    SELECT $user, $destination, $source WHERE $destination IN editable
    ON CONFLICT (user_id, destination_id, source_id) DO UPDATE SET source_id = excluded.source_id`);
  const save = db.prepare(`${editable}
    INSERT INTO reconciliation_reviews(user_id, destination_id, source_id, revision, destination_revision)
    SELECT $user, $destination, $source, $revision, $destinationRevision
      WHERE $destination IN editable AND $source IN editable
    ON CONFLICT (user_id, destination_id, source_id) DO UPDATE
      SET revision = excluded.revision, destination_revision = excluded.destination_revision
      WHERE excluded.revision >= revision AND excluded.destination_revision >= destination_revision`);
  return {
    async list(userId, destination) {
      return reviewMap(list.all({ $user: userId, $destination: destination }));
    },
    async unlinked(userId, destination) {
      const rows = unlinked.all({ $user: userId, $destination: destination });
      return new Set(rows.map(row => String(row.source_id)));
    },
    async unlink(userId, destination, source) {
      return canUnlink(destination, source) && unlink.run({
        $user: userId, $destination: destination, $source: source,
      }).changes === 1;
    },
    async save(userId, destination, source, revision, destinationRevision) {
      return valid(source, destination, revision, destinationRevision) && save.run({
        $user: userId, $destination: destination, $source: source, $revision: revision, $destinationRevision: destinationRevision,
      }).changes === 1;
    },
  };
}

export function hostedReconciliationReviews(rpc: WebRest["rpc"]): ReconciliationReviews {
  return {
    async list(userId, destination) {
      return reviewMap(await rpc("web_reconciliation_reviews", { p_user: userId, p_destination: destination }) ?? []);
    },
    async unlinked(userId, destination) {
      const data = await rpc("web_reconciliation_unlinked", { p_user: userId, p_destination: destination });
      return new Set(z.array(z.string()).parse(data ?? []));
    },
    async unlink(userId, destination, source) {
      return canUnlink(destination, source) && await rpc("web_unlink_reconciliation_source", {
        p_user: userId, p_destination: destination, p_source: source,
      }) === true;
    },
    async save(userId, destination, source, revision, destinationRevision) {
      return valid(source, destination, revision, destinationRevision) && await rpc("web_save_reconciliation_review", {
        p_user: userId, p_destination: destination, p_source: source, p_revision: revision, p_destination_revision: destinationRevision,
      }) === true;
    },
  };
}
