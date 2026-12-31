/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

test.each(['line', 'rect'] as const)('a snapped first click waits for a second point when drawing a %s', tool => {
  const m = twoLevels('click')
  m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Layout' })
  m.ok({ type: 'add_drawing_item', itemId: 'edge', ownerId: 's', shape: 'line', points: [{ x: 100, y: 50 }, { x: 100, y: 100 }] })
  const submit = jest.fn(() => null)
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  render(<TooltipProvider>
    <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
      canEdit blockedReason="" submit={submit} onOpenView={() => undefined} tool={tool} />
  </TooltipProvider>)
  const svg = screen.getByTestId('drawing-input-layer').closest('svg')!
  jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
  svg.setPointerCapture = jest.fn()
  const click = (clientX: number, clientY: number) => {
    for (const type of ['pointerdown', 'pointerup']) fireEvent(svg, new MouseEvent(type, { bubbles: true, clientX, clientY }))
  }
  click(102.5, 50)
  expect(submit).not.toHaveBeenCalled()
  click(160, 130)
  const side = expect.objectContaining({ shape: 'line', points: expect.arrayContaining([{ x: 100, y: 50 }]) })
  expect(submit).toHaveBeenCalledWith(tool === 'line' ? side : expect.objectContaining({ commands: expect.arrayContaining([side]) }), expect.anything())
})
