import { fireEvent, render, screen, within } from '@testing-library/react'
import { DEFAULT_COORDINATION_POLICY, type CoordinationDependency } from '@permitzip/bim-kernel'
import { CoordinationDrawer } from '../src/editor/branches/CoordinationDrawer'

const dependency = (id: string, over: Partial<CoordinationDependency>): CoordinationDependency => ({
  id, seq: 1, branchId: 'frame', branchName: 'Frame', owner: { accountId: 'sam', displayName: 'Sam' }, source: 'declared',
  target: { elementId: id }, assumption: 'Beams', status: 'active', createdAt: '', updatedAt: '', ...over,
})

it('says when a dependency could not be checked, and what differs on which branch', () => {
  render(<CoordinationDrawer canEdit={false} busyId={null} onRefresh={() => {}} onClose={() => {}} onAcknowledge={async () => {}} onDecideProposal={async () => {}}
    state={{ status: 'ready', data: { policy: DEFAULT_COORDINATION_POLICY, cursorSeq: 0, latestSeq: 0, assignments: [], notices: [], proposals: [], decisions: [], dependencies: [
      dependency('held', {}),
      dependency('unread', { unchecked: true }),
      dependency('moved', { status: 'stale', unchecked: true, differences: [{ sourceBranchId: 'air', sourceBranchName: 'Air', changes: [{ field: 'values.weight', previous: 10800, current: 12200 }] }] }),
    ] } }} />)
  fireEvent.click(screen.getByRole('tab', { name: /notices/i }))
  const [held, unread, moved] = screen.getAllByTestId('coordination-dependency-card')
  expect(within(held!).getByText('active')).toBeTruthy()
  expect(within(held!).queryByText('unchecked')).toBeNull()
  expect(within(unread!).queryByText('active')).toBeNull()
  expect(within(unread!).getByText('unchecked')).toBeTruthy()
  expect(within(moved!).getByText('stale')).toBeTruthy()
  expect(within(moved!).getByText('unchecked')).toBeTruthy()
  expect(within(moved!).getByText('Air: weight: 10800 → 12200')).toBeTruthy()
})
