/**
 * @jest-environment jsdom
 *
 * #1339 editor: the branch picker shows each branch's parent, the banner
 * offers "Merge into branch…" (only when the server serves it), and the merge
 * dialog picks a target branch (never Main), previews, then merges with the
 * heads the person saw.
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { asElementId, type BranchRef } from '@permitzip/bim-kernel'
import { BranchBanner } from '../src/editor/branches/BranchBanner'
import { BranchPicker, branchRevisionLabel } from '../src/editor/branches/BranchPicker'
import { MergeIntoBranchDialog, defaultMergeTarget } from '../src/editor/branches/MergeIntoBranchDialog'
import type { BranchMergeIntoReply } from '../src/editor/branches/useBranches'

const base = (over: Partial<BranchRef>): BranchRef => ({
  branchId: 'a',
  modelId: 'm~a',
  baseModelId: 'm',
  name: 'Unified set',
  state: 'open',
  baseRevision: 10,
  createdBy: 'Engineer',
  createdAt: '2026-12-14T10:00:00.000Z',
  ...over,
})
const UNIFIED = base({})
const PLUMBING = base({ branchId: 'b', modelId: 'm~b', name: 'Plumbing', baseRevision: 12, parentBranchId: 'a' })
const ELECTRICAL = base({ branchId: 'c', modelId: 'm~c', name: 'Electrical', baseRevision: 9 })

function reply(status: BranchMergeIntoReply['status'], over: Partial<BranchMergeIntoReply> = {}): BranchMergeIntoReply {
  return {
    type: 'branch_merge_into_result',
    requestId: 'r',
    status,
    source: PLUMBING,
    target: UNIFIED,
    base: { kind: 'fork', revision: 12 },
    sourceHead: 14,
    targetHead: 13, sourceStart: 'a@12', targetStart: 'main@10',
    creates: ['lvl-plumb'],
    edits: ['dc-crah-1'],
    deletes: [],
    autoMergedIds: [],
    conflicts: [],
    message: status === 'merged' ? 'Merged "Plumbing" into "Unified set" as Rev 14.' : 'Merge "Plumbing" into "Unified set" would land one revision.',
    ...over,
  }
}

describe('branch parent labels (#1339)', () => {
  it('names the parent branch, and Main for a branch of Main or an older server', () => {
    expect(branchRevisionLabel(PLUMBING, 'Unified set')).toBe('Branched from “Unified set” v12')
    expect(branchRevisionLabel(UNIFIED)).toBe('Branched from Main v10')
  })

  it('the banner says where the branch came from and shows Merge into branch… only when offered', () => {
    const onMerge = jest.fn()
    const { rerender } = render(<BranchBanner branch={PLUMBING} onBackToMain={() => {}} parentName="Unified set" onMergeIntoBranch={onMerge} onUpdateFromMain={() => {}} />)
    expect(screen.getByText(/from “Unified set” version 12/)).toBeInTheDocument()
    expect(screen.getByTestId('branch-update-from-main')).toHaveTextContent('Update from “Unified set”')
    fireEvent.click(screen.getByTestId('branch-merge-into'))
    expect(onMerge).toHaveBeenCalled()
    rerender(<BranchBanner branch={PLUMBING} onBackToMain={() => {}} />)
    expect(screen.queryByTestId('branch-merge-into')).toBeNull()
  })

  it('the picker lists each branch with its parent', async () => {
    render(<BranchPicker current={null} state={{ status: 'ready', branches: [UNIFIED, PLUMBING] }} onOpen={() => {}} onNewBranch={() => {}} onRetry={() => {}} cantStartReason={null} />)
    const trigger = screen.getByRole('button', { name: /Branch: Main/ })
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'Enter' })
    const labels = await screen.findAllByTestId('branch-parent-label')
    expect(labels.map((l) => l.textContent)).toEqual(['Branched from Main v10', 'Branched from “Unified set” v12'])
  })
})

describe('MergeIntoBranchDialog (#1339)', () => {
  it('defaults to the parent and never offers Main or the branch itself', () => {
    expect(defaultMergeTarget(PLUMBING, [UNIFIED, ELECTRICAL])).toBe('a')
    expect(defaultMergeTarget(ELECTRICAL, [PLUMBING, UNIFIED])).toBe('b')
    render(<MergeIntoBranchDialog source={PLUMBING} branches={[UNIFIED, PLUMBING, ELECTRICAL, base({ branchId: 'd', modelId: 'm~d', name: 'Old', state: 'closed' })]} onOpenChange={() => {}} onMerge={jest.fn()} />)
    const options = Array.from((screen.getByTestId('merge-into-target') as HTMLSelectElement).options).map((o) => o.textContent)
    expect(options).toEqual(['Unified set (its parent)', 'Electrical'])
    expect(options.some((o) => /main/i.test(o ?? ''))).toBe(false)
    expect(screen.getByText(/Main isn’t listed/)).toBeInTheDocument()
    expect(screen.getByTestId('merge-into-confirm')).toBeDisabled()
  })

  it('picks the parent once the branch list arrives after the dialog opened', () => {
    const { rerender } = render(<MergeIntoBranchDialog source={PLUMBING} branches={[]} onOpenChange={() => {}} onMerge={jest.fn()} />)
    expect(screen.getByTestId('merge-into-preview-button')).toBeDisabled()
    rerender(<MergeIntoBranchDialog source={PLUMBING} branches={[ELECTRICAL, UNIFIED, PLUMBING]} onOpenChange={() => {}} onMerge={jest.fn()} />)
    expect((screen.getByTestId('merge-into-target') as HTMLSelectElement).value).toBe('a')
    expect(screen.getByTestId('merge-into-preview-button')).toBeEnabled()
  })

  it('drops a delayed preview after switching sources even if both branches target the same parent', async () => {
    let finish!: (reply: BranchMergeIntoReply) => void
    const pending = new Promise<BranchMergeIntoReply>((resolve) => { finish = resolve })
    const props = { branches: [UNIFIED, PLUMBING, ELECTRICAL], onOpenChange: jest.fn(), onMerge: jest.fn(() => pending) }
    const { rerender } = render(<MergeIntoBranchDialog {...props} source={PLUMBING} />)
    fireEvent.click(screen.getByTestId('merge-into-preview-button'))
    rerender(<MergeIntoBranchDialog {...props} source={ELECTRICAL} />)
    await act(async () => {
      finish(reply('preview'))
      await pending
    })
    expect(screen.getByTestId('merge-into-confirm')).toBeDisabled()
    expect(screen.queryByTestId('merge-into-preview')).toBeNull()
    expect(screen.getByTestId('merge-into-preview-button')).toBeEnabled()
  })

  it('previews, shows counts and conflicts, and merges with the heads and starts it previewed', async () => {
    const onMerge = jest.fn(async (input: { preview: boolean }) => (input.preview ? reply('preview') : reply('merged', { revision: 14 })))
    const onMerged = jest.fn()
    const onOpenChange = jest.fn()
    render(<MergeIntoBranchDialog source={PLUMBING} branches={[UNIFIED, PLUMBING]} onOpenChange={onOpenChange} onMerge={onMerge} onMerged={onMerged} />)
    fireEvent.click(screen.getByTestId('merge-into-preview-button'))
    await waitFor(() => expect(screen.getByTestId('merge-into-preview')).toHaveTextContent('1 new'))
    expect(screen.getByTestId('merge-into-preview')).toHaveTextContent('1 changed')
    expect(screen.getByTestId('merge-into-confirm')).toHaveAccessibleName('Merge changes into “Unified set”')
    expect(screen.getByTestId('merge-into-confirm')).toHaveTextContent(/^Merge changes$/)
    expect(onMerge).toHaveBeenLastCalledWith({ source: 'b', target: 'a', preview: true })
    fireEvent.click(screen.getByTestId('merge-into-confirm'))
    await waitFor(() => expect(onMerged).toHaveBeenCalled())
    expect(onMerge).toHaveBeenLastCalledWith({ source: 'b', target: 'a', preview: false, expect: { sourceHead: 14, targetHead: 13, sourceStart: 'a@12', targetStart: 'main@10' } })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('a conflict keeps Merge disabled and lists the element; a refusal shows its words', async () => {
    const conflict = reply('conflict', { conflicts: [{ elementId: 'lvl-c' as never, words: 'Both branches renamed Level C.', kind: 'both_modified' }] })
    const onMerge = jest.fn(async () => conflict)
    const { rerender } = render(<MergeIntoBranchDialog source={PLUMBING} branches={[UNIFIED, PLUMBING]} onOpenChange={() => {}} onMerge={onMerge} />)
    fireEvent.click(screen.getByTestId('merge-into-preview-button'))
    await waitFor(() => expect(screen.getByTestId('merge-into-conflicts')).toHaveTextContent('lvl-c'))
    expect(screen.getByTestId('merge-into-confirm')).toBeDisabled()

    const refuse = jest.fn(async () => {
      throw new Error('A branch changed after this merge was previewed. Preview the merge again, then approve what it shows.')
    })
    rerender(<MergeIntoBranchDialog source={PLUMBING} branches={[UNIFIED, PLUMBING]} onOpenChange={() => {}} onMerge={refuse} />)
    fireEvent.click(screen.getByTestId('merge-into-preview-button'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Preview the merge again'))
  })

  it('lists every record the source deleted that the target still has, also when nothing would merge', async () => {
    const notDeleted = Array.from({ length: 7 }, (_, i) => ({ elementId: asElementId(`s-10${i}`), name: `Office ${i}` }))
    const seen = reply('up_to_date', { creates: [], edits: [], notDeleted, message: '"Plumbing" deleted 7 records that "Unified set" still has.' })
    render(<MergeIntoBranchDialog source={PLUMBING} branches={[UNIFIED, PLUMBING]} onOpenChange={() => {}} onMerge={jest.fn(async () => seen)} />)
    fireEvent.click(screen.getByTestId('merge-into-preview-button'))
    expect(await screen.findByTestId('merge-into-not-deleted')).toHaveTextContent('Office 6 s-106')
    expect(within(screen.getByTestId('merge-into-not-deleted')).getAllByRole('listitem')).toHaveLength(7)
    expect(screen.getByTestId('merge-into-preview')).toHaveTextContent('7 not removed')
    expect(screen.getByTestId('merge-into-confirm')).toBeDisabled()
  })
})
