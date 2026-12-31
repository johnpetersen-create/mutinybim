/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

function sheet(tool: 'line' | 'rect', showAlignmentGuides = true, withEndpoint = false) {
  const m = twoLevels('draft-guides')
  m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Layout', showAlignmentGuides })
  if (withEndpoint) m.ok({ type: 'add_drawing_item', itemId: 'edge', ownerId: 's', shape: 'line', points: [{ x: 25, y: 70 }, { x: 25, y: 120 }] })
  const submit = jest.fn(() => null)
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  render(<TooltipProvider>
    <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
      canEdit blockedReason="" submit={submit} onOpenView={() => undefined} tool={tool} />
  </TooltipProvider>)
  const svg = screen.getByTestId('drawing-input-layer').closest('svg')!
  jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
  svg.setPointerCapture = jest.fn()
  const pointer = (type: string, clientX: number, clientY: number, altKey = false) =>
    fireEvent(svg, new MouseEvent(type, { bubbles: true, clientX, clientY, altKey }))
  return { pointer, submit }
}

const point = (x: number, y: number) => ({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) })

test.each([[true, false, 26.925, 204.725], [false, false, 26, 204], [true, true, 26, 204]] as const)(
  'a dragged rectangle uses the clear column with guides %s and Alt %s', (visible, alt, left, right) => {
    const { pointer, submit } = sheet('rect', visible)
    pointer('pointerdown', 26, 70, alt)
    pointer('pointermove', 204, 140, alt)
    pointer('pointerup', 204, 140, alt)
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      commands: expect.arrayContaining([expect.objectContaining({ points: [point(left, 70), point(right, 70)] })]),
    }), expect.anything())
  },
)

test('two clicks span a clear column without losing the first point or bending a horizontal line', () => {
  const { pointer, submit } = sheet('line')
  pointer('pointerdown', 24.5, 70)
  pointer('pointerup', 24.5, 70)
  expect(submit).not.toHaveBeenCalled()
  pointer('pointerdown', 204, 70)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ points: [point(26.925, 70), point(204.725, 70)] }), expect.anything())
})

test('an existing endpoint takes priority over a nearby guide and Alt bypasses the guide at release', () => {
  const { pointer, submit } = sheet('line', true, true)
  pointer('pointerdown', 26, 70)
  pointer('pointerup', 204, 140, true)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ points: [point(25, 70), point(204, 140)] }), expect.anything())
})

test('a line snaps to both a column and a row, including the bottom edge of a cell', () => {
  const { pointer, submit } = sheet('line')
  pointer('pointerdown', 26, 20)
  pointer('pointerup', 204, 306)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ points: [point(26.925, 18.7), point(204.725, 304.8)] }), expect.anything())
})

test('releasing Alt after the first pick keeps a horizontal line on its chosen row', () => {
  const { pointer, submit } = sheet('line')
  pointer('pointerdown', 26, 20, true)
  pointer('pointerup', 204, 20)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ points: [point(26, 20), point(204.725, 20)] }), expect.anything())
})
