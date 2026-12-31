/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
  type ViewCommand,
  type BatchCommand,
} from '@permitzip/bim-kernel'
import { TooltipProvider } from '../src/ui/tooltip'
import { NoteEditor } from '../src/editor/views-sheets/notes/NoteEditor'
import { DetailSelectionProperties } from '../src/editor/views-sheets/draft/DetailSelectionProperties'

function must(model: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command))
  if (!r.ok) throw new Error(r.error.message)
  return r.model
}

function modelWithTwoViews(): ModelState {
  let m: ModelState = { modelId: 'editor-4411', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  m = must(m, { type: 'create_view', viewId: 'v-1', name: 'General Notes 1', viewType: 'detail', props: { scale: 12 } })
  m = must(m, { type: 'create_view', viewId: 'v-2', name: 'General Notes 2', viewType: 'detail', props: { scale: 12 } })
  m = must(m, { type: 'create_text_note', itemId: 'n-1', ownerId: 'v-1', at: { x: 0, y: 1000 }, width: 45, paragraphs: [{ runs: [{ text: '1.', bold: true }, { text: ' Coordinate equipment clearances prior to rough-in.' }] }] })
  m = must(m, { type: 'create_text_note', itemId: 'n-13', ownerId: 'v-1', at: { x: 0, y: 700 }, width: 45, paragraphs: [{ runs: [{ text: '13.', bold: true }, { text: ' Verify feeder sizes against the final panelboard schedule.' }] }] })
  m = must(m, { type: 'create_text_note', itemId: 'n-v2', ownerId: 'v-2', at: { x: 0, y: 1000 }, width: 45, paragraphs: [{ runs: [{ text: 'A. Other view note.' }] }] })
  return m
}

describe('Issue #4411 editor UI & live caret/selection alignment', () => {
  beforeAll(() => {
    const emptyRect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) }) as DOMRect
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = emptyRect
    }
    if (!HTMLElement.prototype.getClientRects) {
      HTMLElement.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
    }
    if (!HTMLElement.prototype.getBoundingClientRect) {
      HTMLElement.prototype.getBoundingClientRect = emptyRect
    }
  })

  it('NoteEditor applies shared alignColumnMm hanging-indent decorations without altering underlying text offsets and refreshes live when alignColumnMm changes', async () => {
    const initial = [{ runs: [{ text: '1.', bold: true }, { text: ' Coordinate equipment clearances with all trades before installation.' }] }]
    const onDraft = jest.fn()
    const onCommit = jest.fn()
    const onDiscard = jest.fn()

    const { container, rerender } = render(
      <TooltipProvider>
        <NoteEditor
          origin={{ x: 20, y: 20 }}
          rotation={0}
          width={45}
          height={null}
          paper={{ x: 914, y: 610 }}
          pxPerMm={4}
          size={2.38}
          lineSpacing={1}
          alignColumnMm={6.5}
          initial={initial}
          overflow={false}
          onDraft={onDraft}
          onCommit={onCommit}
          onDiscard={onDiscard}
        />
      </TooltipProvider>,
    )

    await waitFor(() => {
      const p = container.querySelector('.ProseMirror p')
      expect(p).toBeTruthy()
      const style = p?.getAttribute('style') ?? ''
      expect(style).toMatch(/padding-left:\s*calc\(var\(--note-px-mm\) \* 6\.5\)/)
      expect(style).toMatch(/text-indent:\s*calc\(-1 \* calc\(var\(--note-px-mm\) \* 6\.5\)\)/)
    })
    // Underlying text stays intact for caret & selection offsets!
    expect(container.querySelector('.ProseMirror p')?.textContent).toBe(
      '1. Coordinate equipment clearances with all trades before installation.',
    )

    // Updating alignColumnMm refreshes decorations live.
    rerender(
      <TooltipProvider>
        <NoteEditor
          origin={{ x: 20, y: 20 }}
          rotation={0}
          width={45}
          height={null}
          paper={{ x: 914, y: 610 }}
          pxPerMm={4}
          size={2.38}
          lineSpacing={1}
          alignColumnMm={9.25}
          initial={initial}
          overflow={true}
          onDraft={onDraft}
          onCommit={onCommit}
          onDiscard={onDiscard}
        />
      </TooltipProvider>,
    )

    await waitFor(() => {
      const p = container.querySelector('.ProseMirror p')
      expect(p?.getAttribute('style') ?? '').toMatch(/padding-left:\s*calc\(var\(--note-px-mm\) \* 9\.25\)/)
    })
    expect(screen.getByTestId('note-overflow')).toBeTruthy()
  })

  it('DetailSelectionProperties assigns same-view multi-selected notes via set_note_align_group and refuses cross-view selection honestly', () => {
    const m = modelWithTwoViews()
    const n1 = m.elements['n-1'] as DrawingItem
    const n13 = m.elements['n-13'] as DrawingItem
    const nv2 = m.elements['n-v2'] as DrawingItem

    const sent: Array<{ command: ViewCommand | BatchCommand; label: string }> = []
    const send = (command: ViewCommand | BatchCommand, label: string) => {
      sent.push({ command, label })
      return true
    }

    const { rerender } = render(
      <DetailSelectionProperties
        items={[n1, n13]}
        model={m}
        ownerId="v-1"
        canEdit={true}
        blockedReason=""
        send={send}
        onCleared={() => undefined}
      />,
    )

    fireEvent.change(screen.getByTestId('multi-note-align-group-input'), { target: { value: 'elec-notes' } })
    fireEvent.click(screen.getByTestId('multi-note-align-group-apply'))

    expect(sent).toHaveLength(1)
    expect(sent[0]!.command).toEqual({
      type: 'set_note_align_group',
      itemIds: ['n-1', 'n-13'],
      alignGroup: 'elec-notes',
      ownerId: 'v-1',
    })

    // Cross-view selection refuses honestly in UI and does not render assign action.
    rerender(
      <DetailSelectionProperties
        items={[n1, nv2]}
        model={m}
        ownerId="v-1"
        canEdit={true}
        blockedReason=""
        send={send}
        onCleared={() => undefined}
      />,
    )
    expect(screen.getByTestId('multi-note-align-cross-view-refusal')).toBeTruthy()
    expect(screen.queryByTestId('multi-note-align-group-apply')).toBeNull()
  })
})
