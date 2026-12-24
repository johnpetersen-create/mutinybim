/** @jest-environment node */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { exampleRooftopUnit, paintPart } from '@permitzip/bim-kernel'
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
    const future = { ...request.definition, category: 'future.fixture', extra: 'keep' }
    fixture.prepare('UPDATE firm_part_revisions SET definition = ?').run(JSON.stringify(future))
    expect(catalog.list().partTypes[0]?.definition).toMatchObject({ category: 'future.fixture', extra: 'keep' })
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
