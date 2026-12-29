import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { asElementId, asRevision, type ModelState, type PartInstance } from '@permitzip/bim-kernel'
import { PublishedModelReviewPanel, publishedProposal } from '../src/editor/proposals/PublishedModelReview'
import type { PublishedModelReview } from '../src/editor/proposals/published-comparison'
jest.mock('../src/editor/branches/diff-solids', () => ({
  ...jest.requireActual('../src/editor/branches/diff-solids'), buildDiffSolids: () => ({ before: [], after: [], geometricCount: 0 }),
}))
jest.mock('../src/editor/branches/SheetDiffViewer', () => ({ SheetDiffViewer: () => null }))
const before: PartInstance = { id: asElementId('unit'), kind: 'part', typeId: asElementId('type'), levelId: asElementId('L1'), position: { x: 1, y: 2 },
  offsetMm: 0, rotationDeg: 0, mark: 'Unit A', values: { serves: 'Existing room', capacity: 123 }, version: 0, authoredRev: {} }
const model = { modelId: 'public-model', revision: 7, elements: { unit: before,
  type: { id: 'type', kind: 'part_type', version: 0, authoredRev: {}, name: 'Equipment', parameters: {} },
  L1: { id: 'L1', kind: 'level', version: 0, authoredRev: {}, name: 'Ground', elevationMm: 0 } }, connections: [], settings: {} } as unknown as ModelState
const review: PublishedModelReview = { modelId: model.modelId, branchId: null, revision: 7,
  comparison: { title: 'Equipment option', summary: 'Inspect access before choosing.', changes: [{ id: 'unit', label: 'Cooling unit A',
    rationale: 'Serves the adjoining room.', after: { ...before, values: { serves: 'Adjoining room' } } }] } }

test('comparison retains only current authorized context and requires its exact revision and type dependencies', () => {
  const proposal = publishedProposal(model, review)!
  expect(proposal.beforeElements.unit).toEqual(before)
  expect(publishedProposal({ ...model, elements: { ...model.elements, unit: { ...before, deleted: true } } } as unknown as ModelState, review)).toBeNull()
  expect((proposal.afterElements.unit as PartInstance).values).toEqual({ serves: 'Adjoining room', capacity: 123 })
  expect(proposal.diff.modified[0]?.label).toBe('Cooling unit A')
  expect(publishedProposal({ ...model, revision: asRevision(8) }, review)).toBeNull()
  expect(publishedProposal({ ...model, modelId: 'private-model' }, review)).toBeNull()
  expect(publishedProposal({ ...model, modelId: 'public-model~west' }, { ...review, branchId: 'west' })).not.toBeNull()
  expect(publishedProposal(model, { ...review, branchId: 'west' })).toBeNull()
  expect(publishedProposal({ ...model, elements: { ...model.elements, type: undefined } } as unknown as ModelState, review)).toBeNull()
})

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

test('read-only native review exposes context controls but no apply/rebase/return dispatch, then clears on copy loss', () => {
  const close = jest.fn(), show = jest.fn(), fetch = jest.fn().mockRejectedValue(Error('Must not call dev API'))
  globalThis.fetch = fetch
  const props = { review, model, connected: true, branchId: null, onClose: close, viewer: null, selectedIds: [], onShowInModel: show }
  const { rerender } = render(<PublishedModelReviewPanel {...props} />)
  expect(screen.getByRole('list', { name: 'Published changes' })).toHaveTextContent('Serves the adjoining room.')
  expect(screen.queryByRole('button', { name: /Approve|Return|Decline|Rebase/i })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Open in model' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cooling unit A' }))
  expect(show.mock.calls).toEqual([[['unit']], [['unit']], [['unit']]])
  fireEvent.click(screen.getByRole('button', { name: 'After' }))
  expect(fetch).not.toHaveBeenCalled()
  rerender(<PublishedModelReviewPanel {...props} branchId="another-copy" />)
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(close).toHaveBeenCalled()
})

