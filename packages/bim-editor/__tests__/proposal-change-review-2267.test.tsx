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
