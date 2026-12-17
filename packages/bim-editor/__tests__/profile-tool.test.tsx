import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { partDefinition, partTypeDefinitionSchema, resolveGeometry, type PartPrimitive } from '@permitzip/bim-kernel'
import { ProfileTool } from '../src/editor/parts-list/ProfileTool'
import { outlineError, presetPoints, profileTemplates, type Template } from '../src/editor/parts-list/profile-tool'
import { measure, bindDimension } from '../src/editor/parts-list/catalog-dimensions'

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: () => new Promise(() => {}) }))

const def = partDefinition('Pump base', {
  typeName: 'Plate', category: 'generic', geometry: [{ kind: 'box', size: [200, 100, 20], center: [0, 0, 10] }],
  typeParams: [{ name: 'depth', label: 'Depth', kind: 'length', unit: 'mm' }], typeValues: { depth: 105 },
  instanceParams: [], connectors: [], symbol: [], tagFields: ['mark'], source: { kind: 'builtin', libraryVersion: '1' },
})
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const plan = () => screen.getByTestId('profile-plan')
const addPoint = (clientX: number, clientY: number, altKey = false) => fireEvent.click(plan(), { clientX, clientY, altKey })
function open() {
  const add = jest.fn((_solid: PartPrimitive) => {})
  const close = jest.fn()
  render(<ProfileTool def={def} snapMm={10} onAdd={add} onClose={close} />)
  return { add, close }
}

test('click a closed polygon, undo and redo closure, link height and add a single independent, resizable extrusion', () => {
  const { add } = open()
  addPoint(234, 124)
  addPoint(446, 124)
  expect(screen.getByRole('button', { name: 'Add extrusion' })).toBeDisabled()
  addPoint(446, 336)
  addPoint(234, 336)
  addPoint(235, 123)
  expect(screen.queryByText('Close outline')).toBeNull()
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
  expect(screen.getByText('Close outline')).toBeVisible()
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true, shiftKey: true })
  expect(screen.queryByText('Close outline')).toBeNull()
  click('Change outline length')
  expect(screen.getByLabelText('Extrusion length')).toHaveFocus()
  fireEvent.keyDown(screen.getByLabelText('Link height'), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: /Depth/ }), { key: 'Enter' })
  expect(screen.getByLabelText('Extrusion height')).toBeDisabled()
  click('Add extrusion')
  expect(add).toHaveBeenCalledTimes(1)
  const solid = add.mock.calls[0]![0]
  expect(solid).toEqual({ kind: 'extrusion', z: 20, height: { param: 'depth' }, profile: [[-40,40],[40,40],[40,-40],[-40,-40]] })
  const edited = partTypeDefinitionSchema.parse({ ...def, geometry: [...def.geometry, solid] })
  const tied = { ...edited, ...bindDimension(edited, 1, 0, 'depth'), typeValues: { depth: 90 } }
  expect(measure(tied, 1, 0).mm).toBe(90)
  expect(resolveGeometry(tied)[1]).toMatchObject({ kind: 'extrusion', z: 20, height: 90 })
  expect(def.geometry).toHaveLength(1)
})

test('preset, corner drag, free movement, exact depth, and cancellation leave the original intact', () => {
  const { add, close } = open()
  click('L shape')
  const pointer = (target: Element, type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, altKey: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    fireEvent(target, event)
  }
  pointer(screen.getByTestId('profile-corner-0'), 'pointerdown', 186, 307)
  pointer(plan(), 'pointermove', 175, 316)
  pointer(plan(), 'pointerup', 175, 316)
  const height = screen.getByLabelText('Extrusion height')
  fireEvent.change(height, { target: { value: '2"' } })
  fireEvent.blur(height)
  click('At bottom')
  click('Add extrusion')
  const solid = add.mock.calls[0]![0]
  expect(solid).toMatchObject({ kind: 'extrusion', z: 0, height: 50.8 })
  if (solid.kind !== 'extrusion') throw new Error('No profile')
  expect(solid.profile[0]![0]).toBeCloseTo((175 - 340) / (680 * 0.78 / 200))
  expect(solid.profile).toHaveLength(6)
  click('Draw')
  addPoint(12, 24)
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(close).toHaveBeenCalledTimes(1)
  expect(add).toHaveBeenCalledTimes(1)
})

test('invalid outlines cannot create self-crossing or empty solids', () => {
  const { add } = open()
  addPoint(234, 124)
  addPoint(446, 336)
  addPoint(446, 124)
  addPoint(234, 336)
  expect(screen.getByRole('alert')).toHaveTextContent('Edges cross')
  expect(screen.getByRole('button', { name: 'Add extrusion' })).toBeDisabled()
  expect(add).not.toHaveBeenCalled()
  expect(outlineError([{ x: 0, y: 0 },{ x: 1, y: 1 },{ x: 2, y: 2 }])).toBeTruthy()
  expect(outlineError([{ x: 0, y: 0 },{ x: 2, y: 0 },{ x: 2, y: 2 },{ x: 1, y: 0 }])).toBeTruthy()
  expect(outlineError(Array.from({ length: 65 }, (_, i) => ({ x: i, y: i })))).toMatch('64')
})

test.each(Object.keys(profileTemplates) as Template[])('%s makes an editable closed profile', key => {
  expect(outlineError(presetPoints(key, { x: 140, y: 120 }, 200, 100))).toBeNull()
})

test('reopen an extrusion at capacity, reshape and preserve its material and drivers', () => {
  const profile: PartPrimitive = {kind:'extrusion',material:'mechanical.galvanized_duct',
    z:{param:'depth',add:10},height:{param:'depth'},profile:[[0,0],[{param:'depth'},0],[0,120]]}
  const geometry = [...Array<PartPrimitive>(63).fill(def.geometry[0]!),profile]
  const add = jest.fn((_solid: PartPrimitive) => {})
  render(<ProfileTool def={{...def,geometry}} index={63} snapMm={10} onAdd={add} onClose={jest.fn()} />)
  expect(screen.getByLabelText('Link height')).toHaveTextContent(/Depth/)
  const length = screen.getByLabelText('Extrusion length')
  fireEvent.change(length,{target:{value:'125'}})
  fireEvent.blur(length)
  click('Apply outline')
  expect(add.mock.calls[0]?.[0]).toMatchObject({...profile,profile:[[-10,0],[{param:'depth',add:10},0],[-10,120]]})
})

test('Escape in the height picker leaves the unsaved extrusion and its undo history intact', () => {
  const { close, add } = open()
  click('L shape')
  const trigger = screen.getByRole('combobox', { name: 'Link height' })
  fireEvent.keyDown(trigger, { key: 'Enter' })
  const depth = screen.getByRole('option', { name: /Depth/ })
  fireEvent.keyDown(depth, { key: 'z', ctrlKey: true })
  fireEvent.keyDown(depth, { key: 'Escape' })
  expect(close).not.toHaveBeenCalled()
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(trigger).toHaveTextContent('Fixed height')
  click('Add extrusion')
  expect(add).toHaveBeenCalledTimes(1)
})