test('opening and reopening a received comparison fits both the existing part and the proposed addition', async () => {
  const received: PublishedModelReview = { ...review, comparison: { ...review.comparison, changes: [
    ...review.comparison.changes,
    { id: 'standby', label: 'Standby unit', rationale: 'Provide backup cooling.',
      after: { kind: 'part', typeId: 'type', levelId: 'L1', mark: 'Unit B', values: {}, position: { x: 12000, y: 2 },
        offsetMm: 0, rotationDeg: 0, partition: { level: 'L1', zone: '*', discipline: 'mechanical' } } },
  ] } }
  const viewer = { frameElements: jest.fn().mockResolvedValue(true), frameRedlineComparison: jest.fn().mockResolvedValue(true),
    setRedlineComparison: jest.fn(), setRedlineComparisonSide: jest.fn(), setHighlight: jest.fn(), setFocusIsolation: jest.fn() }
  const props = { review: received, model, connected: true, branchId: null, onClose: jest.fn(), selectedIds: [], onShowInModel: jest.fn() }
  const { rerender } = render(<PublishedModelReviewPanel {...props} viewer={null} />)
  rerender(<PublishedModelReviewPanel {...props} viewer={viewer} />)
  await waitFor(() => expect(viewer.frameRedlineComparison).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button', { name: 'Open in model' }))
  expect(viewer.frameRedlineComparison).toHaveBeenCalledTimes(2)
  for (const [ids] of viewer.frameRedlineComparison.mock.calls) expect([...ids].sort()).toEqual(['standby', 'unit'])
  fireEvent.click(screen.getByRole('button', { name: 'Standby unit' }))
  expect(viewer.frameRedlineComparison).toHaveBeenLastCalledWith(['standby'])
  expect(viewer.frameElements).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Cooling unit A' }))
  expect(viewer.frameElements).toHaveBeenCalledWith(['unit'], true)
  expect(viewer.frameRedlineComparison).toHaveBeenCalledTimes(3)

  // A supplied record that already matches this model has no redline solid.
  const unchanged = { ...received.comparison.changes[0]!, after: before }
  const comparison = { ...received.comparison, changes: [unchanged, received.comparison.changes[1]!] }
  rerender(<PublishedModelReviewPanel {...props} review={{ ...received, comparison }} viewer={viewer} />)
  await waitFor(() => expect(viewer.frameRedlineComparison).toHaveBeenCalledTimes(4))
  expect(viewer.frameRedlineComparison).toHaveBeenLastCalledWith(['standby'])
  rerender(<PublishedModelReviewPanel {...props} review={{ ...received, comparison, publicationPreview: true }} viewer={viewer} />)
  await waitFor(() => expect(viewer.frameRedlineComparison).toHaveBeenLastCalledWith(['unit', 'standby']))
})

test('a seller must have a framed native preview before returning to separate confirmation', async () => {
  const back = jest.fn()
  const props = { review: { ...review, publicationPreview: true }, model, connected: true, branchId: null,
    onClose: jest.fn(), onDetails: back, detailsLabel: 'Return to publication', selectedIds: [], onShowInModel: jest.fn() }
  const { rerender } = render(<PublishedModelReviewPanel {...props} viewer={null} />)
  expect(screen.getByRole('complementary')).toHaveAccessibleName('Publication preview comparison')
  expect(screen.getByText(/Not yet published/)).toBeVisible()
  expect(screen.getByRole('list', { name: 'Selected changes' })).toHaveTextContent('Cooling unit A')
  expect(screen.queryByRole('button', { name: /Approve|Publish review|Decline|Rebase/i })).toBeNull()
  const button = () => screen.getByRole('button', { name: 'Return to publication' })
  expect(button()).toBeDisabled()
  const viewer = { frameElements: jest.fn(), frameRedlineComparison: jest.fn().mockResolvedValue(false),
    setRedlineComparison: jest.fn(), setRedlineComparisonSide: jest.fn(), setHighlight: jest.fn(), setFocusIsolation: jest.fn() }
  rerender(<PublishedModelReviewPanel {...props} viewer={viewer} />)
  await waitFor(() => expect(viewer.frameRedlineComparison).toHaveBeenCalledWith(['unit']))
  expect(button()).toBeDisabled()
  expect(back).not.toHaveBeenCalled()
  const ready = { ...viewer, frameRedlineComparison: jest.fn().mockResolvedValue(true) }
  rerender(<PublishedModelReviewPanel {...props} viewer={ready} />)
  await waitFor(() => expect(button()).toBeEnabled())
  fireEvent.click(button())
  expect(back).toHaveBeenCalledTimes(1)
  rerender(<PublishedModelReviewPanel {...props} viewer={null} />)
  expect(button()).toBeDisabled()
})
