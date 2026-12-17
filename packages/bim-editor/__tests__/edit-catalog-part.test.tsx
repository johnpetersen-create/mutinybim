import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { builtinPartTypes, resolveConnectors, resolveGeometry } from '@permitzip/bim-kernel'
import type { CatalogEntry } from '../src/editor/model-session'
import { EditCatalogPart } from '../src/editor/parts-list/EditCatalogPart'

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: () => new Promise(() => {}) }))

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const change = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
function open(reference: string, inModel = false, failure: string | null = null) {
  const entry = builtinPartTypes().find(t => inModel ? t.id === reference : t.definition.typeValues.reference_type === reference)!
  const source = { typeId: entry.id, definition: entry.definition, categoryLabel: 'Mechanical', inModel }
  const before = JSON.stringify(source)
  const save = jest.fn((_copy: CatalogEntry) => failure)
  const close = jest.fn()
  render(<EditCatalogPart entry={source} onSave={save} onClose={close} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  return { source, before, save, close }
}

test('a manufacturer copy keeps its cut sheet and links edited geometry, nominal size and ports without changing the starter', () => {
  const { source, before, save } = open('builtin:supply-diffuser-24@1')
  change('Type name', 'North lobby')
  change(/Neck diameter/, '152.4')
  change('New length parameter', 'Rim thickness')
  click('Add')
  change('Rim thickness (mm)', '9')
  click('Shapes')
  change('Solid material', 'mechanical.galvanized_duct')
  change('Size X', 'rim_thickness * 2')
  click('Connections')
  change('Port label', 'Lobby supply')
  click('Clearance')
  click('Add clearance')
  change('Depth (mm)', '475')
  fireEvent.blur(screen.getByLabelText('Depth (mm)'))
  click('Save copy')
  expect(save).toHaveBeenCalledTimes(1)
  const copy = save.mock.calls[0]![0]
  expect(copy.typeId).not.toBe(source.typeId)
  expect(copy.definition.typeName).toBe('North lobby')
  expect(copy.definition.typeValues.cut_sheet).toEqual(source.definition.typeValues.cut_sheet)
  expect(resolveGeometry(copy.definition)[0]).toMatchObject({ material: 'mechanical.galvanized_duct', size: [18,expect.any(Number),8] })
  expect(resolveConnectors(copy.definition)[0]).toMatchObject({ label: 'Lobby supply', diameter: 152.4 })
  expect(copy.definition.clearances?.[0]?.depth).toBe(475)
  expect(JSON.stringify(source)).toBe(before)
})

test('a pinned primitive type stays untouched after failed validation, undo, a rejected save and discard', () => {
  const { source, before, save, close } = open('builtin:supply-diffuser-24@1', true, 'The model changed')
  click('Shapes')
  change('Size X','-10')
  expect(screen.getByRole('alert')).toHaveTextContent(/positive/)
  expect(screen.getByRole('button',{ name:'Save copy' })).toBeDisabled()
  click('Undo edit')
  click('Connections')
  change('Diameter', '0')
  expect(screen.getByRole('alert')).toHaveTextContent(/diameter/i)
  click('Undo edit')
  change('Service','return_air')
  click('Save copy')
  expect(save.mock.calls[0]![0].definition.connectors[0]?.systemKind).toBe('return_air')
  expect(screen.getByRole('alert')).toHaveTextContent('The model changed')
  click('Back to library')
  click('Keep editing')
  expect(close).not.toHaveBeenCalled()
  click('Back to library')
  click('Discard copy')
  expect(close).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(source)).toBe(before)
})

test('a new connection lands on the outside of the body and can be centred on another face', () => {
  const { save } = open('builtin:supply-diffuser-24@1', true)
  click('Connections')
  click('pipe')
  change('Facing', '−X')
  click('Center on back face')
  click('Save copy')
  expect(save).toHaveBeenCalledTimes(1)
  const port = resolveConnectors(save.mock.calls[0]![0].definition).at(-1)
  expect(port).toMatchObject({ domain: 'pipe', direction: [-1,0,0], position: [expect.any(Number),0,25] })
  expect(port?.position[0]).toBeCloseTo(-304.8)
})

