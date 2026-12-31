/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import type { Command } from '@permitzip/bim-kernel'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import '../src/editor/views-sheets/notes/NoteEditor'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

beforeAll(() => {
  Range.prototype.getClientRects ??= () => document.body.getClientRects()
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
})

function sheet(showAlignmentGuides = true, noteWidth = 40, { x = 100, rotation = 0, height }: { x?: number; rotation?: number; height?: number } = {}) {
  const m = twoLevels('guide-drag')
  m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Notes', showAlignmentGuides })
  m.ok({ type: 'add_drawing_item', itemId: 'line', ownerId: 's', shape: 'line', points: [{ x: 100, y: 50 }, { x: 100, y: 100 }] })
  m.ok({ type: 'create_text_note', itemId: 'n', ownerId: 's', at: { x, y: 120 }, rotation, height, width: noteWidth, textSize: 2.5, paragraphs: [{ runs: [{ text: 'Lobby' }] }] })
  const submit = jest.fn((command: Command) => {
    if (command.type === 'resize_text_note') m.ok(command)
    return null
  })
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  render(<TooltipProvider>
    <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
      canEdit blockedReason="" submit={submit} onOpenView={() => undefined} tool="select" />
  </TooltipProvider>)
  const drag = (id: string, dx: number, altKey = false, dy = 0, returnToStart = false) => {
    const resize = id.startsWith('note-grip-')
    const hit = screen.getByTestId(resize ? 'note-hit-n' : id)
    const svg = hit.closest('svg')!
    jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
    svg.setPointerCapture = jest.fn()
    const pointer = (el: Element, type: string, x: number) => fireEvent(el, new MouseEvent(type, { bubbles: true, clientX: x, clientY: 70 + (type === 'pointermove' ? dy : 0), altKey }))
    if (resize && !screen.queryByTestId('note-editor')) {
      pointer(hit, 'pointerdown', 100)
      pointer(svg, 'pointerup', 100)
    }
    pointer(screen.getByTestId(id), 'pointerdown', 100)
    pointer(svg, 'pointermove', 100 + dx)
    if (returnToStart) pointer(svg, 'pointermove', 100)
    pointer(svg, 'pointerup', returnToStart ? 100 : 100 + dx)
    return submit
  }
  return Object.assign(drag, { saved: () => {
    const n = m.head.elements.n
    if (n?.kind !== 'drawing_item' || !n.note) throw new Error('Expected a saved note')
    return { at: n.points[0], ...n.note.box }
  } })
}

test('a vertical line lands on the ARCH D margin even when its hit area extends past it', () => {
  const submit = sheet()('drawn-line', -74)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ points: [{ x: 26.925, y: 50 }, { x: 26.925, y: 100 }] }), expect.anything())
})

test.each([[true, false, 26.925], [true, true, 26], [false, false, 26]] as const)('note drag with guides %s and Alt %s', (visible, alt, x) => {
  const submit = sheet(visible)('note-hit-n', -74, alt)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'move_text_note', at: { x: expect.closeTo(x, 5), y: 120 } }), expect.anything())
})

test.each([false, true])('returning a line to its start makes no edit near a margin (Alt %s)', altKey => {
  const m = twoLevels('return-drag')
  m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Lines', showAlignmentGuides: true })
  m.ok({ type: 'add_drawing_item', itemId: 'edge', ownerId: 's', shape: 'line', points: [{ x: 26, y: 50 }, { x: 26, y: 100 }] })
  const submit = jest.fn(() => null)
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  render(<TooltipProvider>
    <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
      canEdit blockedReason="" submit={submit} onOpenView={() => undefined} tool="select" />
  </TooltipProvider>)
  const line = screen.getByTestId('drawn-line')
  const svg = line.closest('svg')!
  jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
  svg.setPointerCapture = jest.fn()
  const pointer = (el: Element, type: string, clientX: number) => fireEvent(el, new MouseEvent(type, { bubbles: true, clientX, clientY: 70, altKey }))
  pointer(line, 'pointerdown', 26)
  pointer(svg, 'pointermove', 51)
  pointer(svg, 'pointermove', 26)
  pointer(svg, 'pointerup', 26)
  expect(submit).not.toHaveBeenCalled()
})

