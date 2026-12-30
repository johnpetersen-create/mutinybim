/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

function sheet(showAlignmentGuides = true, noteWidth = 40) {
  const m = twoLevels('guide-drag')
  m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Notes', showAlignmentGuides })
  m.ok({ type: 'add_drawing_item', itemId: 'line', ownerId: 's', shape: 'line', points: [{ x: 100, y: 50 }, { x: 100, y: 100 }] })
  m.ok({ type: 'create_text_note', itemId: 'n', ownerId: 's', at: { x: 100, y: 120 }, width: noteWidth, textSize: 2.5, paragraphs: [{ runs: [{ text: 'Lobby' }] }] })
  const submit = jest.fn(() => null)
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  render(<TooltipProvider>
    <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
      canEdit blockedReason="" submit={submit} onOpenView={() => undefined} tool="select" />
  </TooltipProvider>)
  return (id: string, dx: number, altKey = false, dy = 0) => {
    const resize = id.startsWith('note-grip-')
    const hit = screen.getByTestId(resize ? 'note-hit-n' : id)
    const svg = hit.closest('svg')!
    jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
    svg.setPointerCapture = jest.fn()
    const pointer = (el: Element, type: string, x: number) => fireEvent(el, new MouseEvent(type, { bubbles: true, clientX: x, clientY: 70 + (type === 'pointermove' ? dy : 0), altKey }))
    if (resize) {
      pointer(hit, 'pointerdown', 100)
      pointer(svg, 'pointerup', 100)
    }
    pointer(screen.getByTestId(id), 'pointerdown', 100)
    pointer(svg, 'pointermove', 100 + dx)
    pointer(svg, 'pointerup', 100 + dx)
    return submit
  }
}

test('a vertical line lands on the ARCH D margin even when its hit area extends past it', () => {
  const submit = sheet()('drawn-line', -74)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ points: [{ x: 26.925, y: 50 }, { x: 26.925, y: 100 }] }), expect.anything())
})

test.each([[true, false, 26.925], [true, true, 26], [false, false, 26]] as const)('note drag with guides %s and Alt %s', (visible, alt, x) => {
  const submit = sheet(visible)('note-hit-n', -74, alt)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'move_text_note', at: { x: expect.closeTo(x, 5), y: 120 } }), expect.anything())
})

test.each([[true, false, 104.725], [true, true, 104], [false, false, 104]] as const)('a note right grip uses the clear guide with visibility %s and Alt %s', (visible, alt, width) => {
  const submit = sheet(visible)('note-grip-right', 64, alt)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'resize_text_note', width: expect.closeTo(width, 5) }), expect.anything())
})

test('snapping a left grip preserves the opposite note edge', () => {
  const submit = sheet()('note-grip-left', -74)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'resize_text_note', at: { x: expect.closeTo(26.925, 5), y: 120 }, width: expect.closeTo(113.075, 5),
  }), expect.anything())
})

test('a grip ending exactly on the clear guide keeps its fractional millimeters', () => {
  const submit = sheet()('note-grip-right', 64.725)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'resize_text_note', width: expect.closeTo(104.725, 5) }), expect.anything())
})

test('a guide corrects an existing width even when it is less than half a rounding step away', () => {
  const submit = sheet(true, 104.7)('note-grip-right', 2, false, 6)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'resize_text_note', width: expect.closeTo(104.725, 5) }), expect.anything())
})
