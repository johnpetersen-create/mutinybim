/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { PlanSymbolGrips } from '../view-input/PlanSymbolGrips'
import { dragSize, insideSymbol, resizeCommand, sizeOf, symbolCorners, wheelSize } from '../view-input/symbol-resize'

const axes = {
  width: { name: 'w', mm: 400, min: 120, max: 800 },
  depth: { name: 'd', mm: 200, min: 80, max: 500 },
  minSpan: 0,
}
// Turned 90 degrees, 1:50 view with paper Y downward.
const frame = { center: { x: 50, y: 60 }, u: { x: 0, y: -0.02 }, v: { x: -0.02, y: 0 } }

it('maps a turned plan drag onto the correct local dimensions, preserving the centre', () => {
  const size = dragSize(axes, frame, { x: 1, y: -1 }, { x: 1, y: -2 })
  expect(size).toEqual({ x: 600, y: 300 })
  expect(symbolCorners(frame, size, 0)[1]).toEqual({ x: 53, y: 54 })
  expect(resizeCommand('one', axes, size)).toEqual({ type: 'set_parameters', scope: 'instance', id: 'one', values: { w: 600, d: 300 } })
  expect(resizeCommand('one', axes, { x: 400, y: 205 })).toMatchObject({ values: { d: 205 } })
  expect(resizeCommand('one', axes, sizeOf(axes))).toBeNull()
  expect(resizeCommand('one', axes, { x: Infinity, y: 205 })).toBeNull()
})

it('keeps grips on minimum-size symbols and honors both limits when scaling', () => {
  expect(symbolCorners(frame, sizeOf(axes), 800)[1]).toEqual({ x: 54, y: 52 })
  expect(insideSymbol(frame, sizeOf(axes), 800, { x: 53, y: 53 })).toBe(true)
  expect(insideSymbol(frame, sizeOf(axes), 0, { x: 53, y: 53 })).toBe(false)
  expect(dragSize(axes, frame, { x: 1, y: 1 }, { x: 15, y: -30 })).toEqual({ x: 800, y: 80 })
  expect(wheelSize(axes, { x: 800, y: 400 }, -1)).toEqual({ x: 800, y: 400 })
  expect(wheelSize(axes, { x: 160, y: 80 }, 1)).toEqual({ x: 160, y: 80 })
})

function fixture() {
  const submit = jest.fn(() => null)
  const zoom = jest.fn()
  const { container, unmount } = render(
    <svg onWheel={zoom}>
      <g>
        <PlanSymbolGrips id="only-selected" clipId="paper" axes={axes} frame={frame} pixel={0.1} units="metric"
          submit={submit} paperOf={e => ({ x: e.clientX, y: e.clientY })} />
      </g>
    </svg>,
  )
  const grip = container.querySelector('circle')
  if (!grip) throw new Error('Missing corner grip')
  return { grip, submit, zoom, unmount }
}

it('coalesces a right-wheel gesture into one undoable instance edit and leaves zoom alone otherwise', () => {
  const { grip, submit, zoom } = fixture()
  fireEvent.wheel(grip, { deltaY: 100 })
  fireEvent.mouseDown(grip, { button: 2, buttons: 2 })
  fireEvent.wheel(grip, { buttons: 2, ctrlKey: true, deltaY: 100 })
  fireEvent.wheel(grip, { buttons: 2, altKey: true, deltaY: 100 })
  expect(zoom).toHaveBeenCalledTimes(3)
  for (let i = 0; i < 2; i++) fireEvent.wheel(grip, { buttons: 2, deltaY: -100 })
  expect(zoom).toHaveBeenCalledTimes(3)
  expect(screen.getByText(/Plan only/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  fireEvent.mouseUp(window, { button: 2 })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith({
    type: 'set_parameters', scope: 'instance', id: 'only-selected',
    values: { w: expect.closeTo(484), d: expect.closeTo(242) },
  }, 'resize plan symbol')
})

it('discards cancelled and stale edits', () => {
  const { grip, submit, unmount } = fixture()
  fireEvent.mouseDown(grip, { button: 2, buttons: 2 })
  fireEvent.wheel(grip, { buttons: 2, deltaY: 100 })
  expect(screen.getByText(/Plan only/)).toBeTruthy()
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.mouseUp(window, { button: 2 })
  fireEvent.mouseDown(grip, { button: 2, buttons: 2 })
  fireEvent.wheel(grip, { buttons: 2, deltaY: -100 })
  expect(screen.getByText(/Plan only/)).toBeTruthy()
  fireEvent.blur(window)
  fireEvent.mouseUp(window, { button: 2 })
  fireEvent.mouseDown(grip, { button: 2, buttons: 2 })
  fireEvent.wheel(grip, { buttons: 2, deltaY: 100 })
  expect(screen.getByText(/Plan only/)).toBeTruthy()
  unmount()
  fireEvent.mouseUp(window, { button: 2 })
  expect(submit).not.toHaveBeenCalled()
})

it('honors a held right button when the browser omits buttons on wheel events', () => {
  const { grip, submit, zoom } = fixture()
  fireEvent.mouseDown(grip, { button: 2, buttons: 2 })
  fireEvent.wheel(grip, { deltaY: 100, buttons: 0 })
  fireEvent.mouseUp(window, { button: 2 })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(zoom).not.toHaveBeenCalled()
  fireEvent.wheel(grip, { deltaY: 100, buttons: 0 })
  expect(zoom).toHaveBeenCalledTimes(1)
})

it('previews a real corner drag and commits only on release', () => {
  const { grip, submit } = fixture()
  const handle = grip.parentElement
  if (!handle) throw new Error('Missing corner')
  const capture = jest.fn()
  Object.defineProperty(handle, 'setPointerCapture', { value: capture })
  const pointer = (type: string, x: number, y: number) => {
    const e = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })
    Object.defineProperty(e, 'pointerId', { value: 7 })
    fireEvent(handle, e)
  }
  pointer('pointerdown', 52, 64)
  expect(capture).toHaveBeenCalledWith(7)
  pointer('pointermove', 53, 66)
  expect(submit).not.toHaveBeenCalled()
  pointer('pointerup', 53, 66)
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith({
    type: 'set_parameters', scope: 'instance', id: 'only-selected', values: { w: 600, d: 300 },
  }, 'resize plan symbol')
})

it('discards the entire held wheel gesture on Escape, including trailing events before release', () => {
  const { grip, submit } = fixture()
  const scroll = () => fireEvent.wheel(grip, { buttons: 2, deltaY: -100 })
  fireEvent.mouseDown(grip, { button: 2, buttons: 2 })
  scroll()
  fireEvent.keyDown(window, { key: 'Escape' })
  scroll()
  fireEvent.mouseUp(window, { button: 2 })
  expect(submit).not.toHaveBeenCalled()
  fireEvent.mouseDown(grip, { button: 2, buttons: 2 })
  scroll()
  fireEvent.mouseUp(window, { button: 2 })
  expect(submit).toHaveBeenCalledTimes(1)
})
