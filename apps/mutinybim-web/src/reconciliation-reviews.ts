// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { WebRest } from "./db-supabase";

/** Personal "reviewed through" markers. They confer no access, create no ancestry
 * and say nothing about which changes the person chose to adopt. The host checks
 * the two actual model heads before saving. Neither pin may move backwards. */
export interface ReconciliationReviews {
  list(userId: string, destination: string): Promise<Map<string, { revision: number; destinationRevision: number }>>;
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
`;

const pin = z.int().nonnegative();
const rows = z.array(z.object({ source: z.string(), revision: pin, destinationRevision: pin }));

function reviewMap(data: unknown) {
  return new Map(rows.parse(data).map(({ source, ...review }) => [source, review] as const));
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
    FROM reconciliation_reviews WHERE user_id = $user AND destination_id = $destination
      AND destination_id IN editable AND source_id IN editable ORDER BY source_id`);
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
    async save(userId, destination, source, revision, destinationRevision) {
      return valid(source, destination, revision, destinationRevision) && await rpc("web_save_reconciliation_review", {
        p_user: userId, p_destination: destination, p_source: source, p_revision: revision, p_destination_revision: destinationRevision,
      }) === true;
    },
  };
}
