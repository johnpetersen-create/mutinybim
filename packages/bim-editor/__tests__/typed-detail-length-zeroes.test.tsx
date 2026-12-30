/**
 * @jest-environment jsdom
 *
 * A length typed while drawing a detail line keeps every digit. The view
 * navigator also listens for keys on the window, where "0" means fit and
 * "+" means zoom in. Before the fix the navigator also acted on the zero
 * in "150mm" and fitted the view while the length was being typed.
 */
import '@testing-library/jest-dom'
import { act, render } from '@testing-library/react'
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
  // A laid-out window, so the zoom keys change the view as they do in a browser.
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { left: 0, top: 0, right: 1366, bottom: 920, width: 1366, height: 920, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
})

function detailModel(): ModelState {
  const empty: ModelState = { modelId: 'length-entry', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const created = executeCommand(empty, { type: 'create_view', viewId: 'detail', viewType: 'detail', name: 'Length check', props: { scale: 1 } })
  if (!created.ok) throw new Error(created.error.message)
  return created.model
}

const settle = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

async function key(k: string) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) })
  await settle(16)
}

function pointer(target: Element, type: 'pointerdown' | 'pointerup') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 683, clientY: 460 })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  Object.defineProperty(event, 'pointerType', { value: 'mouse' })
  act(() => { target.dispatchEvent(event) })
}

it('commits 150mm and 204mm typed on a detail line exactly, ahead of the fit shortcut', async () => {
  const lengths: number[] = []
  const submit = (command: Command) => {
    if (command.type === 'add_drawing_item' && command.shape === 'line') {
      const [a, b] = command.points
      if (a && b) lengths.push(Math.hypot(b.x - a.x, b.y - a.y))
    }
    return null
  }
  const { container } = render(
    <TooltipProvider>
      <DrawingCanvas model={detailModel()} target={{ kind: 'detail', viewId: 'detail' }}
        sheetTitle={{ projectName: 'Test', projectNumber: '1', firmName: 'Test' }} canEdit
        blockedReason="" tool="line" submit={submit} onOpenView={() => undefined} />
    </TooltipProvider>,
  )
  const paper = container.querySelector<HTMLElement>('[data-testid=drawing-paper]')!
  const svg = paper.querySelector<SVGSVGElement>(':scope > svg[data-testid="drawing-input-layer"]')!
  svg.setPointerCapture = () => {}
  svg.releasePointerCapture = () => {}
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1366, bottom: 920, width: 1366, height: 920, x: 0, y: 0, toJSON: () => ({}) })

  for (const typed of ['150mm', '204mm']) {
    // Zoom in first, so a stolen "0" would fit the view and change the zoom.
    await key('+')
    await settle(220)
    const zoom = paper.dataset.zoom
    expect(Number(zoom)).toBeGreaterThan(1)
    pointer(svg, 'pointerdown')
    pointer(svg, 'pointerup')
    for (const char of typed) await key(char)
    await key('Enter')
    expect(paper.dataset.zoom).toBe(zoom)
    // Outside length entry, 0 still fits the view.
    await key('0')
    await settle(220)
    expect(Number(paper.dataset.zoom)).toBe(1)
  }
  expect(lengths).toHaveLength(2)
  expect(lengths[0]).toBeCloseTo(150, 6)
  expect(lengths[1]).toBeCloseTo(204, 6)
}, 30_000)

it('leaves Enter and letters to a focused picker while a length is typed', async () => {
  const lengths: number[] = []
  const submit = (command: Command) => {
    if (command.type === 'add_drawing_item' && command.shape === 'line') {
      const [a, b] = command.points
      if (a && b) lengths.push(Math.hypot(b.x - a.x, b.y - a.y))
    }
    return null
  }
  const pickerKeys: string[] = []
  const { container, getByRole } = render(
    <TooltipProvider>
      <DrawingCanvas model={detailModel()} target={{ kind: 'detail', viewId: 'detail' }}
        sheetTitle={{ projectName: 'Test', projectNumber: '1', firmName: 'Test' }} canEdit
        blockedReason="" tool="line" submit={submit} onOpenView={() => undefined} />
      {/* A line style picker like the options bar's: Enter picks the option. */}
      <div role="listbox">
        <div role="option" aria-selected="false" tabIndex={0}
          onKeyDown={(e) => { pickerKeys.push(e.key); if (e.key === 'Enter') e.preventDefault() }}>Dashed</div>
      </div>
    </TooltipProvider>,
  )
  const paper = container.querySelector<HTMLElement>('[data-testid=drawing-paper]')!
  const svg = paper.querySelector<SVGSVGElement>(':scope > svg[data-testid="drawing-input-layer"]')!
  svg.setPointerCapture = () => {}
  svg.releasePointerCapture = () => {}
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1366, bottom: 920, width: 1366, height: 920, x: 0, y: 0, toJSON: () => ({}) })

  pointer(svg, 'pointerdown')
  pointer(svg, 'pointerup')
  for (const char of '150mm') await key(char)
  const option = getByRole('option')
  for (const k of ['d', 'Enter']) {
    act(() => { option.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) })
    await settle(16)
  }
  expect(pickerKeys).toEqual(['d', 'Enter'])
  expect(lengths).toHaveLength(0)
  // Back on the drawing, Enter commits the length typed before the picker.
  await key('Enter')
  expect(lengths).toHaveLength(1)
  expect(lengths[0]).toBeCloseTo(150, 6)
}, 30_000)
