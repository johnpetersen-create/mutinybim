/**
 * @jest-environment jsdom
 *
 * Issue #1488 (#787 §3): BranchHistoryGraph proposed merge reversal UI.
 *
 * Verifies:
 * - Selecting a merge revision on Main shows "Reverse this merge…", while selecting a
 *   non-merge revision does not.
 * - Clicking "Reverse this merge…" sends a read-only `branch_reverse_merge` preview,
 *   displays the source branch, revision, elements to remove, and later work that stays.
 * - When conflicts exist, displays them and disables confirmation.
 * - When clean, confirming sends `branch_reverse_merge` (`preview: false`, `expectMainHead`)
 *   and passes the created reversal branch to `onReversalBranchCreated`.
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  asRevision,
  type BranchRef,
  type HistoryCommitSummary,
  type ModelState,
} from '@permitzip/bim-kernel'
import type { BranchRequest, BranchReverseMergeResult, BranchServerMessage } from '@permitzip/bim-sync'
import { BranchHistoryGraph } from '../src/editor/hub/BranchHistoryGraph'
import type { BranchChannel } from '../src/editor/branches/useBranches'

const MODEL_ID = 'history-reverse-1488'
const now = '2026-12-20T12:00:00.000Z'

const lobbyBranch: BranchRef = {
  branchId: 'add-lobby',
  modelId: `${MODEL_ID}~add-lobby`,
  baseModelId: MODEL_ID,
  baseRevision: 1,
  name: 'Add lobby',
  createdBy: 'alice',
  createdAt: now,
  state: 'merged',
}

const mainCommits: readonly HistoryCommitSummary[] = [
  {
    revision: 1,
    lineageId: 'main',
    actorName: 'Alice',
    actorKind: 'human',
    committedAt: now,
    summary: 'Seed roof wall',
    commandType: 'create_wall',
    elementCount: 1,
    changedIds: ['wall-roof'],
    rebased: false,
  },
  {
    revision: 2,
    lineageId: 'main',
    actorName: 'Alice',
    actorKind: 'human',
    committedAt: now,
    summary: 'Merge "Add lobby" (1 record)',
    commandType: 'merge_branch_part',
    elementCount: 1,
    changedIds: ['wall-lobby'],
    rebased: false,
    mergedFromBranchId: 'add-lobby',
    mergedFromRevision: 2,
    mergedDiscipline: 'architecture',
  },
  {
    revision: 3,
    lineageId: 'main',
    actorName: 'Bob',
    actorKind: 'human',
    committedAt: now,
    summary: 'Updated wall-roof (roofNote)',
    commandType: 'set_parameters',
    elementCount: 1,
    changedIds: ['wall-roof'],
    rebased: false,
  },
]

const model: ModelState = {
  modelId: MODEL_ID,
  revision: asRevision(3),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
}

function makeChannel(opts: {
  readonly previewResult: BranchReverseMergeResult
  readonly createResult?: BranchReverseMergeResult
  readonly calls: BranchRequest[]
}): BranchChannel {
  return {
    branchesAvailable: () => true,
    mergeIntoAvailable: () => true,
    reverseMergeAvailable: () => true,
    branch: () => null,
    async request(msg: BranchRequest): Promise<BranchServerMessage> {
      opts.calls.push(msg)
      if (msg.type === 'branch_list') {
        return { type: 'branches', requestId: '1', branches: [lobbyBranch] }
      }
      if (msg.type === 'history_log') {
        return {
          type: 'history_log_result',
          requestId: '2',
          mainHead: 3,
          mainCommits,
          branchCommits: {},
        }
      }
      if (msg.type === 'branch_reverse_merge') {
        return msg.preview ? opts.previewResult : (opts.createResult ?? opts.previewResult)
      }
      return { type: 'request_refused', requestId: 'x', reason: 'unexpected' }
    },
  }
}

describe('BranchHistoryGraph proposed merge reversal (#1488)', () => {
  it('shows Reverse this merge only on merge commits, previews what changes and what stays, and creates reversal branch on confirm', async () => {
    const calls: BranchRequest[] = []
    const createdBranch: BranchRef = {
      branchId: 'rev-r2',
      modelId: `${MODEL_ID}~rev-r2`,
      baseModelId: MODEL_ID,
      baseRevision: 3,
      name: 'Reverse merge r2 (Add lobby)',
      createdBy: 'alice',
      createdAt: now,
      state: 'open',
    }
    const baseReply: Omit<BranchReverseMergeResult, 'status' | 'message'> = {
      type: 'branch_reverse_merge_result',
      requestId: 'r1',
      target: {
        revision: 2,
        sourceBranchId: 'add-lobby',
        sourceBranchModelId: `${MODEL_ID}~add-lobby`,
        label: 'Merge "Add lobby"',
        actorName: 'Alice',
        committedAt: now,
      },
      sourceBranchName: 'Add lobby',
      mainHead: 3,
      creates: [],
      edits: [],
      deletes: ['wall-lobby'],
      autoMergedIds: [],
      conflicts: [],
      keptLaterRevisions: [
        {
          revision: 3,
          actorName: 'Bob',
          committedAt: now,
          summary: 'Updated wall-roof (roofNote)',
          elementCount: 1,
          changedIds: ['wall-roof' as never],
        },
      ],
    }
    const channel = makeChannel({
      calls,
      previewResult: { ...baseReply, status: 'preview', message: 'Reversing merge Rev 2 would remove 1 element.' },
      createResult: {
        ...baseReply,
        status: 'created',
        branch: createdBranch,
        branchHead: 4,
        message: 'Started proposed reversal branch "Reverse merge r2 (Add lobby)".',
      },
    })
    const onReversalBranchCreated = jest.fn()

    render(
      <BranchHistoryGraph
        model={model}
        channel={channel}
        connected
        branches={[lobbyBranch]}
        currentBranch={null}
        versions={[]}
        canEdit
        onShowInModel={() => {}}
        onReversalBranchCreated={onReversalBranchCreated}
      />,
    )

    // Initially Rev 3 (non-merge commit) is selected -> no Reverse this merge button.
    await waitFor(() => expect(screen.getByTestId('graph-node-main@2')).toBeInTheDocument())
    expect(screen.queryByTestId('graph-inspect-reverse-merge')).not.toBeInTheDocument()

    // Select merge commit Rev 2 -> Reverse this merge button appears.
    fireEvent.click(screen.getByTestId('graph-node-main@2'))
    const reverseBtn = await screen.findByTestId('graph-inspect-reverse-merge')
    expect(reverseBtn).toBeEnabled()

    // Open reversal dialog -> sends preview request and displays changes + kept later work.
    fireEvent.click(reverseBtn)
    await waitFor(() => expect(screen.getByTestId('reverse-merge-changes')).toBeInTheDocument())
    expect(screen.getByTestId('reverse-merge-changes')).toHaveTextContent('wall-lobby')
    expect(screen.getByTestId('reverse-merge-kept-later')).toHaveTextContent('r3')
    expect(screen.getByTestId('reverse-merge-kept-later')).toHaveTextContent('Updated wall-roof')

    const confirmBtn = screen.getByTestId('reverse-merge-confirm')
    expect(confirmBtn).toBeEnabled()

    // Confirm creation -> sends preview: false with expectMainHead: 3 and invokes callback.
    fireEvent.click(confirmBtn)
    await waitFor(() => expect(onReversalBranchCreated).toHaveBeenCalledTimes(1))
    expect(onReversalBranchCreated).toHaveBeenCalledWith(expect.objectContaining({ status: 'created', branch: createdBranch }))

    const createCall = calls.find((c) => c.type === 'branch_reverse_merge' && c.preview === false)
    expect(createCall).toMatchObject({
      type: 'branch_reverse_merge',
      revision: 2,
      preview: false,
      expectMainHead: 3,
      name: 'Reverse merge r2 (Add lobby)',
    })
  })

  it('displays conflicts and disables confirmation when later work conflicts with reversing the merge', async () => {
    const calls: BranchRequest[] = []
    const conflictReply: BranchReverseMergeResult = {
      type: 'branch_reverse_merge_result',
      requestId: 'r2',
      status: 'conflict',
      target: {
        revision: 2,
        sourceBranchId: 'add-lobby',
        sourceBranchModelId: `${MODEL_ID}~add-lobby`,
        label: 'Merge "Add lobby"',
        actorName: 'Alice',
        committedAt: now,
      },
      sourceBranchName: 'Add lobby',
      mainHead: 3,
      creates: [],
      edits: [],
      deletes: [],
      autoMergedIds: [],
      conflicts: [
        {
          elementId: 'wall-lobby' as never,
          kind: 'deleted_on_branch',
          words: 'wall-lobby was modified on Main after Rev 2.',
        },
      ],
      keptLaterRevisions: [],
      message: 'Reversing merge Rev 2 conflicts with later changes on Main (wall-lobby).',
    }
    const channel = makeChannel({ calls, previewResult: conflictReply })

    render(
      <BranchHistoryGraph
        model={model}
        channel={channel}
        connected
        branches={[lobbyBranch]}
        currentBranch={null}
        versions={[]}
        canEdit
        onShowInModel={() => {}}
      />,
    )

    await waitFor(() => expect(screen.getByTestId('graph-node-main@2')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('graph-node-main@2'))
    fireEvent.click(await screen.findByTestId('graph-inspect-reverse-merge'))

    await waitFor(() => expect(screen.getByTestId('reverse-merge-conflicts')).toBeInTheDocument())
    expect(screen.getByTestId('reverse-merge-conflicts')).toHaveTextContent('wall-lobby')
    expect(screen.getByTestId('reverse-merge-confirm')).toBeDisabled()
  })
})
