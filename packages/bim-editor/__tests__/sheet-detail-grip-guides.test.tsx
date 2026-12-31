/** @jest-environment jsdom */
import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { useDraftController } from '../src/editor/views-sheets/draft/useDraftController'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

function moveEnd(x: number, y: number, { showAlignmentGuides = true, altKey = false, target = false, arc = false, pressY = 20, objectSnaps = true } = {}) {
  const m = twoLevels('grip-guides')
  m.ok({ type: 'create_sheet', sheetId: 's', number: 'A-1', name: 'Layout', showAlignmentGuides })
  const joint = { x: 100, y: 20 }
  m.ok({ type: 'add_drawing_item', itemId: 'edge', ownerId: 's', shape: arc ? 'arc' : 'line', points: [...(arc ? [{ x: 100, y: 60 }] : []), joint, { x: 100, y: 100 }] })
  m.ok({ type: 'add_drawing_item', itemId: 'joined', ownerId: 's', shape: 'line', points: [joint, { x: 160, y: 20 }] })
  if (target) m.ok({ type: 'add_drawing_item', itemId: 'other', ownerId: 's', shape: 'line', points: [{ x: 25, y: 70 }, { x: 25, y: 110 }] })
  const draft = objectSnaps ? null : renderHook(useDraftController).result.current
  const submit = jest.fn(() => null)
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  render(<TooltipProvider>
    <DrawingCanvas draft={draft ? { ...draft, settings: { ...draft.settings, snaps: [] } } : undefined} target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Guides', projectNumber: '1', firmName: 'Test' }}
      canEdit blockedReason="" submit={submit} onOpenView={() => undefined} tool="select" />
  </TooltipProvider>)
  const hit = screen.getAllByTestId(arc ? 'drawn-arc' : 'drawn-line').find(el => el.dataset.itemId === 'edge')!
  const svg = hit.closest('svg')!
  jest.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 914.4, height: 609.6 } as DOMRect)
  svg.setPointerCapture = jest.fn()
  const pointer = (el: Element, type: string, clientX: number, clientY: number) =>
    fireEvent(el, new MouseEvent(type, { bubbles: true, clientX, clientY, altKey }))
  pointer(hit, 'pointerdown', 100, 60)
  pointer(svg, 'pointerup', 100, 60)
  pointer(screen.getByTestId('grip-start'), 'pointerdown', 100, pressY)
  pointer(svg, 'pointermove', x, y)
  pointer(svg, 'pointerup', x, y)
  return submit
}

function joinedAt(x: number, y: number, arc = false) {
  const joint = { x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) }
  return expect.objectContaining({ type: 'batch_documents', commands: expect.arrayContaining([
    expect.objectContaining({ itemId: 'edge', points: [...(arc ? [expect.anything()] : []), joint, { x: expect.closeTo(100, 5), y: expect.closeTo(100, 5) }] }),
    expect.objectContaining({ itemId: 'joined', points: [joint, { x: 160, y: 20 }] }),
  ]) })
}

test('a horizontal endpoint drag aligns joined lines to a clear column without shifting to the nearby row', () => {
  expect(moveEnd(26, 20)).toHaveBeenCalledWith(joinedAt(26.925, 20), expect.anything())
})

test('a diagonal endpoint drag can align both coordinates', () => {
  expect(moveEnd(204, 306)).toHaveBeenCalledWith(joinedAt(204.725, 304.8), expect.anything())
})

test('an object endpoint takes priority over a nearby paper guide', () => {
  expect(moveEnd(26, 70, { target: true })).toHaveBeenCalledWith(joinedAt(25, 70), expect.anything())
})

test.each([{ altKey: true }, { showAlignmentGuides: false }])('bypass guide snapping with %j', options => {
  expect(moveEnd(26, 20, options)).toHaveBeenCalledWith(joinedAt(26, 20), expect.anything())
})

test('an arc and its joined line keep a shared end when aligning it to a column', () => {
  expect(moveEnd(26, 20, { arc: true })).toHaveBeenCalledWith(joinedAt(26.925, 20, true), expect.anything())
})

test.each([
  { showAlignmentGuides: true, altKey: false, expectedX: 26.925 },
  { showAlignmentGuides: true, altKey: true, expectedX: 26 },
  { showAlignmentGuides: false, altKey: false, expectedX: 26 },
])('an off-centre press keeps a horizontal drag level with %j', ({ showAlignmentGuides, altKey, expectedX }) => {
  expect(moveEnd(26, 21, { pressY: 21, objectSnaps: false, showAlignmentGuides, altKey })).toHaveBeenCalledWith(joinedAt(expectedX, 20), expect.anything())
})
