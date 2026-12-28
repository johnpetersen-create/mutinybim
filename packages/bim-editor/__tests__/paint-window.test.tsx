/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type PaintMark, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { bareLook } from '@permitzip/bim-viewer-3d/paint'
import { useState } from 'react'
import { PaintWindow } from '../src/editor/part-editor/PaintWindow'

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: () => Promise.resolve() }))

/** Every path the sheet was asked to draw, to count what a moving hand costs. */
let strokes = 0
let lines = 0
const context = new Proxy({} as Record<string, unknown>, {
  get: (own, key) => {
    if (key in own) return own[String(key)]
    return () => {
      if (key === 'stroke') strokes++
      if (key === 'lineTo') lines++
    }
  },
  set: (own, key, value) => { own[String(key)] = value; return true },
})

class Pointer extends MouseEvent {
  readonly pointerId: number
  readonly pointerType: string
  constructor(kind: string, init: PointerEventInit = {}) {
    super(kind, init)
    this.pointerId = init.pointerId ?? 1
    this.pointerType = init.pointerType ?? 'mouse'
  }
}

beforeEach(() => {
  strokes = 0
  lines = 0
  Object.defineProperty(globalThis, 'PointerEvent', { configurable: true, value: Pointer })
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as unknown as HTMLCanvasElement['getContext'])
  jest.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) })
})
afterEach(() => jest.restoreAllMocks())

const box = { familyName: 'Locker', typeName: '300 wide', category: 'generic', source: { kind: 'builtin', libraryVersion: '1.0.0' }, typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: 'rect', center: [0, 0], size: [300, 1800] }], tagFields: ['mark'], geometry: [{ kind: 'box', center: [0, 0, 900], size: [300, 1800, 1800] }] } satisfies PartTypeDefinition

function hall(copies: number, definition: PartTypeDefinition = box): ModelState {
  const commands = [
    { type: 'create_level', levelId: 'l1', name: 'Level 1', elevationMm: 0 },
    { type: 'save_part_types', types: [{ typeId: 'locker', definition }] },
    ...Array.from({ length: copies }, (_, i) => ({ type: 'place_part', partId: `p${i}`, typeId: 'locker', levelId: 'l1', position: { x: i * 2000, y: 0 }, mark: `K-${i}` })),
  ] as unknown as Command[]
  return commands.reduce<ModelState>((model, command) => {
    const result = executeCommand(model, command)
    if (!result.ok) throw new Error(result.error.message)
    return result.model
  }, { modelId: 'hall', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS })
}

async function open(copies = 1, save: (command: Command) => Promise<string | null> = () => Promise.resolve(null)) {
  const model = hall(copies)
  const spy = jest.fn(save)
  const onClose = jest.fn()
  render(<PaintWindow partId="p0" model={model} now={() => model} save={spy} onClose={onClose} />)
  await act(async () => { await Promise.resolve() })
  return { model, save: spy, onClose, sheet: screen.getByTestId('paint-sheet') }
}

