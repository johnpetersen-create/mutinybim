/** @jest-environment node */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { exampleRooftopUnit, libraryPicture, paintPart, partPictures } from '@permitzip/bim-kernel'
import { LocalFirmParts } from '../src/firm-parts'

it('rolls the revision back if its receipt cannot be stored, then accepts the same request on retry', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mutiny-parts-rollback-'))
  const file = path.join(dir, 'parts.sqlite')
  const catalog = new LocalFirmParts(file)
  const observer = new LocalFirmParts(file)
  const fixture = new DatabaseSync(file)
  try {
    const request = { definition: exampleRooftopUnit(), requestId: 'save-1', baseRevision: 0 }
    fixture.exec("CREATE TRIGGER refuse_receipt BEFORE INSERT ON firm_part_receipts BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END")
    expect(() => catalog.publish(request)).toThrow('fixture receipt failure')
    expect(observer.list().partTypes).toEqual([])
    expect(fixture.prepare('SELECT COUNT(*) AS n FROM firm_part_receipts').get()?.n).toBe(0)
    fixture.exec('DROP TRIGGER refuse_receipt')
    const result = observer.publish(request)
    expect(result).toMatchObject({ status: 200, body: { receipt: { revision: 1, requestId: 'save-1' } } })
    expect(catalog.publish(request)).toEqual(result)
    expect(catalog.list().partTypes[0]?.revisions).toHaveLength(1)
    const future = { ...request.definition, category: 'future.fixture', hosting: 'on_a_track', extra: 'keep' }
    fixture.prepare('UPDATE firm_part_revisions SET definition = ?').run(JSON.stringify(future))
    expect(catalog.list().partTypes[0]?.definition).toMatchObject({ category: 'future.fixture', hosting: 'on_a_track', extra: 'keep' })
    // Kept when read; a new one is refused with the values it may be.
    expect(catalog.publish({ definition: { ...request.definition, hosting: 'on_a_track' }, requestId: 'save-2', baseRevision: 1 })).toEqual({
      status: 400, body: { error: "A part's mounting must be one of free, wall_face, ceiling, floor, suspended, ceiling_space, or left blank." },
    })
    expect(catalog.publish({ definition: { ...request.definition, hosting: 'suspended' }, requestId: 'save-3', baseRevision: 1 })).toMatchObject({
      status: 200, body: { receipt: { revision: 2, requestId: 'save-3' } },
    })
    expect(observer.list().partTypes[0]?.definition.hosting).toBe('suspended')
  } finally {
    fixture.close()
    observer.close()
    catalog.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([
  ['definition', '{}'],
  ['definition', JSON.stringify(exampleRooftopUnit())],
  ['sizes', '{"small":42}'],
  ['sizes', '{'],
])('isolates a damaged %s without hiding other families or changing the stored revision', (field, raw) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mutiny-parts-invalid-'))
  const file = path.join(dir, 'parts.sqlite')
  const catalog = new LocalFirmParts(file)
  const fixture = new DatabaseSync(file)
  try {
    const definition = exampleRooftopUnit()
    const bad = { ...definition, model: { ...definition.model, id: 'broken' } }
    expect(catalog.publish({ definition, requestId: 'good', baseRevision: 0 }).status).toBe(200)
    expect(catalog.publish({ definition: bad, requestId: 'bad', baseRevision: 0 }).status).toBe(200)
    fixture.prepare(`UPDATE firm_part_revisions SET ${field} = ? WHERE family = 'broken'`).run(raw)
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(catalog.list().partTypes.map(part => part.key)).toEqual([definition.model?.id])
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(new RegExp(`broken revision 1.*${field}`)))
    expect(catalog.publish({ definition: bad, requestId: 'retry', baseRevision: 0 }).status).toBe(409)
    expect(fixture.prepare(`SELECT ${field} AS value FROM firm_part_revisions WHERE family = 'broken'`).get()?.value).toBe(raw)
  } finally {
    fixture.close()
    catalog.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps what was drawn on a part and no picture file, whoever sends it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mutiny-parts-pictures-'))
  const catalog = new LocalFirmParts(path.join(dir, 'parts.sqlite'))
  try {
    const picture = { kind: 'picture', picture: { fileId: 'private-file', contentHash: `sha384:${'0'.repeat(96)}` }, x: 0, y: 0, width: 9, height: 9 } as const
    const color = { width: 64, height: 64, marks: [picture, { kind: 'rect', x: 0, y: 0, width: 9, height: 9, fill: '#ff0000' } as const] }
    const definition = paintPart(exampleRooftopUnit(), { id: 'part.skin', name: 'Skin', color: '#ffffff', textures: { paint: { color } } })
    expect(catalog.publish({ definition, requestId: 'direct', baseRevision: 0 }).status).toBe(200)
    const kept = JSON.stringify(catalog.list())
    expect(kept).toContain('part.skin')
    expect(kept).toContain('#ff0000')
    expect(kept).not.toContain('private-file')
  } finally {
    catalog.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('the pictures it keeps', () => {
  const png = (of: number, size = 64) => {
    const bytes = new Uint8Array(size)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 8, 0, 0, 0, 8])
    bytes[40] = of
    return bytes
  }
  const digestOf = (body: unknown) => (body && typeof body === 'object' && 'contentHash' in body ? String(body.contentHash) : '')
  let dir: string
  let catalog: LocalFirmParts
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'mutiny-parts-kept-'))
    catalog = new LocalFirmParts(path.join(dir, 'parts.sqlite'), 150)
  })
  afterEach(() => {
    catalog.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('are its own copies, named by their SHA-384 digest, each once, within its room', () => {
    const first = catalog.keepPicture(png(1))
    expect(first).toEqual({ status: 200, body: { contentHash: `sha384:${createHash('sha384').update(png(1)).digest('hex')}` } })
    expect(catalog.picture(digestOf(first.body))).toEqual({ mime: 'image/png', bytes: png(1) })
    expect(catalog.keepPicture(png(2)).status).toBe(200)
    const full = catalog.keepPicture(png(3))
    expect(full).toMatchObject({ status: 413, body: { error: expect.stringContaining('no room') } })
    // One it has takes no more room.
    expect(catalog.keepPicture(png(1))).toEqual(first)
    expect(catalog.keepPicture(new TextEncoder().encode('<svg onload="x()">')).status).toBe(400)
    expect(catalog.picture(`sha384:${'0'.repeat(96)}`)).toBeNull()
  })

  const badge = (...pictures: { fileId: string; contentHash: string }[]) => {
    const marks = pictures.map((picture) => ({ kind: 'picture', picture, x: 0, y: 0, width: 9, height: 9 }) as const)
    return paintPart(exampleRooftopUnit(), { id: 'part.badge', name: 'Badge', color: '#ffffff', textures: { paint: { color: { width: 64, height: 64, marks } } } })
  }

  it('that only another library has refuse the part, in words, until this one has them too', () => {
    const other = new LocalFirmParts(path.join(dir, 'other.sqlite'))
    try {
      const copy = libraryPicture(digestOf(catalog.keepPicture(png(1)).body))
      const request = { definition: badge(copy), requestId: 'badge', baseRevision: 0 }
      expect(catalog.publish(request).status).toBe(200)
      expect(other.publish(request)).toEqual({ status: 422, body: { error: expect.stringContaining("doesn't have a picture") } })
      expect(other.list().partTypes).toEqual([])
      other.keepPicture(png(1))
      expect(other.publish(request).status).toBe(200)
      const stored = other.list().partTypes[0]?.definition
      expect(stored && 'materials' in stored ? partPictures({ materials: stored.materials }) : null).toEqual([copy])
    } finally {
      other.close()
    }
  })

  it('are all a published part can name, never a project file', () => {
    const contentHash = digestOf(catalog.keepPicture(png(1)).body)
    const definition = badge({ fileId: 'private-file', contentHash }, libraryPicture(contentHash))
    expect(catalog.publish({ definition, requestId: 'badge', baseRevision: 0 }).status).toBe(200)
    const stored = catalog.list().partTypes[0]?.definition
    expect(stored && 'materials' in stored ? partPictures({ materials: stored.materials }) : null).toEqual([libraryPicture(contentHash)])
    expect(JSON.stringify(stored)).not.toContain('private-file')
  })
})
