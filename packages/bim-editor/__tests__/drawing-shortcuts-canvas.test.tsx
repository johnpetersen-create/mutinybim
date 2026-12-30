/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from '@permitzip/bim-kernel'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

function plan() {
  let model: ModelState = { modelId: 'keys', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  function add(command: Command) {
    const result = executeCommand(model, command)
    if (!result.ok) throw new Error(result.error.message)
    model = result.model
  }
  add({ type: 'create_level', levelId: 'level', name: 'Level 1', elevationMm: 0 })
  add({ type: 'create_view', viewId: 'plan', name: 'Plan', viewType: 'floor_plan', props: { level: 'Level 1', scale: 50 } })
  add({
    type: 'place_part', partId: 'part', typeId: 'cabinet', levelId: 'level', position: { x: 0, y: 0 }, rotationDeg: 0, mark: 'A',
    partType: {
      familyName: 'Cabinet', typeName: '600', category: 'electrical_equipment', typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: [{ kind: 'box', center: [0, 200, 400], size: [600, 400, 800] }],
      symbol: [{ kind: 'rect', center: [0, 200], size: [600, 400] }],
      tagFields: ['mark'], source: { kind: 'builtin', libraryVersion: 'test' },
    },
  })
  add({ type: 'add_drawing_item', itemId: 'tag', ownerId: 'plan', shape: 'tag', points: [{ x: 800, y: 700 }],
    tag: { elementId: 'part', template: 'mark', leader: true } })
  return model
}

function canvas(key: string) {
  const tagAll = jest.fn()
  const choose = jest.fn()
  render(
    <TooltipProvider>
      <DrawingCanvas model={plan()} target={{ kind: 'detail', viewId: 'plan' }}
        sheetTitle={{ projectName: 'Test', projectNumber: '1', firmName: 'Test' }} canEdit
        blockedReason="" submit={() => null} onOpenView={() => undefined}
        drawingAliases={{ [key]: 'tagAll' }} onTagAll={tagAll} onToolChange={choose} />
    </TooltipProvider>,
  )
  return { tagAll, choose }
}

test.each(['plain', 'repeat', 'shift'])('CS (%s) on a selected tag creates a similar tag even if S alone runs Tag All', mode => {
  const { tagAll, choose } = canvas('S')
  const tag = screen.getByTestId('drawn-tag')
  fireEvent(tag, new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  expect(tag.getAttribute('data-selected')).toBe('true')
  fireEvent.keyDown(document.body, { key: 'c', shiftKey: mode === 'shift' })
  if (mode === 'repeat') fireEvent.keyDown(document.body, { key: 'c', repeat: true })
  fireEvent.keyDown(document.body, { key: 's' })
  expect(tagAll).not.toHaveBeenCalled()
  expect(choose).toHaveBeenCalledWith('tag')
  fireEvent.keyDown(document.body, { key: 's' })
  expect(tagAll).toHaveBeenCalledTimes(1)
})

test('Zoom menu typeahead never tags the plan', async () => {
  const { tagAll } = canvas('Z')
  fireEvent.keyDown(screen.getByTestId('drawing-zoom'), { key: 'ArrowDown' })
  const menu = await screen.findByRole('menu')
  fireEvent.keyDown(menu, { key: 'z' })
  expect(tagAll).not.toHaveBeenCalled()
})

test('T then a quick paper click starts a note at that click, even with TG assigned', async () => {
  const { choose, tagAll } = canvas('TG')
  const svg = screen.getByTestId('drawing-paper').querySelector<SVGSVGElement>(':scope > svg[data-testid="drawing-input-layer"]')!
  svg.setPointerCapture = () => {}
  svg.releasePointerCapture = () => {}
  svg.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 900)
  fireEvent.keyDown(document.body, { key: 't' })
  expect(choose).not.toHaveBeenCalled()
  for (const type of ['pointerdown', 'pointerup']) {
    fireEvent(svg, new MouseEvent(type, { clientX: 400, clientY: 300, bubbles: true, cancelable: true, button: 0 }))
  }
  expect(choose).toHaveBeenCalledWith('text')
  expect(await screen.findByTestId('note-editor-box', {}, { timeout: 5000 })).toBeTruthy()
  expect(tagAll).not.toHaveBeenCalled()
})
