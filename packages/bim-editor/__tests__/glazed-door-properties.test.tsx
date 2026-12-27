import { fireEvent, render, screen, within } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { EditTypeDialog } from '../src/editor/architecture/EditTypeDialog'
import { ArchitectureProperties } from '../src/editor/architecture/ArchitectureProperties'
import { fieldsForClasses } from '../src/editor/architecture/type-fields'

const key = 'architecture.glazing_dividers'

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
})

function glazedDoor(dividers?: string) {
  installFirstPartyAddOns()
  const m = twoLevels('glazed-leaf')
  m.ok({ type: 'create_element', kind: 'wall', elementId: 'w', levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } })
  m.ok({ type: 'create_element_type', typeId: 'type', name: 'Balcony', forKinds: ['opening'],
    values: { 'architecture.glazed_leaf': true, 'architecture.door_operation': 'SINGLE_SWING_RIGHT', ...(dividers ? { [key]: dividers } : {}) } })
  m.ok({ type: 'create_hosted', elementId: 'd', kind: 'opening', openingType: 'door', hostId: 'w', typeId: 'type',
    s: 2500, side: 1, size: { widthMm: 1000, heightMm: 2100 } })
  const panel = (blocked: string | null = null) => (
    <ArchitectureProperties model={m.head} selectedIds={['d']} editBlocked={blocked}
      submit={command => { m.ok({ ...command }); return null }} notify={jest.fn()} />
  )
  const ui = render(panel())
  return { m, ui, panel }
}

