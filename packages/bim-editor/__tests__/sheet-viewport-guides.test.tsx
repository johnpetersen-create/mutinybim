/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

function sheet() {
  const m = twoLevels('guide-viewport')
  m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Views', showAlignmentGuides: true })
  for (const [id, x] of [['Left', 76], ['Right', 216]] as const) {
    m.ok({ type: 'create_view', viewId: id, name: id, viewType: 'detail', props: { scale: 1 } })
    m.ok({ type: 'place_viewport', viewportId: 'vp-' + id, sheetId: 's', viewId: id, center: { x, y: 150 } })
    m.ok({ type: 'resize_viewport', viewportId: 'vp-' + id, center: { x, y: 150 }, size: { x: 100, y: 100 } })
  }
  const submit = jest.fn(() => null)
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  render(<TooltipProvider>
    <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
      canEdit blockedReason="" submit={submit} onOpenView={() => undefined} tool="select" />
  </TooltipProvider>)
  const svg = screen.getByTestId('drawing-input-layer').closest('svg')!
  jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
  svg.setPointerCapture = jest.fn()
  const gesture = (id: string, x: number, y: number, dx = 0, dy = 0, shiftKey = false, altKey = false) => {
    const event = (type: string, clientX: number, clientY: number) => new MouseEvent(type, { bubbles: true, clientX, clientY, shiftKey, altKey })
    fireEvent(screen.getByTestId(id), event('pointerdown', x, y))
    if (dx || dy) fireEvent(svg, event('pointermove', x + dx, y + dy))
    fireEvent(svg, event('pointerup', x + dx, y + dy))
  }
  gesture('viewport-hit-Left', 76, 150)
  return { gesture, submit }
}

test('sliding along a viewport edge does not change its crop', () => {
  const { gesture, submit } = sheet()
  gesture('viewport-grips-Left-w', 26, 150, 0, 12)
  expect(submit).not.toHaveBeenCalled()
})

test('a vertical corner drag keeps the viewport width beside a guide', () => {
  const { gesture, submit } = sheet()
  gesture('viewport-grips-Left-sw', 26, 200, 0, 12)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'resize_viewport', size: { x: 100, y: expect.closeTo(112, 5) }, center: { x: 76, y: 156 },
  }), expect.anything())
})

test.each(['Left', 'Right'])('the outer edge of both views snaps when dragging %s', name => {
  const { gesture, submit } = sheet()
  gesture('viewport-hit-Right', 216, 150, 0, 0, true)
  gesture('viewport-hit-' + name, name === 'Left' ? 76 : 216, 150, 180)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'batch_documents', commands: expect.arrayContaining([76, 216].map(x => expect.objectContaining({
      center: { x: expect.closeTo(x + 178.725, 5), y: 150 },
    }))),
  }), expect.anything())
})

test.each([[false, 99.075], [true, 98]] as const)('a horizontal edge drag respects Alt = %s', (alt, width) => {
  const { gesture, submit } = sheet()
  gesture('viewport-grips-Left-w', 26, 150, 2, 7, false, alt)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'resize_viewport', size: { x: expect.closeTo(width, 5), y: 100 },
  }), expect.anything())
})

test('Alt moves both viewports by the unsnapped distance', () => {
  const { gesture, submit } = sheet()
  gesture('viewport-hit-Right', 216, 150, 0, 0, true)
  gesture('viewport-hit-Right', 216, 150, 180, 0, false, true)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'batch_documents', commands: expect.arrayContaining([256, 396].map(x => expect.objectContaining({ center: { x, y: 150 } }))),
  }), expect.anything())
})
