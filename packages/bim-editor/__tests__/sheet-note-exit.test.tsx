/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { Command } from '@permitzip/bim-kernel'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

// Load the real editor before timing the edit. Cold module setup can otherwise
// outlive the first test and leave its mounted canvas in the next case.
import '../src/editor/views-sheets/notes/NoteEditor'

// ProseMirror measures the focused selection on the next animation frame.
// jsdom implements Range but has no layout engine.
beforeAll(() => {
  Range.prototype.getClientRects ??= () => document.body.getClientRects()
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
})

function press(id: string) {
  fireEvent(screen.getByTestId(id), new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
}

async function edit(refusal: string | null = null, sheetNote = false) {
  const m = twoLevels('sheet-note')
  m.ok({ type: 'create_sheet', sheetId: 's', number: 'E-2', name: 'Notes' })
  m.ok({ type: 'create_view', viewId: 'v', name: 'Detail', viewType: 'detail', props: { scale: 1 } })
  m.ok({ type: 'create_text_note', itemId: 'n', ownerId: 'v', at: { x: 0, y: 0 }, width: 90, paragraphs: [{ runs: [{ text: 'KEEP DELETE' }] }] })
  m.ok({ type: 'place_viewport', viewportId: 'vp', sheetId: 's', viewId: 'v', center: { x: 200, y: 200 } })
  if (sheetNote) {
    m.ok({ type: 'create_text_note', itemId: 'sheet-n', ownerId: 's', at: { x: 50, y: 60 }, width: 90, paragraphs: [{ runs: [{ text: 'KEEP DELETE' }] }] })
    m.ok({ type: 'create_text_note', itemId: 'other', ownerId: 's', at: { x: 50, y: 90 }, width: 90, paragraphs: [{ runs: [{ text: 'OTHER' }] }] })
  }
  const submit = jest.fn((command: Command) => {
    if (!refusal) m.ok(command)
    return refusal
  })
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const sheet = () => <TooltipProvider>
    <DrawingCanvas target={{ kind: 'sheet', sheetId: 's' }} model={m.head} sheetTitle={{ projectName: 'Notes', projectNumber: '1', firmName: 'Test' }}
      canEdit blockedReason="" submit={submit} onOpenView={jest.fn()} />
  </TooltipProvider>
  const { rerender } = render(sheet())
  const open = async () => {
    if (!sheetNote) fireEvent.doubleClick(screen.getByTestId('viewport-hit-Detail'))
    fireEvent.doubleClick(screen.getByTestId(sheetNote ? 'note-hit-sheet-n' : 'note-hit-n'))
    return screen.findByTestId('note-editor', {}, { timeout: 5000 })
  }
  const editor = await open()
  await act(async () => {
    editor.querySelector('p')!.firstChild!.textContent = 'KEEP'
    fireEvent.input(editor, { inputType: 'deleteContentBackward' })
  })
  return { submit, reopen: () => { rerender(sheet()); return open() } }
}

test.each(['paper', 'view Done', 'double click'])('leaving a placed view via %s saves the deletion exactly once', async exit => {
  const { submit, reopen } = await edit()
  if (exit === 'paper') press('sheet-dim')
  else if (exit === 'view Done') fireEvent.click(screen.getByTestId('finish-editing-view'))
  else fireEvent.doubleClick(screen.getByTestId('sheet-dim'))
  expect(submit).toHaveBeenCalledTimes(1)
  expect(screen.queryByTestId('sheet-dim')).toBeNull()
  expect((await reopen()).textContent).toBe('KEEP')
})

test('a refused save keeps the edited text and the view open', async () => {
  const { submit } = await edit('Conflict')
  press('sheet-dim')
  expect(submit).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('note-editor').textContent).toBe('KEEP')
  expect(screen.getByTestId('sheet-dim')).toBeTruthy()
})

test.each(['viewport-hit-Detail', 'note-hit-other'])('a refused sheet note survives a double click on %s', async target => {
  const { submit } = await edit('Conflict', true)
  fireEvent.click(screen.getByTestId('note-done'))
  expect(submit).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('note-editor').textContent).toBe('KEEP')
  const draft = screen.getByTestId('note-editor')
  fireEvent.doubleClick(screen.getByTestId(target))
  expect(draft.isConnected).toBe(true)
  expect(screen.queryByTestId('sheet-dim')).toBeNull()
  expect(screen.getByTestId('note-editor').textContent).toBe('KEEP')
})