test('sliding a note vertically keeps its right edge beside a column guide', () => {
  // The right edge starts at 204 mm, within reach of the 204.725 mm guide.
  const submit = sheet(true, 104)('note-hit-n', 0, false, 13)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'move_text_note', at: { x: 100, y: 133 } }), expect.anything())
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

test('returning the right grip to its starting point preserves a snapped width', () => {
  const drag = sheet(true, 104.725)
  expect(drag('note-grip-right', 20, false, 0, true)).not.toHaveBeenCalled()
  expect(drag.saved().width).toBe(104.725)
})

test('tangential motion with Alt does not quantize an existing clear margin', () => {
  expect(sheet(true, 104.725)('note-grip-left', 0, true, 6)).not.toHaveBeenCalled()
})

test('motion along an edge does not snap a nearby unsnapped width', () => {
  const drag = sheet(true, 104.7)
  expect(drag('note-grip-right', 0, false, 6)).not.toHaveBeenCalled()
  expect(drag.saved().width).toBe(104.7)
})

test('motion along a rotated grip leaves its slightly off-guide width unchanged', () => {
  const drag = sheet(true, 41.7, { rotation: 90 })
  expect(drag('note-grip-right', 6)).not.toHaveBeenCalled()
  expect(drag.saved().width).toBe(41.7)
})

test('no vertical travel leaves automatic note height alone', () => {
  expect(sheet()('note-grip-bottom', 0)).not.toHaveBeenCalled()
})

test('a left guide correction of 0.001 mm saves the shifted anchor as well as the width', () => {
  const drag = sheet(true, 40, { x: 204.724 })
  drag('note-grip-left', 2, false, 6)
  expect(drag.saved()).toMatchObject({ at: { x: 204.725, y: 120 }, width: 39.999 })
})

test('a width correction of 0.001 mm survives Done while editing the note', async () => {
  const drag = sheet(true, 104.724)
  fireEvent.doubleClick(screen.getByTestId('note-hit-n'))
  await screen.findByTestId('note-editor', {}, { timeout: 5000 })
  const submit = drag('note-grip-right', 2, false, 6)
  expect(submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTestId('note-done'))
  expect(drag.saved().width).toBe(104.725)
})

test('a quarter turn snaps the bottom grip to the vertical clear margin', () => {
  const drag = sheet(true, 40, { rotation: 90, height: 40 })
  drag('note-grip-bottom', -32)
  expect(drag.saved()).toMatchObject({ height: 73.075, width: 40 })
})

test('a quarter turn snaps the right grip to the horizontal row center', () => {
  const drag = sheet(true, 50, { rotation: 90 })
  drag('note-grip-right', 0, false, -7)
  // The first row center is 18.7 + (609.6 - 2 * 18.7) / 4 = 161.75 mm.
  expect(drag.saved().width).toBe(41.75)
})

test('an oblique edge resizes in tenths in the note frame', () => {
  const drag = sheet(true, 40, { rotation: 45 })
  drag('note-grip-right', 76)
  expect(drag.saved().width).toBe(93.7)
})

test('sliding along a side grip does not round a precise note width', () => {
  expect(sheet(true, 104.725)('note-grip-right', 0, true, 7)).not.toHaveBeenCalled()
})

test('a left grip keeps the same width when guides are off and only the pointer height changes', () => {
  expect(sheet(false, 104.725)('note-grip-left', 0, false, 8)).not.toHaveBeenCalled()
})

test('sliding along the bottom grip leaves automatic height on', () => {
  expect(sheet()('note-grip-bottom', 8)).not.toHaveBeenCalled()
})

test('dragging the bottom grip downward still sets a fixed height', () => {
  expect(sheet()('note-grip-bottom', 0, false, 8)).toHaveBeenCalledWith(expect.objectContaining({ type: 'resize_text_note', height: expect.any(Number) }), expect.anything())
})
