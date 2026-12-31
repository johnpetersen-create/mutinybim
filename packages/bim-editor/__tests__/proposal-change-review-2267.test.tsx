/**
 * @jest-environment jsdom
 *
 * #2267: step through an assistant's proposed changes in the review queue,
 * keep or drop each, and apply only the kept ones after the server's check.
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, type BimElement, type ElementRecordDiff, type ModelState } from '@permitzip/bim-kernel'
import {
  AgentProposalQueueDrawer,
  type QueuedAgentProposal,
  type UseAgentProposalQueueResult,
} from '../src/editor/proposals/AgentProposalQueue'
import { resolveProposalReviewShortcut } from '../src/editor/proposals/proposal-review-shortcuts'

const MODEL_ID = 'change-review-2267'

const row = (id: string, kind: string, label: string, status: ElementRecordDiff['status'], fields: ElementRecordDiff['fields'] = []): ElementRecordDiff =>
  ({ id, kind, label, status, fields })
const el = (id: string, kind: string): BimElement => ({ id, kind } as unknown as BimElement)

const added = [row('w-new', 'wall', 'Phone room partition', 'added'), row('d-new', 'opening', 'D108', 'added')]
const modified = [row('d-104', 'opening', 'D104', 'modified', [{ path: 'values.architecture.door_operation', before: 'SINGLE_SWING_RIGHT', after: 'SINGLE_SWING_LEFT' }])]
const removed = [row('note-old', 'drawing_item', 'Old note', 'removed')]

const proposal: QueuedAgentProposal = {
  id: 'prop-phone', reviewVersion: 'rv-1',
  title: 'Studio phone room', summary: 'Adds a phone room.', agent: 'Fit-out Agent', modelId: MODEL_ID,
  baseRevision: 7, currentRevision: 7, stale: false, rebaseStatus: 'clean', diffBasis: 'head',
  createdAt: '2026-12-23T00:00:00.000Z', status: 'pending', stepCount: 3,
  diff: { added, modified, removed, counts: { added: 2, modified: 1, removed: 1, total: 4 }, changedIds: ['w-new', 'd-new', 'd-104', 'note-old'] },
  beforeElements: { 'w-new': null, 'd-new': null, 'd-104': el('d-104', 'opening'), 'note-old': el('note-old', 'drawing_item') },
  afterElements: { 'w-new': el('w-new', 'wall'), 'd-new': el('d-new', 'opening'), 'd-104': el('d-104', 'opening'), 'note-old': null },
}

const model: ModelState = { modelId: MODEL_ID, revision: asRevision(7), elements: {}, connections: [], settings: DEFAULT_SETTINGS }

function queueOf(proposals: readonly QueuedAgentProposal[]): UseAgentProposalQueueResult {
  return { available: true, proposals, pendingCount: proposals.length, loading: false, error: null, refresh: jest.fn(async () => {}), isCurrent: () => true }
}

function reply(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  }
})

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

describe('stepping through an assistant proposal (#2267)', () => {
  it('groups the changes, steps with Previous / Next, frames each one and counts the kept changes', () => {
    const onShowInModel = jest.fn()
    render(<AgentProposalQueueDrawer queue={queueOf([proposal])} model={model} viewer={null} selectedIds={[]} open onOpenChange={jest.fn()} onShowInModel={onShowInModel} />)

    const groups = screen.getByTestId('proposal-change-groups')
    expect(groups).toHaveTextContent('Added (2)')
    expect(groups).toHaveTextContent('Changed (1)')
    expect(groups).toHaveTextContent('Removed (1)')
    expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('4 of 4 kept')
    expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 1 of 4 · added · wall')
    expect(screen.getByTestId('proposal-change-prev')).toBeDisabled()

    fireEvent.click(screen.getByTestId('proposal-change-next'))
    fireEvent.click(screen.getByTestId('proposal-change-next'))
    expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 3 of 4 · changed · opening')
    expect(screen.getByTestId('proposal-change-fields')).toHaveTextContent('values.architecture.door_operation: SINGLE_SWING_RIGHT → SINGLE_SWING_LEFT')
    expect(onShowInModel).toHaveBeenLastCalledWith(['d-104'], 'D104 (modified)')

    fireEvent.click(screen.getByTestId('proposal-change-drop'))
    expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('3 of 4 kept')
    expect(screen.getByTestId('proposal-change-d-104')).toHaveTextContent('Drop')
    fireEvent.click(screen.getByTestId('proposal-change-keep'))
    expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('4 of 4 kept')

    fireEvent.click(screen.getByTestId('proposal-change-next'))
    expect(screen.getByTestId('proposal-change-next')).toBeDisabled()
    fireEvent.click(screen.getByTestId('proposal-change-w-new'))
    expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 1 of 4')
  })

  it('ignores a delayed check when the reviewer drops a change before the reply', async () => {
    let finish: (response: Response) => void = () => { throw new Error('No check in progress') }
    const response = new Promise<Response>(resolve => { finish = resolve })
    globalThis.fetch = jest.fn(() => response)
    render(<AgentProposalQueueDrawer queue={queueOf([proposal])} model={model} viewer={null} selectedIds={[]} open onOpenChange={jest.fn()} onShowInModel={jest.fn()} />)

    fireEvent.click(screen.getByTestId('proposal-keep-apply'))
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('proposal-change-d-104'))
    fireEvent.click(screen.getByTestId('proposal-change-drop'))
    expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('3 of 4 kept')
    await act(async () => {
      finish(reply({ ok: true, plan: { ok: true, same: true, kept: proposal.diff.changedIds, dropped: [], unknown: [], missingDependencies: [] } }))
      await response
    })
    expect(screen.queryByTestId('proposal-keep-confirm')).not.toBeInTheDocument()
    expect(screen.getByTestId('proposal-keep-apply')).toBeEnabled()
  })

  it('shows which kept change needs a dropped one and refuses, then checks and applies only the kept changes', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = []
    let planAnswer: unknown = {
      ok: true,
      plan: { ok: false, same: false, kept: ['d-new', 'd-104', 'note-old'], dropped: ['w-new'], unknown: [], missingDependencies: [{ kept: 'd-new', needs: 'w-new' }], problem: '"d-new" needs "w-new"' },
    }
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push({ url, body })
      if (url.endsWith('/plan')) return reply(planAnswer)
      return reply({ ok: true, revision: 8, proposal: { ...proposal, status: 'approved', landedRevision: 8, keptIds: ['d-104', 'note-old'], droppedIds: ['w-new', 'd-new'] } })
    }) as typeof fetch
    render(<AgentProposalQueueDrawer queue={queueOf([proposal])} model={model} viewer={null} selectedIds={[]} open onOpenChange={jest.fn()} onShowInModel={jest.fn()} />)

    // Drop the partition, keep its door.
    fireEvent.click(screen.getByTestId('proposal-change-drop'))
    await act(async () => { fireEvent.click(screen.getByTestId('proposal-keep-apply')) })
    expect(calls[0]).toMatchObject({ url: '/api/dev/proposals/prop-phone/plan', body: { keep: ['d-new', 'd-104', 'note-old'], reviewVersion: 'rv-1' } })
    expect(await screen.findByTestId('proposal-keep-refused')).toHaveTextContent('D108 needs Phone room partition, which is dropped. Keep both or drop both.')
    expect(screen.queryByTestId('proposal-keep-confirm')).not.toBeInTheDocument()

    // Drop the door too: the check passes and shows the result before anything lands.
    fireEvent.click(screen.getByTestId('proposal-change-d-new'))
    fireEvent.click(screen.getByTestId('proposal-change-drop'))
    expect(screen.queryByTestId('proposal-keep-refused')).not.toBeInTheDocument()
    expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('2 of 4 kept')
    planAnswer = { ok: true, plan: { ok: true, same: false, kept: ['d-104', 'note-old'], dropped: ['w-new', 'd-new'], unknown: [], missingDependencies: [] } }
    await act(async () => { fireEvent.click(screen.getByTestId('proposal-keep-apply')) })
    expect(await screen.findByTestId('proposal-keep-ready')).toHaveTextContent('2 of 4 changes are ready')
    expect(calls.filter(c => c.url.endsWith('/keep'))).toHaveLength(0)

    fireEvent.change(screen.getByTestId('proposal-keep-note'), { target: { value: 'Wait for the furniture plan.' } })
    await act(async () => { fireEvent.click(screen.getByTestId('proposal-keep-confirm')) })
    await waitFor(() => expect(calls.some(c => c.url.endsWith('/keep'))).toBe(true))
    expect(calls.find(c => c.url.endsWith('/keep'))).toMatchObject({
      url: '/api/dev/proposals/prop-phone/keep',
      body: { keep: ['d-104', 'note-old'], note: 'Wait for the furniture plan.', reviewVersion: 'rv-1' },
    })
  })
})

describe('proposal review keyboard shortcuts (#2267)', () => {
  const rowIds = ['w-new', 'd-new', 'd-104', 'note-old'] as const
  const openState = (overrides: Partial<Parameters<typeof resolveProposalReviewShortcut>[1]> = {}) => ({
    open: true,
    busy: false,
    rowIds,
    currentIndex: 1,
    dialogOpen: false,
    ...overrides,
  })

  it('maps lower and upper case J/K/Y/N and clamps cleanly at queue bounds', () => {
    expect(resolveProposalReviewShortcut({ key: 'j' }, openState({ currentIndex: 0 }))).toEqual({ type: 'step', index: 1, changed: true })
    expect(resolveProposalReviewShortcut({ key: 'J' }, openState({ currentIndex: 3 }))).toEqual({ type: 'step', index: 3, changed: false })
    expect(resolveProposalReviewShortcut({ key: 'k' }, openState({ currentIndex: 2 }))).toEqual({ type: 'step', index: 1, changed: true })
    expect(resolveProposalReviewShortcut({ key: 'K' }, openState({ currentIndex: 0 }))).toEqual({ type: 'step', index: 0, changed: false })
    expect(resolveProposalReviewShortcut({ key: 'y' }, openState({ currentIndex: 1 }))).toEqual({ type: 'keep', id: 'd-new' })
    expect(resolveProposalReviewShortcut({ key: 'Y' }, openState({ currentIndex: 1 }))).toEqual({ type: 'keep', id: 'd-new' })
    expect(resolveProposalReviewShortcut({ key: 'n' }, openState({ currentIndex: 2 }))).toEqual({ type: 'drop', id: 'd-104' })
    expect(resolveProposalReviewShortcut({ key: 'N' }, openState({ currentIndex: 2 }))).toEqual({ type: 'drop', id: 'd-104' })
    expect(resolveProposalReviewShortcut({ key: 'x' }, openState())).toBeNull()
  })

  it('ignores closed/empty queues, modifiers, busy/locked keep-drop, and editable/dialog targets', () => {
    expect(resolveProposalReviewShortcut({ key: 'j' }, openState({ open: false }))).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'j' }, openState({ rowIds: [] }))).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'j', ctrlKey: true }, openState())).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'k', metaKey: true }, openState())).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'y', altKey: true }, openState())).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'n', repeat: true }, openState())).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'j', isComposing: true }, openState())).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'j', defaultPrevented: true }, openState())).toBeNull()

    // Busy or locked items block Y/N keep-drop while preserving J/K stepping.
    expect(resolveProposalReviewShortcut({ key: 'y' }, openState({ busy: true }))).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'n' }, openState({ busy: true }))).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'j' }, openState({ busy: true }))).toEqual({ type: 'step', index: 2, changed: true })
    expect(resolveProposalReviewShortcut({ key: 'n' }, openState({ lockedIds: new Set(['d-new']) }))).toBeNull()
    expect(resolveProposalReviewShortcut({ key: 'y' }, openState({ lockedIds: new Set(['d-new']) }))).toBeNull()

    // Editable controls and modal dialogs own their keystrokes.
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    const editableChild = document.createElement('span')
    editable.appendChild(editableChild)
    for (const target of [input, textarea, select, editable, editableChild]) {
      expect(resolveProposalReviewShortcut({ key: 'j', target }, openState())).toBeNull()
      expect(resolveProposalReviewShortcut({ key: 'n', target }, openState())).toBeNull()
    }
    expect(resolveProposalReviewShortcut({ key: 'j' }, openState({ dialogOpen: true }))).toBeNull()
  })

  it('steps and keeps/drops via J/K/Y/N in the drawer, exposes hints + aria-keyshortcuts, and prevents leaking to canvas listeners', () => {
    const onShowInModel = jest.fn()
    const canvasBubbleListener = jest.fn()
    window.addEventListener('keydown', canvasBubbleListener)
    try {
      render(<AgentProposalQueueDrawer queue={queueOf([proposal])} model={model} viewer={null} selectedIds={[]} open onOpenChange={jest.fn()} onShowInModel={onShowInModel} />)

      expect(screen.getByTestId('proposal-review-shortcuts-hint')).toHaveTextContent(/J.*\/.*K.*step.*Y.*keep.*N.*drop/)
      expect(screen.getByTestId('proposal-change-prev')).toHaveAttribute('aria-keyshortcuts', 'K')
      expect(screen.getByTestId('proposal-change-next')).toHaveAttribute('aria-keyshortcuts', 'J')
      expect(screen.getByTestId('proposal-change-keep')).toHaveAttribute('aria-keyshortcuts', 'Y')
      expect(screen.getByTestId('proposal-change-drop')).toHaveAttribute('aria-keyshortcuts', 'N')

      // Lowercase and uppercase stepping.
      fireEvent.keyDown(window, { key: 'j' })
      expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 2 of 4 · added · opening')
      expect(onShowInModel).toHaveBeenLastCalledWith(['d-new'], 'D108 (added)')

      fireEvent.keyDown(window, { key: 'J', shiftKey: true })
      expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 3 of 4 · changed · opening')
      expect(onShowInModel).toHaveBeenLastCalledWith(['d-104'], 'D104 (modified)')

      // Drop and re-keep via N / Y.
      fireEvent.keyDown(window, { key: 'n' })
      expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('3 of 4 kept')
      expect(screen.getByTestId('proposal-change-d-104')).toHaveTextContent('Drop')

      fireEvent.keyDown(window, { key: 'Y', shiftKey: true })
      expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('4 of 4 kept')
      expect(screen.getByTestId('proposal-change-d-104')).toHaveTextContent('Keep')

      // Step backward with K and clamp at 0 without leaking to canvas hotkeys.
      fireEvent.keyDown(window, { key: 'k' })
      fireEvent.keyDown(window, { key: 'K', shiftKey: true })
      fireEvent.keyDown(window, { key: 'k' })
      expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 1 of 4 · added · wall')
      expect(canvasBubbleListener).not.toHaveBeenCalled()

      // Modifier shortcuts are ignored and pass through normally.
      fireEvent.keyDown(window, { key: 'j', ctrlKey: true })
      fireEvent.keyDown(window, { key: 'n', metaKey: true })
      expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 1 of 4 · added · wall')
      expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('4 of 4 kept')
      expect(canvasBubbleListener).toHaveBeenCalledTimes(2)
    } finally {
      window.removeEventListener('keydown', canvasBubbleListener)
    }
  })

  it('preserves dependency checks when dropping with N and ignores keys inside inputs, textareas, contentEditable, or closed drawer', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = []
    let planAnswer: unknown = {
      ok: true,
      plan: { ok: false, same: false, kept: ['d-new', 'd-104', 'note-old'], dropped: ['w-new'], unknown: [], missingDependencies: [{ kept: 'd-new', needs: 'w-new' }], problem: '"d-new" needs "w-new"' },
    }
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push({ url, body })
      return reply(planAnswer)
    }) as typeof fetch

    const { rerender } = render(
      <div>
        <input data-testid="outside-input" />
        <div contentEditable suppressContentEditableWarning data-testid="outside-editable" />
        <AgentProposalQueueDrawer queue={queueOf([proposal])} model={model} viewer={null} selectedIds={[]} open onOpenChange={jest.fn()} onShowInModel={jest.fn()} />
      </div>,
    )

    // Typing inside input or contentEditable must not step or drop.
    fireEvent.keyDown(screen.getByTestId('outside-input'), { key: 'j' })
    fireEvent.keyDown(screen.getByTestId('outside-input'), { key: 'n' })
    fireEvent.keyDown(screen.getByTestId('outside-editable'), { key: 'j' })
    fireEvent.keyDown(screen.getByTestId('outside-editable'), { key: 'n' })
    expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 1 of 4')
    expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('4 of 4 kept')

    // Drop wall with N -> plan check refuses because door depends on wall.
    fireEvent.keyDown(window, { key: 'n' })
    await act(async () => { fireEvent.click(screen.getByTestId('proposal-keep-apply')) })
    expect(await screen.findByTestId('proposal-keep-refused')).toHaveTextContent('D108 needs Phone room partition, which is dropped. Keep both or drop both.')

    // Step to door with J, drop with N -> check succeeds and reveals note textarea.
    fireEvent.keyDown(window, { key: 'j' })
    fireEvent.keyDown(window, { key: 'N', shiftKey: true })
    planAnswer = { ok: true, plan: { ok: true, same: false, kept: ['d-104', 'note-old'], dropped: ['w-new', 'd-new'], unknown: [], missingDependencies: [] } }
    await act(async () => { fireEvent.click(screen.getByTestId('proposal-keep-apply')) })
    const noteField = await screen.findByTestId('proposal-keep-note')

    // Typing j/k/y/n inside the note textarea must not step or change kept count.
    fireEvent.keyDown(noteField, { key: 'j' })
    fireEvent.keyDown(noteField, { key: 'k' })
    fireEvent.keyDown(noteField, { key: 'y' })
    fireEvent.keyDown(noteField, { key: 'n' })
    expect(screen.getByTestId('proposal-change-position')).toHaveTextContent('Change 2 of 4')
    expect(screen.getByTestId('proposal-kept-count')).toHaveTextContent('2 of 4 kept')

    // Closing the drawer detaches the keyboard shortcuts completely.
    rerender(
      <div>
        <input data-testid="outside-input" />
        <div contentEditable suppressContentEditableWarning data-testid="outside-editable" />
        <AgentProposalQueueDrawer queue={queueOf([proposal])} model={model} viewer={null} selectedIds={[]} open={false} onOpenChange={jest.fn()} onShowInModel={jest.fn()} />
      </div>,
    )
    const closedEvent = new KeyboardEvent('keydown', { key: 'j', cancelable: true })
    window.dispatchEvent(closedEvent)
    expect(closedEvent.defaultPrevented).toBe(false)
    expect(calls).toHaveLength(2)
  })
})
