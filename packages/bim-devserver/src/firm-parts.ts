import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { DatabaseSync } from 'node:sqlite'
import { canonicalJson, isLibraryPicture, PART_HOSTING_MODES, partPictures, partTypeDefinitionSchema, partTypeIssues, partWithoutPictures, PICTURE_LIMITS, readPictureFile, storedPartTypeDefinitionSchema, type StoredPartTypeDefinition } from '@permitzip/bim-kernel'
import type { EditorPartPublishReceipt } from '@permitzip/bim-editor-host'
import { drawnPartItemId, sizeHashes, type LibraryPartTypeEntry } from '@permitzip/bim-editor/contracts/bim/firm-part-versions'

type ListedPart = Omit<LibraryPartTypeEntry, 'definition'> & { readonly definition: StoredPartTypeDefinition }
const sizesSchema = z.record(z.string(), z.string())

function readColumn<T>(text: unknown, schema: z.ZodType<T>, label: string): T {
  if (typeof text !== 'string') throw new Error(`Cannot read ${label}.`)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (cause) {
    throw new Error(`Cannot read ${label} as JSON.`, { cause })
  }
  const result = schema.safeParse(value)
  if (!result.success) throw new Error(`Invalid ${label}.`)
  return result.data
}

// Keep the original JSON after validation, including fields the reader does not use.
const definitionSchema = z.custom<StoredPartTypeDefinition>(value => storedPartTypeDefinitionSchema.safeParse(value).success)

type Outcome = 'saved' | 'up_to_date'

function success(receipt: EditorPartPublishReceipt, outcome: Outcome) {
  const revision = receipt.revision
  return { status: 200, body: outcome === 'saved'
    ? { status: outcome, summary: { revision }, receipt }
    : { status: outcome, revision, receipt } }
}

/** One local, file-backed catalog shared by every project using this demo server. */
export class LocalFirmParts {
  readonly id: string
  private readonly db: DatabaseSync