/** The marks the one save asked for. */
function saved(save: jest.Mock): readonly PaintMark[] {
  expect(save).toHaveBeenCalledTimes(1)
  const command = save.mock.calls[0]?.[0] as Command
  const step = command.type === 'batch_edits' ? command.commands[0] : command
  if (step?.type !== 'save_part_types') throw new Error(`saved with ${step?.type}`)
  return step.types[0]?.definition.materials?.[0]?.textures?.paint?.color?.marks ?? []
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const drag = (sheet: HTMLElement, pointerType: string, pointerId: number, to: readonly (readonly [number, number])[]) => {
  const [first, ...rest] = to
  fireEvent.pointerDown(sheet, { pointerType, pointerId, button: 0, clientX: first?.[0], clientY: first?.[1] })
  for (const [clientX, clientY] of rest) fireEvent.pointerMove(sheet, { pointerType, pointerId, clientX, clientY })
  fireEvent.pointerUp(sheet, { pointerType, pointerId })
}

test.each(['mouse', 'pen', 'touch'])('a line drawn with a %s is saved as one mark, where it was drawn', async (pointerType) => {
  const { sheet, save, onClose } = await open()
  drag(sheet, pointerType, 7, [[10, 50], [50, 50], [90, 50]])
  press('Save drawing')
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(saved(save)).toEqual([expect.objectContaining({ kind: 'path', points: [102.4, 512, 921.6, 512], stroke: '#d92626' })])
})

test('a palm on the glass draws nothing while a pen does', async () => {
  const { sheet, save, onClose } = await open()
  fireEvent.pointerDown(sheet, { pointerType: 'pen', pointerId: 1, button: 0, clientX: 10, clientY: 10 })
  fireEvent.pointerDown(sheet, { pointerType: 'touch', pointerId: 2, button: 0, clientX: 80, clientY: 80 })
  fireEvent.pointerMove(sheet, { pointerType: 'touch', pointerId: 2, clientX: 90, clientY: 90 })
  fireEvent.pointerUp(sheet, { pointerType: 'touch', pointerId: 2 })
  fireEvent.pointerUp(sheet, { pointerType: 'pen', pointerId: 1 })
  drag(sheet, 'touch', 3, [[80, 80], [90, 90]])
  press('Save drawing')
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(saved(save)).toHaveLength(1)
})

test('everything can be done from the keyboard, and is said', async () => {
  const { sheet, save, onClose } = await open()
  fireEvent.keyDown(sheet, { key: ' ' })
  expect(screen.getByRole('status')).toHaveTextContent('Line started 50% across, 50% down')
  fireEvent.keyDown(sheet, { key: 'ArrowRight', shiftKey: true })
  expect(screen.getByRole('status')).toHaveTextContent('60% across, 50% down')
  fireEvent.keyDown(sheet, { key: ' ' })
  for (const name of ['Tool', 'Color']) expect(screen.getByRole('radiogroup', { name })).toBeInTheDocument()
  expect(screen.getByRole('toolbar', { name: 'Sides that show it' })).toBeInTheDocument()
  expect(screen.getByRole('slider', { name: 'Brush and letter size' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('radio', { name: 'Words' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Words' }), { target: { value: 'MIA' } })
  fireEvent.keyDown(sheet, { key: 'Enter' })
  press('Fill')
  fireEvent.keyDown(sheet, { key: 'z', ctrlKey: true })
  press('Save drawing')
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(saved(save).map((m) => m.kind)).toEqual(['path', 'text'])
})

test('drawing on a part with no finish keeps the color it has in 3D', async () => {
  const { sheet, save } = await open()
  expect(sheet.previousElementSibling).toHaveStyle({ backgroundColor: bareLook('generic').color })
  drag(sheet, 'mouse', 1, [[10, 10], [20, 20]])
  press('Save drawing')
  await waitFor(() => expect(save).toHaveBeenCalled())
  const command = save.mock.calls[0]?.[0] as Command
  expect(command.type === 'save_part_types' && command.types[0]?.definition.materials?.[0]).toMatchObject(bareLook('generic'))
})

test('one copy can be drawn on alone, in one edit', async () => {
  const { sheet, save } = await open(3)
  drag(sheet, 'mouse', 1, [[10, 10], [20, 20]])
  expect(screen.getByRole('radio', { name: 'All 3 copies' })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'Only this one' }))
  expect(screen.getByRole('textbox', { name: 'Name of its own type' })).toHaveValue('300 wide, drawn on K-0')
  press('Save drawing')
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(save.mock.calls[0]?.[0]).toMatchObject({ type: 'batch_edits', commands: [{ type: 'save_part_types' }, { type: 'set_part_type', partIds: ['p0'] }] })
})

test('only this one never paints the remaining copy if a peer deletes the target', async () => {
  const save = jest.fn(async () => null)
  const onClose = jest.fn()
  const panel = (model: ModelState) => <PaintWindow partId="p1" model={model} now={() => model} save={save} onClose={onClose} />
  const { rerender } = render(panel(hall(2)))
  await act(async () => { await Promise.resolve() })
  drag(screen.getByTestId('paint-sheet'), 'mouse', 1, [[10, 10], [20, 20]])
  fireEvent.click(screen.getByRole('radio', { name: 'Only this one' }))
  // Only p0 remains, and the original type still exists.
  rerender(panel(hall(1)))
  press('Save drawing')
  expect(await screen.findByText(/Someone deleted this part while you drew/)).toBeInTheDocument()
  expect(save).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled()
})

test('a refused save keeps the drawing and says why, and it can be saved again', async () => {
  const answers = ['This branch needs an approval first.', null]
  const { sheet, save, onClose } = await open(1, () => Promise.resolve(answers.shift() ?? null))
  drag(sheet, 'mouse', 1, [[10, 10], [20, 20]])
  press('Save drawing')
  expect(await screen.findByText(/This branch needs an approval first\. Your drawing is still here/)).toBeInTheDocument()
  expect(onClose).not.toHaveBeenCalled()
  press('Save drawing')
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(save.mock.calls[1]?.[0]).toEqual(save.mock.calls[0]?.[0])
})

test('a late save cannot close a new drawing after the first window was closed', async () => {
  const model = hall(2)
  let accept!: () => void
  const pending = new Promise<null>((resolve) => { accept = () => resolve(null) })
  function Editor() {
    const [part, setPart] = useState<string | null>('p0')
    return part
      ? <PaintWindow key={part} partId={part} model={model} now={() => model} save={() => pending} onClose={() => setPart(null)} />
      : <button type="button" onClick={() => setPart('p1')}>Draw on next part</button>
  }
  render(<Editor />)
  await act(async () => { await Promise.resolve() })
  press('Fill')
  jest.useFakeTimers()
  try {
    press('Save drawing')
    act(() => { jest.advanceTimersByTime(8000) })
  } finally {
    jest.useRealTimers()
  }
  press('Cancel')
  press(/Close anyway|Throw away/)
  press('Draw on next part')
  await act(async () => { await Promise.resolve() })
  press('Fill')
  await act(async () => { accept(); await pending })
  expect(screen.getByRole('dialog', { name: 'Draw on K-1' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled()
})

test('undoing Start over on one finish cannot clear another finish with Redo', async () => {
  const painting = { width: 128, height: 128, marks: [{ kind: 'rect' as const, x: 0, y: 0, width: 20, height: 20, fill: '#123456' }] }
  const model = withUpgradePolicy(() => true, () => hall(1, {
    ...box,
    geometry: [
      { ...box.geometry[0]!, material: 'part.door' },
      { kind: 'box', center: [160, 0, 900], size: [20, 20, 120], material: 'part.handle' },
    ],
    materials: [
      { id: 'part.door', name: 'Door', color: '#ffffff', textures: { fit: 'once', paint: { color: painting } } },
      { id: 'part.handle', name: 'Handle', color: '#222222', textures: { fit: 'once', paint: { color: painting } } },
    ],
  }))
  render(<PaintWindow partId="p0" model={model} now={() => model} save={async () => null} onClose={jest.fn()} />)
  await act(async () => { await Promise.resolve() })
  press('Start over')
  press('Undo')
  expect(screen.getByRole('button', { name: 'Redo' })).toBeEnabled()
  fireEvent.click(screen.getByRole('radio', { name: 'Handle' }))
  expect(screen.getByRole('radio', { name: 'Handle' })).toBeChecked()
  expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled()
  fireEvent.keyDown(screen.getByTestId('paint-sheet'), { key: 'z', ctrlKey: true, shiftKey: true })
  expect(screen.getByRole('button', { name: 'Save drawing' })).toBeDisabled()
})

test('closing with a drawing asks first', async () => {
  const { sheet, onClose } = await open()
  drag(sheet, 'mouse', 1, [[10, 10], [20, 20]])
  press('Cancel')
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByRole('button', { name: 'Throw away' }))
  expect(onClose).toHaveBeenCalled()
})

test('going on with a line draws the new piece alone, however much is on the sheet', async () => {
  const { sheet } = await open()
  const perMove = () => {
    fireEvent.pointerDown(sheet, { pointerId: 1, button: 0, clientX: 1, clientY: 1 })
    for (let i = 0; i < 50; i++) fireEvent.pointerMove(sheet, { pointerId: 1, clientX: 1 + i, clientY: i % 2 })
    const before = [strokes, lines]
    fireEvent.pointerMove(sheet, { pointerId: 1, clientX: 60, clientY: 60 })
    const cost = [strokes - (before[0] ?? 0), lines - (before[1] ?? 0)]
    fireEvent.pointerUp(sheet, { pointerId: 1 })
    return cost
  }
  const first = perMove()
  for (let i = 0; i < 100; i++) drag(sheet, 'mouse', 1, [[i, 0], [i, 50]])
  const ended = strokes
  drag(sheet, 'mouse', 1, [[1, 0], [1, 50]])
  // One for the dot it starts with and one for the move: ending it draws nothing again.
  expect(strokes - ended).toBe(2)
  expect(first).toEqual([1, 1])
  expect(perMove()).toEqual([1, 1])
})
