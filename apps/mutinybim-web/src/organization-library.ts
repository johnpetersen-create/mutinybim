// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { titleBlockRowSchema } from "@permitzip/bim-kernel";
import { TITLE_BLOCK_FONT_FACES } from "@permitzip/bim-script";
import { loadBundle, makeItem, withContentHash, type LibraryItem } from "@permitzip/bim-library";
import { bimFormulaEngine, bimUnitsCatalog } from "@permitzip/bim-library/bim-formula";
import type { Organizations } from "./organizations";
import type { OrganizationLibrary, Publication } from "./organization-library-store";
import { digestSha512 } from "./secrets";

const team = z.string().min(1).max(100);
const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("organizations") }),
  z.object({ action: z.literal("catalog"), team }),
  z.object({ action: z.literal("read"), team, id: z.string().min(1).max(200), revision: z.number().int().positive().max(2147483647) }),
  z.object({ action: z.literal("preview"), team, bundle: z.record(z.string(), z.unknown()) }),
  z.object({ action: z.literal("publish"), team, bundle: z.record(z.string(), z.unknown()), preview: z.string().length(128) }),
]);
const unavailable = { status: 403, body: { error: "Reopen the library with an account that has access." } };
const invalid = (error: string) => ({ status: 422, body: { error } });
const conflict = { status: 409, body: { error: "The library or file changed. Preview the file again." } };
const ok = (body: unknown) => ({ status: 200, body });

function proposed(item: LibraryItem, base: number): Publication | null {
  if (item.type !== "title_block" && item.type !== "part_type") return null;
  const { id, name } = item.body;
  // Keep an imported revision for the first upload. Subsequent numbers belong to this organization.
  const revision = base ? base + 1 : item.body.revision;
  if (revision > 2147483647) return null;
  if (item.type === "title_block") {
    const row = titleBlockRowSchema.safeParse({ id, name, revision, definition: item.body.definition });
    if (!row.success) return null;
    const { fonts, paperName } = row.data.definition;
    if (!item.body.paperSizes.includes(paperName) || Object.values(fonts).some(font =>
      !TITLE_BLOCK_FONT_FACES.some(face => face.file === font.file && face.family === font.family && face.weight === font.weight))) return null;
    const next = withContentHash(makeItem("title_block", { ...item.body, definition: row.data.definition, revision }));
    return { id, name, revision, kind: item.type, label: paperName, base, body: JSON.stringify(next) };
  }
  const next = withContentHash(makeItem("part_type", { ...item.body, revision }));
  return { id, name, revision, kind: item.type, label: item.body.key, base, body: JSON.stringify(next) };
}

export async function libraryRequest(db: { organizations: Organizations; organizationLibrary: OrganizationLibrary }, actor: string, raw: unknown) {
  const input = requestSchema.safeParse(raw);
  if (!input.success) return invalid("Choose a library and a valid request.");
  const q = input.data;
  if (q.action === "organizations") {
    const { groups } = await db.organizations.read(actor);
    return ok({ groups: groups.filter(g => g.role).map(({ id, name }) => ({ id, name })) });
  }
  if (q.action === "read") {
    const result = await db.organizationLibrary(actor, q.team, q);
    if (result.status !== "read") return unavailable;
    // Keep the original ID on export. A sheet carries an opaque, organization-specific identity.
    return ok({ item: JSON.parse(result.body) as unknown, sheetId: "org:" + digestSha512(JSON.stringify([q.team, q.id])) });
  }
  const catalog = await db.organizationLibrary(actor, q.team, { action: "catalog" });
  if (catalog.status !== "catalog") return unavailable;
  if (q.action === "catalog") return ok(catalog);
  if (!catalog.canAdd && !catalog.canPublish) return unavailable;
  const loaded = loadBundle(q.bundle, { formula: bimFormulaEngine, units: bimUnitsCatalog });
  if (!loaded.ok) return invalid(loaded.problems[0]?.message ?? "Check the library file.");
  if (!loaded.items.length || loaded.items.length > 50) return invalid("Choose a file with 1 to 50 title blocks or part types.");
  const rows: Publication[] = [];
  for (const item of loaded.items) {
    const previous = catalog.entries.find(e => e.id === item.body.id);
    if (previous && !catalog.canPublish) return { status: 403, body: {
      error: "This file includes an existing ID. Choose only new items or ask an owner or admin to publish the revision.",
    } };
    if (previous && previous.kind !== item.type) return invalid("Choose another ID. This ID belongs to a different kind of item.");
    if (rows.some(r => r.id === item.body.id)) return invalid("Use each item ID once.");
    const row = proposed(item, previous?.revision ?? 0);
    if (!row) return invalid("Use only supported title blocks and part types. Check paper sizes, layout, revision and available fonts.");
    rows.push(row);
  }
  const preview = digestSha512(JSON.stringify([actor, q.team, rows]));
  if (q.action === "preview") return ok({ preview, changes: rows.map(r => ({
    id: r.id, name: r.name, kind: r.kind, revision: r.revision, base: r.base, label: r.label, item: JSON.parse(r.body) as unknown,
  })) });
  if (q.preview !== preview) return conflict;
  const result = await db.organizationLibrary(actor, q.team, { action: "publish", rows });
  if (result.status === "conflict") return conflict;
  return result.status === "saved" ? ok({ saved: rows.length }) : unavailable;
}