  /** `pictureRoom`: how many bytes of pictures it keeps in all. */
  constructor(file: string, private readonly pictureRoom = 256 * 1024 ** 2) {
    const db = new DatabaseSync(file)
    this.db = db
    try {
      db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA synchronous = FULL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS firm_parts_catalog (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS firm_part_revisions (
          family TEXT NOT NULL, revision INTEGER NOT NULL, definition TEXT NOT NULL, sizes TEXT NOT NULL,
          PRIMARY KEY (family, revision)
        );
        CREATE TABLE IF NOT EXISTS firm_part_receipts (
          request_id TEXT PRIMARY KEY, family TEXT NOT NULL, base INTEGER NOT NULL, payload_hash TEXT NOT NULL,
          revision INTEGER NOT NULL, outcome TEXT NOT NULL CHECK (outcome IN ('saved','up_to_date')),
          FOREIGN KEY (family, revision) REFERENCES firm_part_revisions (family, revision)
        );
        CREATE TABLE IF NOT EXISTS firm_part_pictures (
          digest TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL
        );
      `)
      db.prepare('INSERT OR IGNORE INTO firm_parts_catalog VALUES (1, ?)').run(randomUUID())
      const catalog = db.prepare('SELECT id FROM firm_parts_catalog WHERE singleton = 1').get()
      if (!catalog) throw new Error('The firm parts catalog has no id.')
      this.id = String(catalog.id)
    } catch (err) {
      db.close()
      throw err
    }
  }

  close() { this.db.close() }

  list(): { canPublish: true; partTypes: ListedPart[] } {
    const entries: ListedPart[] = []
    const rows = this.db.prepare(`
      SELECT family, revision, sizes, CASE WHEN revision = (
        SELECT MAX(head.revision) FROM firm_part_revisions head WHERE head.family = r.family
      ) THEN definition END AS latest
      FROM firm_part_revisions r ORDER BY family, revision DESC
    `).all()
    // A part from a newer editor may be unreadable here. Never substitute an
    // older revision or mix its history with the next family.
    for (const [key, versions] of Map.groupBy(rows, row => String(row.family))) {
      const head = versions[0]
      if (!head) continue
      const revision = Number(head.revision)
      const label = `firm part ${key} revision ${revision} definition`
      try {
        const definition = readColumn(head.latest, definitionSchema, label)
        if (definition.model?.id !== key || definition.source.kind === 'script') throw new Error(`Invalid ${label}.`)
        const revisions = versions.map(row => ({
          revision: Number(row.revision),
          sizes: readColumn(row.sizes, sizesSchema, `firm part ${key} revision ${row.revision} sizes`),
        }))
        entries.push({ id: drawnPartItemId(key), key, name: definition.familyName, revision, definition, revisions, scope: 'firm', provenance: null })
      } catch (err) {
        console.error('[firm-parts] Skipping unreadable family.', err instanceof Error ? err.message : label)
      }
    }
    return { canPublish: true, partTypes: entries }
  }

  /** Its own copy of a picture, named by what is in it. */
  keepPicture(bytes: Uint8Array): { status: number; body: unknown } {
    const file = bytes.length > PICTURE_LIMITS.bytes ? { problem: `The picture is over ${PICTURE_LIMITS.bytes / 1024 ** 2} MB.` } : readPictureFile(bytes)
    if ('problem' in file) return { status: 400, body: { error: file.problem } }
    const contentHash = `sha384:${createHash('sha384').update(bytes).digest('hex')}`
    const db = this.db
    db.exec('BEGIN IMMEDIATE')
    try {
      if (!this.holds(contentHash)) {
        const used = Number(db.prepare('SELECT COALESCE(SUM(LENGTH(bytes)), 0) AS used FROM firm_part_pictures').get()?.used)
        if (used + bytes.length > this.pictureRoom) {
          db.exec('ROLLBACK')
          return { status: 413, body: { error: `This library has no room for the picture. It keeps ${Math.round(this.pictureRoom / 1024 ** 2)} MB of pictures at most.` } }
        }
        db.prepare('INSERT INTO firm_part_pictures (digest, mime, bytes) VALUES (?,?,?)').run(contentHash, file.mime, bytes)
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    return { status: 200, body: { contentHash } }
  }

  picture(contentHash: string): { mime: string; bytes: Uint8Array } | null {
    const row = this.db.prepare('SELECT mime, bytes FROM firm_part_pictures WHERE digest = ?').get(contentHash)
    return row?.bytes instanceof Uint8Array ? { mime: String(row.mime), bytes: row.bytes } : null
  }

  private holds(contentHash: string): boolean {
    return this.db.prepare('SELECT 1 FROM firm_part_pictures WHERE digest = ?').get(contentHash) !== undefined
  }

  publish(input: unknown): { status: number; body: unknown } {
    if (!input || typeof input !== 'object' || !('requestId' in input) || typeof input.requestId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(input.requestId) || !('baseRevision' in input) ||
        typeof input.baseRevision !== 'number' || !Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0 || !('definition' in input)) {
      return { status: 400, body: { error: 'A publish needs a request ID, a nonnegative base revision and a part definition.' } }
    }
    const { requestId, baseRevision } = input
    const payloadHash = createHash('sha256').update(canonicalJson(input.definition)).digest('hex')
    const db = this.db
    db.exec('BEGIN IMMEDIATE')
    try {
      // Read the receipt first, even if a later writer has already advanced the family.
      const prior = db.prepare('SELECT * FROM firm_part_receipts WHERE request_id = ?').get(requestId)
      if (prior) {
        db.exec('COMMIT')
        if (prior.base !== baseRevision || prior.payload_hash !== payloadHash) {
          return { status: 422, body: { error: 'This publish ID already belongs to a different request.' } }
        }
        return success({ requestId, familyId: drawnPartItemId(String(prior.family)), baseRevision, revision: Number(prior.revision) }, prior.outcome as Outcome)
      }

      const parsed = partTypeDefinitionSchema.safeParse(input.definition)
      if (parsed.error?.issues.some(i => i.path[0] === 'hosting')) {
        db.exec('ROLLBACK')
        return { status: 400, body: { error: `A part's mounting must be one of ${PART_HOSTING_MODES.join(', ')}, or left blank.` } }
      }
      const family = parsed.success && parsed.data.model?.id
      if (!parsed.success || !family || parsed.data.source.kind === 'script') {
        db.exec('ROLLBACK')
        return { status: 400, body: { error: 'A firm part must have a valid drawn definition and family ID.' } }
      }
      // A copy another library keeps. Saving without it would lose the picture and call that a success.
      if (partPictures(parsed.data).some(({ fileId, contentHash }) => isLibraryPicture(fileId) && !this.holds(contentHash))) {
        db.exec('ROLLBACK')
        return { status: 422, body: { error: "This library doesn't have a picture that's on this part. Put the picture on the part again, then publish." } }
      }
      const { definition } = partWithoutPictures(parsed.data, ({ fileId, contentHash }) => (isLibraryPicture(fileId) && this.holds(contentHash) ? contentHash : null))
      const issue = partTypeIssues(definition)[0]
      if (issue) {
        db.exec('ROLLBACK')
        return { status: 400, body: { error: issue.message } }
      }
      const head = db.prepare('SELECT revision, definition FROM firm_part_revisions WHERE family = ? ORDER BY revision DESC LIMIT 1').get(family)
      const currentRevision = Number(head?.revision ?? 0)
      if (baseRevision !== currentRevision) {
        db.exec('ROLLBACK')
        return { status: 409, body: { currentRevision } }
      }
      const content = canonicalJson(definition)
      const outcome: Outcome = content === head?.definition ? 'up_to_date' : 'saved'
      const revision = outcome === 'saved' ? currentRevision + 1 : currentRevision
      if (outcome === 'saved') {
        db.prepare('INSERT INTO firm_part_revisions (family,revision,definition,sizes) VALUES (?,?,?,?)')
          .run(family, revision, content, JSON.stringify(sizeHashes({ key: family, definition })))
      }
      db.prepare('INSERT INTO firm_part_receipts (request_id,family,base,payload_hash,revision,outcome) VALUES (?,?,?,?,?,?)')
        .run(requestId, family, baseRevision, payloadHash, revision, outcome)
      db.exec('COMMIT')
      return success({ requestId, familyId: drawnPartItemId(family), baseRevision, revision }, outcome)
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
}
