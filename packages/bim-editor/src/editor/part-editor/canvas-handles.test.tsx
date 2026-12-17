import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { CanvasHandles } from './CanvasHandles'
import { nearest, snapPoint } from './canvas-snaps'
import { addExtrude, addRectangle, addSketch, addStarterBox, blankDraft, sizedDefinition, type Draft, type PlaneLine } from './draft'
import { starterCylinder } from './quick-model'
import { resizeHandles } from './resize-handles'

const targets: PlaneLine[] = [
  { id: 'line', coordinate: 'u', name: 'Curb', value: 72 },
  { id: 'other', coordinate: 'v', name: 'Base', value: 0 },
]

test('drawing snaps first to a nearby plane and then to the grid, and zero bypasses both', () => {
  expect(snapPoint({ u: 73, v: 122 }, targets, 10, 5)).toEqual({ point: { u: 72, v: 120 }, guides: [targets[0]] })
  expect(snapPoint({ u: 73, v: 122 }, targets, 0, 5)).toEqual({ point: { u: 73, v: 122 }, guides: [] })
  expect(nearest(targets, 'u', 73, 5, 72)).toBeNull()
})

const show = (d: Draft, view: 'plan' | 'front' | 'side', edit: (draft: Draft) => void) =>
  render(<CanvasHandles draft={d} handles={resizeHandles(d)} view={view} targets={targets} center={{ u: 0, v: 0 }}
    scale={1} edit={edit} snapMm={10} unit="mm" />)

// The test DOM has no PointerEvent constructor. MouseEvent supplies all coordinates the grips use.
function point(target: Element, event: string, x: number, y = 0, altKey = false) {
  fireEvent(target, new MouseEvent(event, { clientX: x, clientY: y, altKey, bubbles: true }))
}

test('a centered size previews while dragging and changes its linked parameter once on release', () => {
  const d = addStarterBox(blankDraft()).draft
  const edit = jest.fn()
  show(d, 'plan', edit)
  const grip = screen.getByTestId('pe-grip-u-max')
  point(grip, 'pointerdown', 0)
  point(grip, 'pointermove', 18)
  expect(edit).not.toHaveBeenCalled()
  expect(screen.getByTestId('pe-measure-length')).toHaveTextContent('950 mm')
  point(grip, 'pointerup', 18)
  expect(edit).toHaveBeenCalledTimes(1)
  expect(sizedDefinition(edit.mock.calls[0]![0]).typeValues.length).toBe(950)
  expect(sizedDefinition(d).typeValues.length).toBeCloseTo(914.4)
  point(grip, 'pointerdown', 0)
  point(grip, 'pointermove', 14)
  point(grip, 'pointercancel', 14)
  point(grip, 'pointerup', 14)
  expect(edit).toHaveBeenCalledTimes(1)
})

test('a freehand extrusion can snap to an edge, or bypass it with Alt', () => {
  const sketch = addSketch(blankDraft(), 'base', 'Curb')
  const rectangle = addRectangle(sketch.draft, sketch.id, { u: 20, v: 15 }, { u: 55, v: 40 }, 0)
  const d = addExtrude(rectangle, sketch.id, 'join', 0, 100).draft
  const edit = jest.fn()
  show(d, 'plan', edit)
  const grip = screen.getByTestId('pe-grip-u-max')
  point(grip, 'pointerdown', 0)
  point(grip, 'pointerup', 18)
  expect(resizeHandles(edit.mock.calls[0]![0]).find(h => h.id === 'length')?.mm).toBeCloseTo(52)
  point(grip, 'pointerdown', 0)
  point(grip, 'pointerup', 18, 0, true)
  expect(resizeHandles(edit.mock.calls[1]![0]).find(h => h.id === 'length')?.mm).toBeCloseTo(53)
})

test('front view diameter is a full diameter and the height handle leaves the base fixed', () => {
  const d = starterCylinder(blankDraft())
  const edit = jest.fn()
  show(d, 'front', edit)
  expect(screen.getByTestId('pe-measure-diameter')).toHaveTextContent('609.6 mm')
  const grip = screen.getByTestId('pe-grip-v-max')
  point(grip, 'pointerdown', 0)
  point(grip, 'pointerup', 0, -19)
  expect(sizedDefinition(edit.mock.calls[0]![0]).typeValues.height).toBe(630)
  expect(screen.queryByTestId('pe-grip-v-min')).not.toBeInTheDocument()
})
