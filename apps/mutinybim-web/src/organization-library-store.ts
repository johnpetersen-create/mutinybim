// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { authority, can } from "./organization-permissions";

const metadata = z.object({
  id: z.string(), kind: z.enum(["title_block", "part_type"]), name: z.string(), revision: z.number().int().positive(),
  label: z.string(), published: z.string(),
});
export type LibraryRevision = z.infer<typeof metadata>;
export type Publication = Omit<LibraryRevision, "published"> & { base: number; body: string };
type Operation = { action: "catalog" } | { action: "read"; id: string; revision: number }
  | { action: "publish"; rows: Publication[] };
const result = z.discriminatedUnion("status", [
  // Older hosts only report canPublish (full publication, including revisions).
  z.object({ status: z.literal("catalog"), canAdd: z.boolean().optional(), canPublish: z.boolean(), entries: z.array(metadata) }),
  z.object({ status: z.literal("read"), body: z.string() }),
  z.object({ status: z.literal("saved") }), z.object({ status: z.literal("conflict") }),
  z.object({ status: z.literal("unavailable") }),
]);
export type OrganizationLibrary = (actor: string, team: string, request: Operation) => Promise<z.infer<typeof result>>;

export const LIBRARY_SCHEMA = `
CREATE TABLE IF NOT EXISTS organization_library (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
  kind TEXT NOT NULL CHECK(kind IN ('title_block','part_type')),
  name TEXT NOT NULL, label TEXT NOT NULL, body TEXT NOT NULL,
  published TEXT NOT NULL, author TEXT NOT NULL,
  PRIMARY KEY (team_id,id,revision)
);`;

// A transaction covers both the membership check and the full compare-and-append.
// A model grant is never consulted. No private response is cached across requests.
export function sqliteLibrary(db: DatabaseSync, transaction: <T>(fn: () => T) => T): OrganizationLibrary {
  return async (actor, team, request) => transaction(() => {
    const membership = db.prepare("SELECT role, rights FROM organization_authority WHERE team_id=? AND user_id=?").get(team, actor);
    if (!membership) return { status: "unavailable" } as const;
    const canPublish = can(authority.parse(membership), "admin");
    if (request.action === "catalog") {
      const entries = db.prepare("SELECT id, kind, name, revision, label, published FROM organization_library WHERE team_id=? ORDER BY id, revision DESC").all(team);
      return { status: "catalog", canAdd: true, canPublish, entries: metadata.array().parse(entries) } as const;
    }
    if (request.action === "read") {
      const row = db.prepare("SELECT body FROM organization_library WHERE team_id=? AND id=? AND revision=?").get(team, request.id, request.revision);
      return typeof row?.body === "string" ? { status: "read", body: row.body } as const : { status: "unavailable" } as const;
    }
    // A zero base must still match the stored head below, including after a competing insert.
    if (!canPublish && request.rows.some(row => row.base !== 0)) return { status: "unavailable" } as const;
    const latest = db.prepare("SELECT kind, revision FROM organization_library WHERE team_id=? AND id=? ORDER BY revision DESC LIMIT 1");
    const ids = new Set<string>();
    for (const row of request.rows) {
      const old = latest.get(team, row.id);
      if (ids.has(row.id) || (old?.revision ?? 0) !== row.base || row.revision <= row.base || (old && old.kind !== row.kind)) {
        return { status: "conflict" } as const;
      }
      ids.add(row.id);
    }
    const insert = db.prepare("INSERT INTO organization_library(team_id,id,revision,kind,name,label,body,published,author) VALUES(?,?,?,?,?,?,?,?,?)");
    const now = new Date().toISOString();
    for (const r of request.rows) insert.run(team, r.id, r.revision, r.kind, r.name, r.label, r.body, now, actor);
    return { status: "saved" } as const;
  });
}

export function hostedLibrary(rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown>): OrganizationLibrary {
  return async (actor, team, request) => result.parse(await rpc("web_organization_library", {
    p_actor: actor, p_team: team, p_request: request,
  }));
}
