/**
 * The editor's side of a drawing index: the schedule builder and the Columns
 * panel offer the sheet's discipline and set order, and the index heads its
 * groups with the words the Views and sheets panel uses.
 */
import { commandSchema, DEFAULT_SETTINGS, executeCommand, listDisciplines, type ModelState, type ScheduleDefinitionV2 } from '@permitzip/bim-kernel'
import { openScheduleWithFallback } from '@permitzip/bim-kernel/schedules'
import { registryCatalog } from '../src/editor/schedules/registry-catalog'
import { sheetGroupLabel } from '../src/editor/views-sheets/sheet-category'

const EMPTY: ModelState = { modelId: 'index', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }

it('offers discipline and set order beside the sheet fields a list already had', () => {
  const fields = registryCatalog(undefined, EMPTY).fieldsFor(['doc.sheet'])
  expect(fields.map((f) => f.path)).toEqual(['number', 'name', 'numbering_scope', 'revision', 'revision_date', 'revision_description', 'discipline', 'set_order'])
  expect(fields.slice(-2)).toEqual(['DISCIPLINE', 'SET ORDER'].map((label) => expect.objectContaining({ label, editable: false, aggregation: 'none' })))
})

it('heads each group with the words the sheet browser shows', () => {
  const given = [undefined, ...listDisciplines().map((d) => d.id), 'architecture', 'structure']
  const sheets = [...given.map((discipline, i) => ({ number: `Z-${i}`, discipline })), { number: 'A-101', discipline: undefined }, { number: 'S-101', discipline: undefined }]
  const model = sheets.reduce<ModelState>((m, { number, discipline }) => {
    const r = executeCommand(m, commandSchema.parse({ type: 'create_sheet', sheetId: number, number, name: number, ...(discipline ? { discipline } : {}) }))
    if (!r.ok) throw new Error(r.error.message)
    return r.model
  }, EMPTY)
  const def: ScheduleDefinitionV2 = {
    name: 'Index',
    source: { kind: 'classes', classes: ['doc.sheet'], includeSubclasses: true },
    columns: [{ id: 'number', kind: 'field', path: 'number' }],
    filters: [],
    sort: [{ path: 'set_order', direction: 'asc' }],
    groups: [{ path: 'discipline', header: true, footer: false, totals: false }],
    grandTotals: false,
    itemize: true,
    presentation: { kind: 'list' },
    display: { textSizeMm: 2.5, emptyText: 'NONE' },
  }
  const rows = openScheduleWithFallback(model, def, { viewId: 'index', revision: 0 }).rows()
  const headed = Object.fromEntries((rows.groups ?? []).flatMap((g) => rows.rowKeys.slice(g.start, g.start + g.count).map((key) => [key, g.label])))
  expect(headed).toEqual(Object.fromEntries(sheets.map((s) => [s.number, sheetGroupLabel(undefined, s.discipline, s.number)])))
  expect(headed).toMatchObject({ 'Z-0': 'Other', 'A-101': 'Architectural', 'S-101': 'Structural' })
})
