// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as breathe } from "node:timers/promises";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import { makePlayCopy, modelEnvelopeSchema, type ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";
import type { WebStore } from "./db";
import type { ModelFile } from "./model-files";
import { namedMeshFile, type ModelMeshFiles } from "./model-mesh-files";
import { can } from "./organization-permissions";
import type { Organization } from "./organizations";
import { showcasePoster } from "./showcase-poster";

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const MiB = 1024 * 1024;

export const draftFields = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(400),
  organization: z.union([z.literal(""), z.uuid()]),
  slug: z.string().max(120).regex(/^[a-z0-9-]*$/),
  revision: z.number().int().nonnegative(),
  file: z.string().max(200),
});
const metadata = draftFields.extend({
  requestId: z.uuid().optional(), hasPoster: z.literal(true).optional(),
  coverVersion: z.uuid().optional(), customCover: z.boolean().optional(),
  company: z.string().max(100), fileName: z.string(), fileHash: z.string(),
  omissions: z.number().int().nonnegative(),
});
const row = z.looseObject({
  id: z.uuid(), model: z.string(), owner: z.string(), details: z.string(),
  link: z.uuid().nullable(), listed: z.number(), portfolio: z.number(),
});
const columns = "id, model, owner, details, link, listed, portfolio";
function read(value: unknown) {
  const record = row.parse(value);
  return { ...record, ...metadata.parse(JSON.parse(record.details)) };
}
export type Release = ReturnType<typeof read>;
export const canRepresent = (group: Organization) =>
  Boolean(group.grant) && can(group, "publish");

export function showcaseEmbed(url: string): string {
  return `<iframe src="${url}" title="3D walkthrough" width="100%" height="600" loading="lazy" allowfullscreen referrerpolicy="no-referrer"></iframe>`;
}

export function drawing(file: ModelFile, model: string, revision: number): boolean {
  return file.model_id === model && file.revision === revision && file.content_type === "application/pdf"
    && (file.kind === "printed_set" || file.kind === "issued_set" || file.kind === "export_pdf");
}

/** Serialize just what the guest sees. Never persist the incremental reader, source or history. */
export async function freezeWalk(model: ModelState, kept: ModelMeshFiles) {
  const steps = makePlayCopy(model);
  let step = steps.next();
  while (!step.done) {
    await breathe();
    step = steps.next();
  }
  const copy = step.value;
  const body = JSON.stringify({ model: copy.model, startViewId: copy.startViewId });
  if (Buffer.byteLength(body) > 96 * MiB) return null;
  const scene = await compress(body);
  const shapes = new Map<string, Uint8Array>();
  let size = scene.byteLength;
  for (const digest of copy.meshFiles) {
    const bytes = await namedMeshFile(model.modelId, model, digest, kept);
    if (!bytes || (size += bytes.byteLength) > 64 * MiB) return null;
    shapes.set(digest, bytes);
  }
  const left = copy.leftOut;
  const omissions = left.fileParts + left.lamps + left.pictures + left.sounds +
    Object.values(left.kinds).reduce((a, b) => a + b, 0);
  const poster = await showcasePoster(copy);
  const include = poster && size + poster.byteLength <= 64 * MiB;
  return { scene, shapes, size: include ? size + poster.byteLength : size, omissions, ...(include ? { poster } : {}) };
}

/** Lives beside the saved models on the single web authority's persistent volume.
 * Private IDs never become public. A withdrawn link is never issued again. */