test('dragging a shape onto a plan adds it on the surface and saves the exact copy before placement', () => {
  const entry = builtinPartTypes().find(t => t.id === 'builtin:supply-diffuser-24@1')!
  const source: CatalogEntry = { typeId: entry.id, definition: entry.definition, categoryLabel: 'Air terminals', inModel: false }
  const save = jest.fn((_copy: CatalogEntry): string | null => null).mockReturnValueOnce('Project is offline')
  const place = jest.fn()
  render(<EditCatalogPart entry={source} onSave={save} onClose={jest.fn()} onPlace={place} placementLabel="Level 1" />)
  click('Plan')
  const first = screen.getByTestId('solid-0')
  const dataTransfer = { getData: () => 'part:cylinder' }
  // jsdom has no DragEvent constructor, so give the drop real mouse coordinates.
  const drop = new MouseEvent('drop', { clientX: 221, clientY: 160, bubbles: true, cancelable: true })
  fireEvent(first, Object.assign(drop, { dataTransfer }))
  const count = source.definition.geometry.length
  expect(screen.getByTestId('solid-' + count)).toBeInTheDocument()
  click('Undo edit')
  expect(screen.queryByTestId('solid-' + count)).toBeNull()
  click('Redo edit')
  click('Save & place')
  expect(place).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('Project is offline')
  click('Save & place')
  const saved = save.mock.calls[1]![0]
  expect(place).toHaveBeenCalledWith({ ...saved, inModel: true })
  const shapes = resolveGeometry(saved.definition)
  const face = shapes[0]!
  const dropped = shapes[count]!
  if (face.kind !== 'box' || dropped.kind !== 'cylinder') throw new Error('Expected a round collar on a box')
  expect(dropped.center[2] - dropped.height / 2).toBeCloseTo(face.center[2] + face.size[2] / 2)
})

test('applying a placed part produces a distinct project type and explains the scope', () => {
  const entry = builtinPartTypes().find(t => t.id === 'builtin:supply-diffuser-24@1')!
  const source: CatalogEntry = { typeId: entry.id, definition: entry.definition, categoryLabel: 'Air terminals', inModel: true }
  const save = jest.fn((_copy: CatalogEntry) => null)
  render(<EditCatalogPart entry={source} placed onSave={save} onClose={jest.fn()} />)
  expect(screen.getByText(/this placement only/)).toBeVisible()
  change('Type name', 'Lobby air outlet')
  click('Apply to this part')
  expect(save.mock.calls[0]![0].typeId).not.toBe(entry.id)
  expect(save.mock.calls[0]![0].definition.typeName).toBe('Lobby air outlet')
})

test('a canvas dimension creates a driver, responds to Command Z after focus is lost, and saves diameter as a linked radius', () => {
  const { save } = open('builtin:supply-diffuser-24@1', true)
  fireEvent.click(screen.getByTestId('add-cylinder'))
  click('Plan')
  fireEvent.click(screen.getByTestId('dimension-x'))
  change('Diameter value', '160')
  change('Link to parameter', '+')
  change('Parameter name', 'Duct opening')
  click('Create and link')
  expect(screen.getByRole('button', {name:'Edit Diameter'})).toHaveTextContent('160 mm')
  const drawing = jest.fn()
  window.addEventListener('keydown', drawing)
  try {
    fireEvent.keyDown(document.body, { key:'z', metaKey:true })
    expect(screen.getByRole('button', {name:'Edit Diameter'})).toHaveTextContent('100 mm')
    fireEvent.keyDown(document.body, { key:'Z', metaKey:true, shiftKey:true })
    expect(screen.getByRole('button', {name:'Edit Diameter'})).toHaveTextContent('160 mm')
    expect(drawing).not.toHaveBeenCalled()
    click('Edit Diameter')
    const input = screen.getByLabelText('Diameter value')
    expect(fireEvent.keyDown(input, { key:'z', metaKey:true })).toBe(true)
    fireEvent.change(input,{ target:{ value:'180' } })
    click('Apply')
    click('Save copy')
    const saved = save.mock.calls[0]![0].definition
    expect(saved.typeValues.duct_opening).toBe(180)
    expect(saved.geometry.at(-1)).toMatchObject({ radius:{ param:'duct_opening', scale:0.5 } })
    expect(resolveGeometry(saved).at(-1)).toMatchObject({ radius:90 })
  } finally {
    window.removeEventListener('keydown',drawing)
  }
})

test('typing a part name takes one history step and Ctrl Y restores the whole name', () => {
  open('builtin:supply-diffuser-24@1', true)
  const input = screen.getByLabelText('Type name') as HTMLInputElement
  const original = input.value
  input.focus()
  for (const name of ['A','AB','ABC']) change('Type name',name)
  input.blur()
  fireEvent.keyDown(document.body, { key:'z', ctrlKey:true })
  expect(input.value).toBe(original)
  fireEvent.keyDown(document.body, { key:'y', ctrlKey:true })
  expect(input.value).toBe('ABC')
})
