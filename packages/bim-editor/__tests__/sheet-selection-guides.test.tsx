/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

test.each([[false, false, 204.725], [true, false, 204.725], [false, true, 204]] as const)(
  'moving two lines snaps the outside edge regardless of pick order (reverse %s, Alt %s)', (reverse, altKey, right) => {
    const m = twoLevels('multi')
    m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Layout', showAlignmentGuides: true })
    for (const x of [100, 140]) m.ok({ type: 'add_drawing_item', itemId: 'line' + x, ownerId: 's', shape: 'line', points: [{ x, y: 50 }, { x, y: 100 }] })
    const submit = jest.fn(() => null)
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    render(<TooltipProvider>
      <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
        canEdit blockedReason="" submit={submit} onOpenView={() => undefined} tool="select" />
    </TooltipProvider>)
    const line = (x: number) => screen.getAllByTestId('drawn-line').find(el => el.getAttribute('data-item-id') === 'line' + x)!
    const svg = line(100).closest('svg')!
    jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
    svg.setPointerCapture = jest.fn()
    const pointer = (el: Element, type: string, x: number, shiftKey = false) => fireEvent(el, new MouseEvent(type, { bubbles: true, clientX: x, clientY: 70, shiftKey, altKey }))
    const first = reverse ? 140 : 100
    const next = reverse ? 100 : 140
    pointer(line(first), 'pointerdown', first)
    pointer(svg, 'pointerup', first)
    pointer(line(next), 'pointerdown', next, true)
    pointer(svg, 'pointerup', next, true)
    pointer(line(100), 'pointerdown', 100)
    pointer(svg, 'pointermove', 164)
    pointer(svg, 'pointerup', 164)
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'batch_documents',
      commands: expect.arrayContaining([100, 140].map(x => expect.objectContaining({
        itemId: 'line' + x, points: [50, 100].map(y => ({ x: expect.closeTo(right - 140 + x, 5), y })),
      }))),
    }), expect.anything())
  })