export class Showcases {
  private opened?: DatabaseSync;
  constructor(private readonly file: string, private readonly records: WebStore) {}
  private get db() {
    if (this.opened) return this.opened;
    const db = new DatabaseSync(this.file);
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS releases(
        id TEXT PRIMARY KEY, model TEXT NOT NULL, owner TEXT NOT NULL, details TEXT NOT NULL,
        organization TEXT NOT NULL, slug TEXT NOT NULL, size INTEGER NOT NULL, scene BLOB NOT NULL,
        link TEXT UNIQUE, listed INTEGER DEFAULT 0, portfolio INTEGER DEFAULT 0, published INTEGER
      );
      CREATE INDEX IF NOT EXISTS mine ON releases(model,owner);
      CREATE INDEX IF NOT EXISTS gallery ON releases(listed,published);
      CREATE INDEX IF NOT EXISTS portfolios ON releases(organization,portfolio,published);
      CREATE TABLE IF NOT EXISTS posters(
        release TEXT PRIMARY KEY REFERENCES releases(id) ON UPDATE CASCADE ON DELETE CASCADE, body BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shapes(
        release TEXT REFERENCES releases(id) ON UPDATE CASCADE ON DELETE CASCADE, digest TEXT, body BLOB NOT NULL,
        PRIMARY KEY(release,digest)
      );
    `);
    this.opened = db;
    return db;
  }
  close() { this.opened?.close(); }

  mine(model: string, owner: string) {
    return this.db.prepare("SELECT " + columns + " FROM releases WHERE model=? AND owner=? ORDER BY rowid DESC").all(model, owner).map(read);
  }

  save(model: string, owner: string, details: z.infer<typeof metadata>, walk: NonNullable<Awaited<ReturnType<typeof freezeWalk>>>) {
    const id = randomUUID();
    const data = metadata.parse({ ...details, hasPoster: walk.poster ? true : undefined });
    const db = this.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const usage = db.prepare("SELECT count(*) AS n, coalesce(sum(size),0) AS bytes FROM releases WHERE owner=?").get(owner);
      const total = db.prepare("SELECT coalesce(sum(size),0) AS bytes FROM releases").get();
      if (Number(usage?.n) >= 32 || Number(usage?.bytes) + walk.size > 256 * MiB || Number(total?.bytes) + walk.size > 1024 * MiB) {
        db.exec("ROLLBACK");
        return false;
      }
      db.prepare("INSERT INTO releases(id,model,owner,details,organization,slug,size,scene) VALUES(?,?,?,?,?,?,?,?)")
        .run(id, model, owner, JSON.stringify(data), data.organization, data.slug, walk.size, walk.scene);
      if (walk.poster) db.prepare("INSERT INTO posters(release,body) VALUES(?,?)").run(id, walk.poster);
      const add = db.prepare("INSERT INTO shapes(release,digest,body) VALUES(?,?,?)");
      for (const [key, bytes] of walk.shapes) add.run(id, key, bytes);
      db.exec("COMMIT");
      return { id, model, owner, details: JSON.stringify(data), ...data, link: null, listed: 0, portfolio: 0 };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  // Rebuild only from the frozen guest projection, even after Main changes.
  async automaticCover(item: Release) {
    const bytes = this.bytes(item);
    if (!bytes) return;
    const json = await decompress(bytes, { maxOutputLength: 96 * MiB });
    const scene = z.looseObject({ model: modelEnvelopeSchema }).parse(JSON.parse(json.toString()));
    return showcasePoster(scene, "requested");
  }

  // Only display metadata and PNG bytes may change. Rotate a private ID so
  // approval to publish an older cover cannot publish a different picture.
  setCover(item: Release, image: Uint8Array | undefined, customCover: boolean) {
    const db = this.db;
    const id = item.link ? item.id : randomUUID();
    const details = JSON.stringify(metadata.parse({
      ...item, hasPoster: image ? true : undefined, coverVersion: randomUUID(), customCover,
    }));
    db.exec("BEGIN IMMEDIATE");
    try {
      const stored = db.prepare("SELECT coalesce(length(body),0) AS bytes FROM posters WHERE release=?").get(item.id);
      const delta = (image?.byteLength ?? 0) - Number(stored?.bytes ?? 0);
      const updated = db.prepare(`UPDATE releases SET id=?, details=?, size=size+?
        WHERE id=? AND model=? AND owner=? AND link IS ? AND details=?
        AND size+? <= ? AND (SELECT sum(size) FROM releases WHERE owner=?)+? <= ?
        AND (SELECT sum(size) FROM releases)+? <= ?`)
        .run(id, details, delta, item.id, item.model, item.owner, item.link, item.details,
          delta, 64 * MiB, item.owner, delta, 256 * MiB, delta, 1024 * MiB);
      if (!updated.changes) {
        db.exec("ROLLBACK");
        return null;
      }
      if (image) db.prepare("INSERT OR REPLACE INTO posters(release,body) VALUES(?,?)").run(id, image);
      else db.prepare("DELETE FROM posters WHERE release=?").run(id);
      const result = read(db.prepare("SELECT " + columns + " FROM releases WHERE id=?").get(id));
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  publish(item: Release, listed: boolean, portfolio: boolean) {
    if (portfolio && !item.organization) return false;
    const link = randomUUID();
    const result = this.db.prepare("UPDATE releases SET link=?,listed=?,portfolio=?,published=? WHERE id=? AND model=? AND owner=? AND link IS NULL")
      .run(link, Number(listed), Number(portfolio), Date.now(), item.id, item.model, item.owner);
    return result.changes === 1 && { ...item, link, listed: Number(listed), portfolio: Number(portfolio) };
  }
  withdraw(item: Release) {
    // Retire the private form identity too. A delayed publish request must not
    // create a fresh link after the owner has withdrawn the first one.
    const id = randomUUID();
    const result = this.db.prepare("UPDATE releases SET id=?,link=NULL,listed=0,portfolio=0,published=NULL WHERE id=? AND link=?")
      .run(id, item.id, item.link);
    return result.changes === 1 && { ...item, id, link: null, listed: 0, portfolio: 0 };
  }
  discard(item: Release) {
    return this.db.prepare("DELETE FROM releases WHERE id=? AND link IS NULL").run(item.id).changes === 1;
  }
  forget(model: string, owner: string) {
    this.db.prepare("DELETE FROM releases WHERE model=? AND owner=?").run(model, owner);
  }

  // A public cover is the only part of someone else's release a company
  // can manage. The owner's directory proves the live model grant. The
  // acting member's directory proves permission in that exact organization.
  async companyCovers(actor: string, model: string) {
    const access = await this.records.accessTo(actor, model);
    if (!access || access.access === "owner" || access.model.is_template || access.model.id !== model) return [];
    const owner = access.model.owner_id;
    const candidates = this.db.prepare("SELECT " + columns + " FROM releases WHERE model=? AND owner=? " +
      "AND link IS NOT NULL AND organization<>'' AND (listed=1 OR portfolio=1) ORDER BY published DESC").all(model, owner).map(read);
    if (!candidates.length) return [];
    const [person, publisher, memberships, shares] = await Promise.all([
      this.records.userById(actor), this.records.userById(owner),
      this.records.organizations.read(actor, model), this.records.organizations.read(owner, model),
    ]);
    if (!person?.email_confirmed_at || !publisher?.email_confirmed_at) return [];
    const managed = new Set(memberships.groups.filter(g => can(g, "covers")).map(g => g.id));
    const active = new Map(shares.groups.filter(canRepresent).map(g => [g.id, g.name]));
    return candidates.filter(item => managed.has(item.organization) &&
      active.get(item.organization) === item.company && this.current(item));
  }

  async authorized(item: Release) {
    const { owner, model, organization } = item;
    const found = await this.records.accessTo(owner, model);
    if (found?.access !== "owner" || found.model.is_template || !(await this.records.userById(owner))?.email_confirmed_at) return false;
    if (!organization) return true;
    return (await this.records.organizations.read(owner, model)).groups.some((g) =>
      g.id === organization && g.name === item.company && canRepresent(g));
  }

  async resolve(key: string, previewOwner?: string) {
    const raw = previewOwner
      ? this.db.prepare("SELECT " + columns + " FROM releases WHERE id=? AND owner=?").get(key, previewOwner)
      : this.db.prepare("SELECT " + columns + " FROM releases WHERE link=?").get(key);
    if (!raw) return null;
    const item = read(raw);
    if (!await this.authorized(item)) return null;
    return this.current(item) ? item : null;
  }

  current(item: Release) {
    return Boolean(this.db.prepare("SELECT 1 FROM releases WHERE id=? AND link IS ?").get(item.id, item.link));
  }

  poster(item: Release) {
    if (!item.hasPoster || !this.current(item)) return null;
    const image = this.db.prepare("SELECT body FROM posters WHERE release=?").get(item.id)?.body;
    return image instanceof Uint8Array ? image : null;
  }

  bytes(item: Release, digest?: string) {
    if (!this.current(item)) return null;
    const blob = digest === undefined
      ? this.db.prepare("SELECT scene AS body FROM releases WHERE id=?").get(item.id)
      : this.db.prepare("SELECT body FROM shapes WHERE release=? AND digest=?").get(item.id, digest);
    return blob?.body instanceof Uint8Array ? blob.body : null;
  }

  async catalog(organization: string, slug: string) {
    const rows = organization
      ? this.db.prepare("SELECT " + columns + " FROM releases WHERE portfolio=1 AND organization=? AND (?='' OR slug=?) ORDER BY published DESC LIMIT 24").all(organization, slug, slug)
      : this.db.prepare("SELECT " + columns + " FROM releases WHERE listed=1 ORDER BY published DESC LIMIT 24").all();
    const allowed = await Promise.all(rows.map(async (value) => {
      const item = read(value);
      return await this.authorized(item) ? item : null;
    }));
    return allowed.flatMap((item) => item?.link && this.current(item) ? [{
      id: item.link, title: item.title, description: item.description, company: item.company, drawings: !!item.file,
      ...(organization ? { organization, slug: item.slug } : {}),
      ...(item.hasPoster ? { hasPoster: true } : {}),
    }] : []);
  }
}
