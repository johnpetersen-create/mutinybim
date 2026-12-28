/**
 * @jest-environment node
 *
 * The schedule builder offers a value a script stored on its elements under
 * its own name, typed as the grid shows it.
 */
import { DEFAULT_SETTINGS, commandSchema, executeCommand, withUpgradePolicy, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { registryCatalog } from '../src/editor/schedules/registry-catalog'

function apply(model: ModelState, command: object): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)))
  if (!r.ok) throw new Error(r.error.message)
  return r.model
}

it('offers stored values of the listed classes only', () => {
  let model: ModelState = { modelId: 'stored-fields', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  model = apply(model, { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 })
  model = apply(model, { type: 'create_element', elementId: 'b1', kind: 'beam', levelId: 'L1', placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, values: { 'demo.lead_weeks': 4 } })
  const offered = (classId: string) => registryCatalog(undefined, model).fieldsFor([classId]).filter((f) => f.path.startsWith('demo.'))
  expect(offered('struct.beam')).toEqual([{ path: 'demo.lead_weeks', label: 'LEAD WEEKS', valueType: 'quantity', kind: 'dimensionless', unit: '1', editable: true, aggregation: 'none' }])
  expect(offered('arch.wall')).toEqual([])
})

it('offers the same quantity totals as schedule shorthand and honors field exclusions', () => {
  const catalog = registryCatalog()
  const rooms = catalog.fieldsFor(['arch.room'])
  expect(rooms.find(f => f.path === 'area')?.aggregation).toBe('sum')
  expect(rooms.find(f => f.path === 'name')?.aggregation).toBe('none')
  expect(catalog.fieldsFor(['gen.level']).find(f => f.path === 'elevation')?.aggregation).toBe('none')
})
