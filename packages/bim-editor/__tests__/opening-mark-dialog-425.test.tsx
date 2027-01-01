/** @jest-environment jsdom */
// Moving or hiding one door's mark from a right-click on a printed plan (#425).
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type ViewElement } from '@permitzip/bim-kernel'
import { drawingMenuItems } from '../src/editor/views-sheets/context-menu/drawing-menu-items'
import { OpeningMarkDialog } from '../src/editor/views-sheets/OpeningMarkDialog'

const observer = globalThis.ResizeObserver
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})
afterAll(() => { globalThis.ResizeObserver = observer })

const go = (m: ModelState, ...commands: unknown[]): ModelState =>
  withUpgradePolicy(() => true, () => (commands as Command[]).reduce((at, c) => {
    const r = executeCommand(at, c)
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`)
    return r.model
  }, m))
const base = go(
  { modelId: 'm', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
  { type: 'create_element', elementId: 'w', kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 150 } },
  { type: 'create_hosted', elementId: 'd1', kind: 'opening', openingType: 'door', hostId: 'w', s: 1500, side: 1, mark: 'D-1', size: { widthMm: 900, heightMm: 2100 } },
  { type: 'create_view', viewId: 'v', name: 'Level 1 plan', viewType: 'floor_plan', crop: { min: { x: -1000, y: -1000 }, max: { x: 6000, y: 1000 } }, props: { level: 'L1', scale: 48 } },
)
const viewOf = (m: ModelState) => m.elements.v as ViewElement
const item = (m: ModelState, elementId = 'd1', canEdit = true) =>
  drawingMenuItems({ kind: 'element', elementId }, { model: m, view: viewOf(m), onSheet: false, canEdit, blockedReason: 'Read only', canSelect: true, canCreateSimilar: true, canAddView: false }).items.find((i) => i.id === 'opening_mark')

it('is offered on a door, not a wall, and says why when the mark is not printing', () => {
  expect(item(base)?.disabledReason).toBeUndefined()
  expect(item(base, 'w')).toBeUndefined()
  expect(item(base, 'd1', false)?.disabledReason).toBe('Read only')
  const off = go(base, { type: 'set_view_properties', viewId: 'v', props: { categoryOverrides: { opening_tags: { visible: false } } } })
  expect(item(off)?.disabledReason).toMatch(/hides every door and window mark/)
  const tagged = go(base, { type: 'add_drawing_item', itemId: 't', ownerId: 'v', shape: 'tag', points: [{ x: 1500, y: 800 }], tag: { elementId: 'd1', template: 'mark', leader: false } })
  expect(item(tagged)?.disabledReason).toMatch(/placed tag/)
})

function open(m: ModelState) {
  const saved: ModelState[] = []
  const onSave = jest.fn((c: Command) => { saved.push(go(m, c)); return null })
  const onClose = jest.fn()
  const shown = render(<OpeningMarkDialog model={m} view={viewOf(m)} openingId="d1" title="D-1" onSave={onSave} onClose={onClose} />)
  return { saved, onSave, onClose, marks: () => (saved[0] ? viewOf(saved[0]).props?.openingMarks : null), unmount: shown.unmount }
}

it('moves, hides and puts back one mark', () => {
  const move = open(base)
  fireEvent.change(screen.getByLabelText('Right, mm on paper'), { target: { value: '4' } })
  fireEvent.change(screen.getByLabelText('Up, mm on paper'), { target: { value: '-2.5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(move.marks()).toEqual({ d1: { move: { x: 4, y: -2.5 } } })
  expect(move.onClose).toHaveBeenCalled()
  move.unmount()

  const hide = open(move.saved[0] as ModelState)
  fireEvent.click(screen.getByLabelText('Show the mark'))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(hide.marks()).toEqual({ d1: { hidden: true, move: { x: 4, y: -2.5 } } })
  hide.unmount()

  const back = open(hide.saved[0] as ModelState)
  fireEvent.click(screen.getByRole('button', { name: 'Put back' }))
  expect(back.marks()).toBeUndefined()
})

it('says what to type, and why the model refused, without closing', () => {
  const { onSave, onClose } = open(base)
  fireEvent.change(screen.getByLabelText('Up, mm on paper'), { target: { value: 'a bit' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByRole('alert')).toHaveTextContent('millimeters on paper')
  expect(onSave).not.toHaveBeenCalled()
  onSave.mockImplementation(() => 'The server is older.' as never)
  fireEvent.change(screen.getByLabelText('Up, mm on paper'), { target: { value: '3' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByRole('alert')).toHaveTextContent('The server is older.')
  expect(onClose).not.toHaveBeenCalled()
})

it('can hide a moved mark after clearing a field without losing the saved move', () => {
  const move = { x: 5, y: -2 }
  const { marks } = open(go(base, { type: 'set_view_properties', viewId: 'v', props: { openingMarks: { d1: { move } } } }))
  fireEvent.change(screen.getByLabelText('Right, mm on paper'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByRole('alert')).toBeInTheDocument()
  fireEvent.click(screen.getByLabelText('Show the mark'))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(marks()).toEqual({ d1: { hidden: true, move } })
})