it('overrides a glazed door type, restores it and hides the switch for other operations', () => {
  const { m, ui, panel } = glazedDoor()
  const toggle = () => screen.getByRole('switch', { name: 'Glazed leaf' })
  expect(toggle()).toBeChecked()
  expect(screen.getByLabelText('Horizontal dividers')).toHaveValue('')
  fireEvent.click(toggle())
  ui.rerender(panel())
  expect(toggle()).not.toBeChecked()
  expect(screen.queryByLabelText('Horizontal dividers')).toBeNull()
  fireEvent.click(within(screen.getByTestId('architecture-door-flips')).getByRole('button', { name: 'Reset' }))
  ui.rerender(panel('Read only'))
  expect(toggle()).toBeChecked()
  expect(toggle()).toBeDisabled()
  expect(screen.getByLabelText('Vertical dividers')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Apply dividers' })).toBeDisabled()
  m.ok({ type: 'set_element_values', elementIds: ['d'], values: { 'architecture.door_operation': 'SLIDING_TO_LEFT' } })
  ui.rerender(panel())
  expect(screen.queryByRole('switch', { name: 'Glazed leaf' })).toBeNull()
  expect(screen.queryByLabelText('Vertical dividers')).toBeNull()
})

it('shows a storefront door as glazed until it is switched off, single or double', () => {
  const { m, ui, panel } = glazedDoor()
  m.ok({ type: 'set_element_values', elementIds: ['w'], values: { 'architecture.wall_function': 'CURTAIN' } })
  m.ok({ type: 'set_element_values', elementIds: ['type'], values: { 'architecture.glazed_leaf': null, 'architecture.door_operation': 'DOUBLE_DOOR_SINGLE_SWING' } })
  ui.rerender(panel())
  const toggle = () => screen.getByRole('switch', { name: 'Glazed leaf' })
  expect(toggle()).toBeChecked()
  fireEvent.click(toggle())
  ui.rerender(panel())
  expect(toggle()).not.toBeChecked()
  expect(m.head.elements.d).toMatchObject({ values: { 'architecture.glazed_leaf': false } })
})

it('sets, refuses and resets a bottom rail height, and hides it on a solid leaf', () => {
  const rail = 'architecture.door_bottom_rail_mm'
  const { m, ui, panel } = glazedDoor()
  m.ok({ type: 'set_model_unit_system', unitSystem: 'metric', expected: 'imperial' })
  m.ok({ type: 'set_element_values', elementIds: ['type'], values: { [rail]: 200 } })
  ui.rerender(panel())
  const box = () => screen.getByLabelText('Bottom rail')
  const type = (text: string) => {
    fireEvent.change(box(), { target: { value: text } })
    fireEvent.keyDown(box(), { key: 'Enter' })
    ui.rerender(panel())
  }
  const own = () => (m.head.elements.d as { values?: Record<string, unknown> }).values?.[rail]
  expect(box()).toHaveValue('200 mm')
  expect(box()).toHaveAccessibleDescription(/From the door type/)
  type('255')
  expect(own()).toBe(255)
  expect(box()).toHaveValue('255 mm')
  type('2050')
  expect(screen.getByRole('alert')).toHaveTextContent(/leaves no room for glass/)
  expect(own()).toBe(255)
  type('')
  expect(own()).toBeUndefined()
  expect(box()).toHaveValue('200 mm')
  m.ok({ type: 'set_element_values', elementIds: ['type'], values: { [rail]: 2050 } })
  ui.rerender(panel('Read only'))
  expect(box()).toHaveValue('120 mm')
  expect(box()).toBeDisabled()
  expect(box()).toHaveAccessibleDescription(/doesn't fit this door/)
  m.ok({ type: 'set_element_values', elementIds: ['d'], values: { 'architecture.glazed_leaf': false } })
  ui.rerender(panel())
  expect(screen.queryByLabelText('Bottom rail')).toBeNull()
})

it('shows a stile typed in eighths of an inch as it was typed', () => {
  const { m, ui, panel } = glazedDoor()
  const box = () => screen.getByLabelText('Stile width')
  fireEvent.change(box(), { target: { value: '2.125"' } })
  fireEvent.keyDown(box(), { key: 'Enter' })
  ui.rerender(panel())
  expect((m.head.elements.d as { values?: Record<string, unknown> }).values?.['architecture.door_stile_mm']).toBe(54)
  expect(box()).toHaveValue(`0'-2.125"`)
})

it('sets, refuses and resets a stile width beside its bottom rail', () => {
  const stile = 'architecture.door_stile_mm'
  const { m, ui, panel } = glazedDoor()
  m.ok({ type: 'set_model_unit_system', unitSystem: 'metric', expected: 'imperial' })
  m.ok({ type: 'set_element_values', elementIds: ['type'], values: { [stile]: 90 } })
  ui.rerender(panel())
  const box = () => screen.getByLabelText('Stile width')
  const type = (text: string) => {
    fireEvent.change(box(), { target: { value: text } })
    fireEvent.keyDown(box(), { key: 'Enter' })
    ui.rerender(panel())
  }
  const own = () => (m.head.elements.d as { values?: Record<string, unknown> }).values?.[stile]
  expect(box()).toHaveValue('90 mm')
  expect(box()).toHaveAccessibleDescription(/From the door type.*rail over it matches/)
  type('125')
  expect(own()).toBe(125)
  expect(screen.getByLabelText('Bottom rail')).toHaveValue('120 mm')
  type('450')
  expect(screen.getByRole('alert')).toHaveTextContent(/leave no room for glass/)
  expect(own()).toBe(125)
  fireEvent.click(screen.getByRole('button', { name: 'Reset stile width' }))
  ui.rerender(panel())
  expect(own()).toBeUndefined()
  expect(box()).toHaveValue('90 mm')
})

it.each(['door', 'window'] as const)('names the finish a storefront %s is drawn in, until it has its own', (openingType) => {
  installFirstPartyAddOns()
  const m = twoLevels('storefront-finish')
  m.ok({ type: 'create_element', kind: 'wall', elementId: 'w', levelId: 'L1', size: { thicknessMm: 127, heightMm: 3000 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } })
  m.ok({ type: 'create_hosted', elementId: 'd', kind: 'opening', openingType, hostId: 'w', s: 2500, side: 1, size: { widthMm: 1000, heightMm: 2100 } })
  const panel = () => <ArchitectureProperties model={m.head} selectedIds={['d']} editBlocked={null} submit={command => { m.ok({ ...command }); return null }} notify={jest.fn()} />
  const ui = render(panel())
  const box = () => screen.getByTestId('material-swatch-trigger')
  const set = (id: string, values: Record<string, string | null>) => {
    m.ok({ type: 'set_element_values', elementIds: [id], values })
    ui.rerender(panel())
  }
  expect(box()).toHaveTextContent('Default material')
  set('w', { 'architecture.wall_function': 'CURTAIN' })
  expect(box()).toHaveTextContent('Dark Bronze Anodized Aluminum')
  expect(box()).toHaveTextContent('From its wall')
  set('w', { 'architecture.mullion_material': 'architecture.wood_oak' })
  expect(box()).toHaveTextContent('Oak')
  set('d', { 'material.id': 'architecture.brick_red' })
  expect(box()).toHaveTextContent('Brick')
  expect(box()).toHaveTextContent('Instance override')
  set('d', { 'material.id': null })
  expect(box()).toHaveTextContent('Oak')
})

it.each(['door', 'window'] as const)('gives the glass in a %s a glass material, and shows where it comes from', (openingType) => {
  installFirstPartyAddOns()
  const GLASS = 'material.glazing_id'
  const m = twoLevels('glass-finish')
  m.ok({ type: 'create_element', kind: 'wall', elementId: 'w', levelId: 'L1', size: { thicknessMm: 127, heightMm: 3000 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, values: { 'architecture.wall_function': 'CURTAIN' } })
  m.ok({ type: 'create_hosted', elementId: 'd', kind: 'opening', openingType, hostId: 'w', s: 2500, side: 1, size: { widthMm: 1000, heightMm: 2100 } })
  const panel = () => <ArchitectureProperties model={m.head} selectedIds={['d']} editBlocked={null} submit={command => { m.ok({ ...command }); return null }} notify={jest.fn()} />
  const ui = render(panel())
  fireEvent.click(screen.getByTestId('material-face-overrides-trigger'))
  const field = () => screen.getByTestId('material-face-overrides')
  const own = () => (m.head.elements.d as { values?: Record<string, unknown> }).values?.[GLASS]
  expect(field()).toHaveTextContent('Usual glass')
  m.ok({ type: 'set_element_values', elementIds: ['w'], values: { [GLASS]: 'architecture.curtain_wall_glass' } })
  ui.rerender(panel())
  expect(field()).toHaveTextContent('Inherited')
  expect(own()).toBeUndefined()
  fireEvent.keyDown(screen.getByTestId('material-face-select-glazing'), { key: 'Enter' })
  // Only glass is offered.
  expect(screen.queryByRole('option', { name: /oak/i })).toBeNull()
  fireEvent.keyDown(screen.getByRole('option', { name: /^Clear/ }), { key: 'Enter' })
  expect(own()).toBe('architecture.clear_glazing')
  ui.rerender(panel())
  expect(field()).toHaveTextContent('Override')
  fireEvent.click(screen.getByTestId('material-face-reset-glazing'))
  expect(own()).toBeUndefined()
})

it('offers no glass where nothing is drawn as glass', () => {
  const { m, ui, panel } = glazedDoor()
  expect(screen.getByTestId('material-face-overrides')).toBeInTheDocument()
  m.ok({ type: 'set_element_values', elementIds: ['d'], values: { 'architecture.glazed_leaf': false } })
  ui.rerender(panel())
  expect(screen.queryByTestId('material-face-overrides')).toBeNull()
})

it.each([
  ['imperial', `0'-0 13/16"`, `0'-1 3/16"`],
  ['metric', '20 mm', '30 mm'],
] as const)('shows pane clearance and divider width in %s units', (unitSystem, clearance, width) => {
  const { m, ui, panel } = glazedDoor()
  if (unitSystem === 'metric') m.ok({ type: 'set_model_unit_system', unitSystem, expected: 'imperial' })
  ui.rerender(panel())
  const before = m.head
  fireEvent.change(screen.getByLabelText('Vertical dividers'), { target: { value: '0.42, 0.43' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply dividers' }))
  expect(screen.getByRole('alert')).toHaveTextContent(`at least ${clearance} of glass beside each ${width} divider`)
  expect(m.head).toBe(before)
})

it('checks both axes together and can override, clear and restore inherited dividers', () => {
  const { m, ui, panel } = glazedDoor('{"horizontal":[0.5]}')
  const horizontal = () => screen.getByLabelText('Horizontal dividers')
  const vertical = () => screen.getByLabelText('Vertical dividers')
  const apply = () => fireEvent.click(screen.getByRole('button', { name: 'Apply dividers' }))
  const own = () => {
    const door = m.head.elements.d
    return door?.kind === 'opening' ? door.values?.[key] : undefined
  }
  expect(fieldsForClasses(['arch.door'], {}).map((f) => f.key)).not.toContain(key)
  expect(horizontal()).toHaveValue('0.5')
  fireEvent.change(horizontal(), { target: { value: '0.25, 0.75' } })
  fireEvent.change(vertical(), { target: { value: '0.42, 0.43' } })
  const before = m.head
  apply()
  expect(screen.getByRole('alert')).toHaveTextContent(/vertical/i)
  expect(m.head).toBe(before)
  fireEvent.keyDown(vertical(), { key: 'Escape' })
  expect(horizontal()).toHaveValue('0.5')
  expect(vertical()).toHaveValue('')
  fireEvent.change(horizontal(), { target: { value: '0.25, 0.75' } })
  fireEvent.change(vertical(), { target: { value: '0.42' } })
  fireEvent.keyDown(vertical(), { key: 'Enter' })
  ui.rerender(panel())
  expect(own()).toBe('{"horizontal":[0.25,0.75],"vertical":[0.42]}')
  expect(vertical()).toHaveValue('0.42')
  fireEvent.change(horizontal(), { target: { value: '' } })
  fireEvent.change(vertical(), { target: { value: '' } })
  apply()
  ui.rerender(panel())
  expect(own()).toBe('{}')
  expect(horizontal()).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: 'Reset dividers' }))
  ui.rerender(panel())
  expect(own()).toBeUndefined()
  expect(horizontal()).toHaveValue('0.5')
})

it('flags a layout that no longer fits after a type change and lets the user clear it', () => {
  const { m, ui, panel } = glazedDoor()
  fireEvent.change(screen.getByLabelText('Vertical dividers'), { target: { value: '0.06' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply dividers' }))
  m.ok({ type: 'create_element_type', typeId: 'narrow', name: 'Narrow', forKinds: ['opening'],
    size: { widthMm: 700 }, values: { 'architecture.glazed_leaf': true, [key]: '{"vertical":[0.06]}' } })
  m.ok({ type: 'set_element_type', elementIds: ['d'], typeId: 'narrow' })
  ui.rerender(panel())
  expect(screen.getByRole('alert')).toHaveTextContent(/do not fit/i)
  fireEvent.click(screen.getByRole('button', { name: 'Apply dividers' }))
  ui.rerender(panel())
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByLabelText('Vertical dividers')).toHaveValue('')
  const cleared = m.head
  fireEvent.click(screen.getByRole('button', { name: 'Reset dividers' }))
  expect(screen.getByRole('alert')).toHaveTextContent(/type.*do not fit/i)
  expect(m.head).toBe(cleared)
})

it.each(['edit', 'duplicate'])('says why a mullion spacing beside exact positions has no effect when you %s a storefront type', how => {
  installFirstPartyAddOns()
  const m = twoLevels('mullion-type')
  m.ok({ type: 'create_element_type', typeId: 't', name: 'Lobby front', forKinds: ['wall'],
    values: { 'architecture.wall_function': 'CURTAIN', 'architecture.mullion_positions': '900, 2100' } })
  m.ok({ type: 'create_element', kind: 'wall', elementId: 'w', levelId: 'L1', typeId: 't', size: { thicknessMm: 127, heightMm: 3000 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } })
  const type = m.head.elements.t
  if (type?.kind !== 'element_type') throw new Error('no type')
  render(<EditTypeDialog model={m.head} {...(how === 'edit' ? { type } : { create: { kind: 'wall', noun: 'wall', from: type, assignTo: 'w' } })}
    submit={command => { m.ok({ ...command }); return null }} editBlocked={null} onClose={jest.fn()} />)
  fireEvent.change(screen.getByLabelText(/Mullion spacing/), { target: { value: '1500' } })
  expect(screen.getByTestId('edit-type-why')).toHaveTextContent('Lobby front has "Mullion positions", which is used in place of "Mullion spacing". Clear "Mullion positions" in the same edit')
  expect(screen.getByTestId('edit-type-save')).toBeDisabled()
  fireEvent.change(screen.getByLabelText(/Mullion positions/), { target: { value: '' } })
  expect(screen.queryByTestId('edit-type-why')).toBeNull()
  fireEvent.click(screen.getByTestId('edit-type-save'))
  const saved = Object.values(m.head.elements).find(el => el.kind === 'element_type' && el.name === (how === 'edit' ? 'Lobby front' : 'Lobby front copy'))
  expect(saved).toMatchObject({ values: { 'architecture.mullion_spacing': 1500 } })
  expect(saved).not.toHaveProperty(['values', 'architecture.mullion_positions'])
})
