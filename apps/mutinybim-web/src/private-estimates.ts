// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isBranchId } from "@permitzip/bim-kernel";
import { z } from "zod";
import type { WebRest } from "./db-supabase";

/**
 * The web host authenticates the person, checks model and branch access, and
 * validates the price book. Keep rates out of model history and meeting data.
 * Clearing leaves a revision so a stale first save cannot restore an old book.
 */
export interface PrivateEstimates {
  /** When knownRevision matches, only the revision matters and book is null. */
  read(user: string, model: string, branch: string, knownRevision?: string): Promise<{ revision: string; book: unknown | null }>;
  /** Null means another writer changed the estimate since the preview. */
  replace(user: string, model: string, branch: string, expectedRevision: string, book: unknown | null): Promise<{ revision: string } | null>;
}

export const SQLITE_PRIVATE_ESTIMATES = `
CREATE TABLE IF NOT EXISTS private_estimates (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL CHECK (length(branch_id) BETWEEN 1 AND 64 AND branch_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  revision TEXT NOT NULL CHECK (length(revision) = 36),
  book TEXT CHECK (book IS NULL OR json_type(book) = 'object'),
  PRIMARY KEY (user_id, model_id, branch_id)
);
CREATE INDEX IF NOT EXISTS private_estimates_model ON private_estimates (model_id);
`;

function checkBranch(branch: string): void {
  if (!isBranchId(branch)) throw new Error("Invalid estimate branch.");
}

const empty = { revision: "0", book: null };
const sqliteRow = z.looseObject({ revision: z.uuid(), book: z.string().nullable() });

export function sqlitePrivateEstimates(db: DatabaseSync): PrivateEstimates {
  const read = db.prepare(`SELECT revision, CASE WHEN revision <> ? THEN book END AS book
    FROM private_estimates WHERE user_id = ? AND model_id = ? AND branch_id = ?`);
  const insert = db.prepare(`INSERT INTO private_estimates (user_id, model_id, branch_id, revision, book)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, model_id, branch_id) DO NOTHING`);
  const update = db.prepare(`UPDATE private_estimates SET revision = ?, book = ?
    WHERE user_id = ? AND model_id = ? AND branch_id = ? AND revision = ?`);
  return {
    async read(user, model, branch, knownRevision) {
      checkBranch(branch);
      const row = read.get(knownRevision ?? "", user, model, branch);
      if (!row) return { ...empty };
      const parsed = sqliteRow.safeParse(row);
      if (parsed.success) {
        const { revision, book } = parsed.data;
        try {
          const value: unknown = book === null ? null : JSON.parse(book);
          return { revision, book: value };
        } catch {
          // JSON errors may include private rates.
        }
      }
      throw new Error("The saved private estimate is damaged.");
    },
    async replace(user, model, branch, expectedRevision, book) {
      checkBranch(branch);
      const revision = randomUUID();
      const encoded = book === null ? null : JSON.stringify(book);
      const result = expectedRevision === "0"
        ? insert.run(user, model, branch, revision, encoded)
        : update.run(revision, encoded, user, model, branch, expectedRevision);
      return result.changes === 1 ? { revision } : null;
    },
  };
}

const hostedRow = z.looseObject({ revision: z.union([z.literal("0"), z.uuid()]), book: z.looseObject({}).nullable() });
const saved = z.looseObject({ revision: z.uuid() }).nullable();

export function hostedPrivateEstimates(rpc: WebRest["rpc"]): PrivateEstimates {
  // PostgREST can echo a failing row in error details. Never forward it.
  async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      return await rpc(name, args);
    } catch {
      throw new Error("The private estimate store is unavailable.");
    }
  }
  return {
    async read(user, model, branch, knownRevision) {
      checkBranch(branch);
      const result = hostedRow.safeParse(await call("web_read_private_estimate", {
        p_person: user, p_model: model, p_branch: branch, p_known: knownRevision ?? null,
      }));
      if (!result.success) throw new Error("The private estimate store returned an invalid estimate.");
      return result.data;
    },
    async replace(user, model, branch, expectedRevision, book) {
      checkBranch(branch);
      const result = saved.safeParse(await call("web_replace_private_estimate", {
        p_person: user, p_model: model, p_branch: branch, p_expected: expectedRevision, p_book: book,
      }));
      if (!result.success) throw new Error("The private estimate store returned an invalid revision.");
      return result.data;
    },
  };
}
