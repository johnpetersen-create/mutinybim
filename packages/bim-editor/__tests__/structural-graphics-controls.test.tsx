/** @jest-environment jsdom */
// The editor's graphics controls: choosing or clearing a detail view's profile, and a drawn item's graphic style.
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId, asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, GRAPHIC_STYLE_PRESET_POINT, withUpgradePolicy, type DrawingItem, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, setModelStateBinder, withPackSet } from '@permitzip/bim-kernel/packs'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { GraphicsProfileField } from '../src/editor/views-sheets/ViewPropertyFields'
import { DetailSelectionProperties } from '../src/editor/views-sheets/draft/DetailSelectionProperties'

beforeAll(() => {
  installFirstPartyAddOns()
  Element.prototype.scrollIntoView = jest.fn()
  Element.prototype.hasPointerCapture = jest.fn(() => false)
})

function run(model: ModelState, command: unknown): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)))
  if (!r.ok) throw new Error(r.error.message)
  return r.model
}
const EMPTY: ModelState = { modelId: 'ui', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
const withView = (discipline: string) => run(EMPTY, { type: 'create_view', viewId: 'v', name: 'DETAIL', viewType: 'detail', props: { scale: 16, discipline } })
const viewOf = (m: ModelState) => m.elements[asElementId('v')] as ViewElement
const open = (testId: string) => fireEvent.keyDown(screen.getByTestId(testId), { key: 'ArrowDown' })

it('shows a new structural detail on the profile, and turns it off', () => {
  const model = withView('structure')
  const onChange = jest.fn<void, [string | null]>()
  render(<GraphicsProfileField id="vp-graphics-profile" model={model} value={viewOf(model).props?.graphicsProfile} disabled={false} onChange={onChange} />)
  const trigger = screen.getByLabelText('Graphics profile')
  expect(trigger).toHaveTextContent('Structural graphics')
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.click(screen.getByRole('option', { name: 'No profile' }))
  expect(onChange).toHaveBeenCalledWith(null)
  const changed = run(model, { type: 'set_view_properties', viewId: 'v', props: { graphicsProfile: onChange.mock.calls[0]?.[0] } })
  expect(viewOf(changed).props?.graphicsProfile).toBeUndefined()
})

it('offers built-in styles on a detail item, and keeps an outline-only region from turning grey when one is removed', () => {
  const m = run(withView('structure'), { type: 'add_drawing_item', itemId: 'r', ownerId: 'v', shape: 'region', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], styleRef: 'struct.cut-outline' })
  const send = jest.fn(() => true)
  render(<DetailSelectionProperties items={[m.elements[asElementId('r')] as DrawingItem]} model={m} ownerId="v" canEdit blockedReason="" send={send} onCleared={jest.fn()} />)
  expect(screen.getByTestId('detail-graphic-style')).toHaveTextContent('Structural: cut outline')
  expect(screen.getByTestId('detail-region-hatch')).toHaveTextContent('From the graphic style')
  open('detail-graphic-style')
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toContain('Structural: reinforcement')
  fireEvent.click(screen.getByRole('option', { name: 'None' }))
  const [command] = send.mock.calls[0] as unknown as [unknown]
  expect(command).toMatchObject({ type: 'update_drawing_item', itemId: 'r', styleRef: null, fill: { pattern: 'solid', grey: 1 } })
  expect(() => run(m, command)).not.toThrow()
})

it('does not offer structural styles on a detail of another discipline', () => {
  const m = run(withView('mechanical'), { type: 'add_drawing_item', itemId: 'l', ownerId: 'v', shape: 'line', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }] })
  render(<DetailSelectionProperties items={[m.elements[asElementId('l')] as DrawingItem]} model={m} ownerId="v" canEdit blockedReason="" send={jest.fn(() => true)} onCleared={jest.fn()} />)
  expect(screen.queryByTestId('detail-graphic-style')).toBeNull()
})

it('can clear an unavailable style without offering styles from a different open model', () => {
  const other = PackSet.create([definePack(
    { id: 'proof', name: 'Ink', version: '1.0.0', kernel: `^${PACK_CONTRACT_VERSION}` },
    [contribute(GRAPHIC_STYLE_PRESET_POINT, [{ id: 'proof.ink', name: 'Proof ink', lineRole: 'cut_outline' }])],
  )])
  const send = jest.fn(() => true)
  let selected = other
  const restore = setModelStateBinder(() => selected)
  try {
    const m = withPackSet(other, () => run(withView('structure'), { type: 'add_drawing_item', itemId: 'l', ownerId: 'v', shape: 'line', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }], styleRef: 'proof.ink' }))
    selected = PackSet.create([])
    withPackSet(other, () => render(<DetailSelectionProperties items={[m.elements[asElementId('l')] as DrawingItem]} model={m} ownerId="v" canEdit blockedReason="" send={send} onCleared={jest.fn()} />))
    expect(screen.getByTestId('detail-graphic-style')).toHaveTextContent('Unavailable (proof.ink)')
    open('detail-graphic-style')
    expect(screen.queryByRole('option', { name: 'Proof ink' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'None' }))
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'l', styleRef: null }), expect.any(String))
  } finally {
    restore()
  }
})

it('distinguishes a project style whose id is none from clearing the style', () => {
  const base = run(withView('structure'), { type: 'create_graphic_style', styleId: 'none', name: 'Project outline', projectionPen: 'thin' })
  const m = run(base, { type: 'add_drawing_item', itemId: 'l', ownerId: 'v', shape: 'line', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }] })
  const send = jest.fn(() => true)
  render(<DetailSelectionProperties items={[m.elements[asElementId('l')] as DrawingItem]} model={m} ownerId="v" canEdit blockedReason="" send={send} onCleared={jest.fn()} />)
  open('detail-graphic-style')
  fireEvent.click(screen.getByRole('option', { name: 'Project outline' }))
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'l', styleRef: 'none' }), expect.any(String))
})
