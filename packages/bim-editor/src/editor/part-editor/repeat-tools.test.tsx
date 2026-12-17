import '@testing-library/jest-dom'
import { pickOption } from '../../../__tests__/fixtures/pick-option'
import { fireEvent, render, screen } from '@testing-library/react'
import { exampleFoldingLeaves, isPartModel3, resolveDim, resolvePartModel, type PartModel2, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { RepeatTools } from './RepeatTools'

function fixture(): PartTypeDefinition {
  const def = exampleFoldingLeaves()
  if (!def.model || !isPartModel3(def.model)) throw Error('Missing fixture')
  const { id, features, profiles, sketches, symbols, referencePlanes, planDisplay, types } = def.model
  const model: PartModel2 = { schema: 2, id, features, profiles, sketches, symbols, referencePlanes, planDisplay, types }
  return { ...def, positions: [], model }
}
const change = jest.fn((d: PartTypeDefinition) => d)
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
beforeEach(() => { change.mockClear() })

test('select several features, link spacing, then change to a circular pattern in place', () => {
  const def = fixture()
  const ui = render(<RepeatTools def={def} change={change} tool="pattern" sourceId="second_leaf" />)
  fireEvent.click(screen.getByRole('checkbox', { name: 'First leaf' }))
  set('Feature name', 'Panels')
  pickOption('Link Spacing to parameter', 'Leaf width')
  set('Total items', '3')
  click('Y')
  click('Create pattern')
  const linear = change.mock.calls[0]![0]
  expect(linear.model!.features[3]).toMatchObject({ kind: 'pattern', name: 'Panels', features: ['first_leaf', 'second_leaf'],
    arrangement: { kind: 'linear', count: 3, spacing: { param: 'leaf_width' }, axis: 'y' } })
  expect(resolvePartModel(linear.model!, d => resolveDim(linear, {}, d)).program.steps).toHaveLength(7)
  expect(def.model!.features).toHaveLength(3)
  ui.rerender(<RepeatTools def={linear} change={change} tool="pattern" index={3} />)
  expect(screen.queryByRole('checkbox', { name: 'Panels' })).toBeNull()
  click('Circular')
  set('Center X', '2')
  set('Total angle', '180')
  expect(screen.getByText('90° apart')).toBeInTheDocument()
  click('Apply changes')
  const circular = change.mock.calls[1]![0]
  expect(circular.model!.features).toHaveLength(4)
  expect(circular.model!.features[3]).toMatchObject({ id: linear.model!.features[3]!.id,
    arrangement: { kind: 'circular', angle: 180, axis: 'z', center: { x: 50.8, y: 0, z: 0 } } })
})

test('a mirror follows a moving body and can be retargeted without changing its plane or joints', () => {
  const def = exampleFoldingLeaves()
  const ui = render(<RepeatTools def={def} change={change} tool="mirror" unit="mm" />)
  pickOption('Mirror plane', /New offset plane/)
  click('X')
  set('Plane offset', '-125')
  click('Create mirror')
  const mirrored = change.mock.calls[0]![0]
  const model = mirrored.model!
  if (!isPartModel3(model)) throw Error('Lost mechanism')
  expect(model.referencePlanes.at(-1)).toMatchObject({ axis: 'x', offset: -125 })
  expect(model.features[3]).toMatchObject({ kind: 'mirror', features: ['second_leaf'], plane: model.referencePlanes.at(-1)!.id })
  expect(model.bodies[1]!.features).toEqual(['second_leaf', model.features[3]!.id])
  ui.rerender(<RepeatTools def={mirrored} change={change} tool="mirror" index={3} unit="mm" />)
  pickOption('Mirror plane', /^Base/)
  click('Apply changes')
  const edited = change.mock.calls[1]![0].model!
  expect(edited.features[3]).toMatchObject({ kind: 'mirror', plane: 'base' })
  expect(edited.referencePlanes).toBe(model.referencePlanes)
  expect(edited).toMatchObject({ bodies: model.bodies, joints: model.joints })
})

test('source, spacing, count and formula validation prevent invalid edits', () => {
  render(<RepeatTools def={fixture()} change={change} tool="pattern" />)
  const create = screen.getByRole('button', { name: 'Create pattern' })
  for (const value of ['0', '1', '3.25', '201', 'unknown']) {
    set('Total items', value)
    expect(create).toBeDisabled()
  }
  set('Total items', '2 + 2')
  set('Spacing', '0')
  expect(create).toBeDisabled()
  set('Spacing', '-2')
  expect(create).toBeEnabled()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Second leaf' }))
  expect(create).toBeDisabled()
  expect(change).not.toHaveBeenCalled()
})
