/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

test.each([[true, false, 26.925, 177.8], [true, true, 26, 178], [false, false, 26, 178]] as const)(
  'new text box spans the clear width with guides %s and Alt %s', (showAlignmentGuides, altKey, left, width) => {
    const m = twoLevels('guide-create')
    m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Notes', showAlignmentGuides })
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    render(<TooltipProvider>
      <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
        canEdit blockedReason="" submit={jest.fn()} onOpenView={() => undefined} tool="text" />
    </TooltipProvider>)
    const svg = screen.getByTestId('drawing-input-layer').closest('svg')!
    jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
    svg.setPointerCapture = jest.fn()
    const pointer = (type: string, clientX: number) => fireEvent(svg, new MouseEvent(type, { bubbles: true, clientX, clientY: 70, altKey }))
    pointer('pointerdown', 26)
    pointer('pointermove', 204)
    const box = screen.getByTestId('note-new-preview')
    expect(Number(box.getAttribute('x'))).toBeCloseTo(left, 5)
    expect(Number(box.getAttribute('width'))).toBeCloseTo(width, 5)
  })
