import { act, render, screen } from '@testing-library/react'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { LivePlanReferencePlanes } from '../src/editor/LivePlanReferencePlanes'

function study() {
  const log = twoLevels()
  for (const levelId of ['L1', 'L2']) {
    log.ok({
      type: 'create_element', kind: 'reference_plane', elementId: 'face-' + levelId, levelId, label: 'Face ' + levelId,
      placement: { kind: 'line', start: { x: 0, y: 500 }, end: { x: 8000, y: 500 } },
    })
  }
  return log.head
}

it('draws the current level over an otherwise empty plan and follows the camera', () => {
  const model = study()
  let pan = 0
  let move = () => {}
  const off = jest.fn()
  const viewer = {
    onCameraChange: (fn: () => void) => { move = fn; return off },
    canvasPointOf: (x: number, y: number, z: number) => ({ x: x / 10 + pan, y: (y + z) / 10 }),
  }
  const { rerender, unmount } = render(<LivePlanReferencePlanes model={model} viewer={viewer} levelId="L1" />)
  const line = () => screen.getByTestId('live-plan-reference-planes').querySelector('line')
  expect(line()?.textContent).toBe('Face L1')
  expect(line()?.getAttribute('x2')).toBe('800')
  expect(screen.queryByText('Face L2')).toBeNull()
  pan = 30
  act(() => move())
  expect(line()?.getAttribute('x2')).toBe('830')
  rerender(<LivePlanReferencePlanes model={model} viewer={viewer} levelId="L2" />)
  expect(line()?.textContent).toBe('Face L2')
  expect(line()?.getAttribute('y1')).toBe('450')
  unmount()
  expect(off).toHaveBeenCalled()
})

it('respects hidden elements and the saved plan crop', () => {
  const model = study()
  const viewer = { onCameraChange: () => () => {}, canvasPointOf: (x: number, y: number) => ({ x, y }) }
  const crop = { min: { x: 100, y: 0 }, max: { x: 900, y: 600 } }
  const plan = (hiddenElementIds: string[]) =>
    <LivePlanReferencePlanes model={model} viewer={viewer} levelId="L1" crop={crop} view={{ viewType: 'floor_plan', props: { level: 'Level 1', hiddenElementIds } }} />
  const { rerender } = render(plan([]))
  const line = screen.getByTestId('live-plan-reference-planes').querySelector('line')
  expect(line?.getAttribute('x1')).toBe('100')
  expect(line?.getAttribute('x2')).toBe('900')
  rerender(plan(['face-L1']))
  expect(screen.queryByTestId('live-plan-reference-planes')).toBeNull()
})
