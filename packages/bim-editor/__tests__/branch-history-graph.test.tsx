/**
 * @jest-environment jsdom
 *
 * Regression tests for History Graph branch commits and Project Hub header lineage pill (#675):
 * - Header lineage badge shows the active branch name and live branch revision instead of hardcoded "main".
 * - Commits saved on an open branch (`<baseModelId>~<branchId>`) are loaded and rendered on the branch lane
 *   with accurate `+ahead` counts (never stuck on "(no edits yet)" / "+0").
 * - When the active branch's live revision increases (e.g. a commit from an agent or another client),
 *   BranchHistoryGraph automatically re-fetches history_log and displays the new commit node and `+ahead` count.
 * - BranchService on a branch returns the active branch's own commits even without `historyOfBranch`.
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  asRevision,
  planCommit,
  withUpgradePolicy,
  type BranchRef,
  type Changeset,
  type Command,
  type ModelState,
} from '@permitzip/bim-kernel'
import {
  BranchService,
  InMemoryBranchHost,
  InMemoryBranchRegistry,
  InMemoryCommitStore,
  branchHistory,
  storeHistory,
  type BranchRequest,
  type Sequencer,
} from '@permitzip/bim-sync'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { BranchHistoryGraph, historyGraphEdgePath } from '../src/editor/hub/BranchHistoryGraph'
import { ProjectHubSurface } from '../src/editor/hub/ProjectHubSurface'
import type { BranchChannel } from '../src/editor/branches/useBranches'

const MODEL_ID = 'history-graph-test'
const now = () => '2026-12-07T12:00:00.000Z'

function initialModel(): ModelState {
  return {
    modelId: MODEL_ID,
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  }
}

async function commitOnHost(
  sequencer: Sequencer,
  command: Command,
  key: string,
  actor: { id: string; name: string; kind: 'human' | 'agent' } = { id: 'agent-1', name: 'Design Agent', kind: 'agent' },
): Promise<ModelState> {
  const cur = await sequencer.head()
  const res = await withUpgradePolicy(
    () => true,
    () => sequencer.submit({ idempotencyKey: key, baseRevision: cur.revision, actor, command }),
  )
  if (res.status !== 'committed') {
    throw new Error(`Commit failed: ${JSON.stringify(res)}`)
  }
  return sequencer.head()
}

describe('ProjectHubSurface lineage pill & BranchHistoryGraph live branch commits (#675)', () => {
  it('renders the active branch name and live revision in the ProjectHubSurface header lineage badge', async () => {
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    const branch: BranchRef = {
      branchId: 'opt-b',
      modelId: `${MODEL_ID}~opt-b`,
      baseModelId: MODEL_ID,
      baseRevision: 2,
      name: 'Option B Layout',
      createdBy: 'editor',
      createdAt: now(),
      state: 'open',
    }
    const mainModel: ModelState = { ...initialModel(), revision: asRevision(2) }
    const branchModel: ModelState = { ...initialModel(), modelId: branch.modelId, revision: asRevision(5) }
    const noop = () => {}

    const { rerender } = render(
      <EditorHostProvider host={host}>
        <ProjectHubSurface
          projectId="proj-1"
          projectName="Demo Building"
          model={mainModel}
          section="versions"
          onSectionChange={noop}
          canEdit={true}
          blockedReason=""
          submit={() => null}
          selectedIds={[]}
          onShowInModel={noop}
          onOpenSheet={noop}
          onOpenView={noop}
          onOpenDialog={noop}
          branchChannel={null}
          connected={false}
          branches={[branch]}
          currentBranch={null}
          versions={[]}
        />
      </EditorHostProvider>,
    )

    expect(screen.getByTestId('hub-lineage-badge')).toHaveTextContent('lineage: main · rev 2')

    rerender(
      <EditorHostProvider host={host}>
        <ProjectHubSurface
          projectId="proj-1"
          projectName="Demo Building"
          model={branchModel}
          section="versions"
          onSectionChange={noop}
          canEdit={true}
          blockedReason=""
          submit={() => null}
          selectedIds={[]}
          onShowInModel={noop}
          onOpenSheet={noop}
          onOpenView={noop}
          onOpenDialog={noop}
          branchChannel={null}
          connected={false}
          branches={[branch]}
          currentBranch={branch}
          versions={[]}
        />
      </EditorHostProvider>,
    )

    expect(screen.getByTestId('hub-lineage-badge')).toHaveTextContent('lineage: Option B Layout · rev 5')
  })

  it('loads branch commits on an open branch and refreshes live when the branch revision increases', async () => {
    const branchHost = await InMemoryBranchHost.start(initialModel())
    await commitOnHost(
      branchHost.main.sequencer,
      { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
      'main-1',
      { id: 'u1', name: 'Architect', kind: 'human' },
    )
    const mainHead = await commitOnHost(
      branchHost.main.sequencer,
      { type: 'create_element', elementId: 'w-base', kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } } },
      'main-2',
      { id: 'u1', name: 'Architect', kind: 'human' },
    )

    const branch = await branchHost.registry.create({
      baseModelId: MODEL_ID,
      name: 'Agent Exploration',
      baseRevision: mainHead.revision,
      createdBy: 'u1',
    })
    const openedBranch = await branchHost.open(branch.modelId)
    expect(openedBranch).not.toBeNull()
    if (!openedBranch) return

    // First commit on the branch
    const branchRev1 = await commitOnHost(
      openedBranch.sequencer,
      {
        type: 'create_element',
        elementId: 'w-opt-1',
        kind: 'wall',
        levelId: 'L1',
        placement: { kind: 'line', start: { x: 0, y: 3000 }, end: { x: 5000, y: 3000 } },
      },
      'branch-1',
    )

    // Wire a BranchChannel directly to the branch hub's BranchService via InMemoryBranchHost
    const branchService = new BranchService({
      modelId: branch.modelId,
      registry: branchHost.registry,
      history: (await branchHost.line(branch.branchId)).history,
      main: storeHistory(branchHost.main.store),
      historyOfBranch: async (branchId) => {
        const ref = await branchHost.registry.get(`${MODEL_ID}~${branchId}`)
        if (!ref) return null
        const line = await branchHost.line(branchId)
        return { history: line.history, branch: ref }
      },
      branch,
      head: () => openedBranch.sequencer.head(),
    })

    const request = jest.fn((msg: BranchRequest) =>
      branchService.handle({ ...msg, requestId: `req-${Math.random()}` }, { actorId: 'u1', canWrite: true }),
    )
    const channel: BranchChannel = {
      request,
      branchesAvailable: () => true,
      branch: () => branch,
    }

    const { rerender } = render(
      <BranchHistoryGraph
        model={branchRev1}
        channel={channel}
        connected={true}
        branches={[branch]}
        currentBranch={branch}
        versions={[]}
        canEdit={true}
        onShowInModel={() => {}}
      />,
    )

    // First commit on branch renders on the branch lane with +1 ahead (never "(no edits yet)" / "+0")
    await waitFor(() => {
      expect(screen.getByTestId(`graph-node-${branch.branchId}@${branchRev1.revision}`)).toBeInTheDocument()
    })
    expect(screen.queryByText(/no edits yet/i)).toBeNull()
    expect(screen.getByTestId(`graph-lane-${branch.branchId}`)).toHaveTextContent('+1')
    expect(screen.getByTestId('graph-active-branch-badge')).toHaveTextContent(`Agent Exploration @ Rev ${branchRev1.revision}`)

    // Simulate a second commit landing on the active branch (e.g., from an agent or another client)
    const branchRev2 = await commitOnHost(
      openedBranch.sequencer,
      {
        type: 'create_level',
        levelId: 'L2',
        name: 'Level 2',
        elevationMm: 3600,
      },
      'branch-2',
    )

    rerender(
      <BranchHistoryGraph
        model={branchRev2}
        channel={channel}
        connected={true}
        branches={[branch]}
        currentBranch={branch}
        versions={[]}
        canEdit={true}
        onShowInModel={() => {}}
      />,
    )

    // History Graph auto-refreshes when model.revision increases, showing the new commit node and +2 ahead
    await waitFor(() => {
      expect(screen.getByTestId(`graph-node-${branch.branchId}@${branchRev2.revision}`)).toBeInTheDocument()
    })
    expect(screen.getByTestId(`graph-lane-${branch.branchId}`)).toHaveTextContent('+2')
    expect(screen.getByTestId('graph-active-branch-badge')).toHaveTextContent(`Agent Exploration @ Rev ${branchRev2.revision}`)
  })

  it('BranchService history_log returns active branch commits even when historyOfBranch is not configured', async () => {
    let mainModel = initialModel()
    const mainChanges: Changeset[] = []
    const stepMain = (cmd: Command, key: string) => {
      const d = withUpgradePolicy(() => true, () =>
        planCommit(mainModel, [], { idempotencyKey: key, baseRevision: mainModel.revision, actor: { id: 'u1', name: 'Human', kind: 'human' }, command: cmd }, now),
      )
      if (!d.ok) throw new Error(d.error.message)
      mainModel = d.model
      mainChanges.push(d.changeset)
    }
    stepMain({ type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 }, 'm1')

    const registry = new InMemoryBranchRegistry(now)
    const branch = await registry.create({ baseModelId: MODEL_ID, name: 'Solo Branch', baseRevision: mainModel.revision, createdBy: 'u1' })
    let branchModel: ModelState = { ...mainModel, modelId: branch.modelId }
    const branchChanges: Changeset[] = []
    const dBranch = withUpgradePolicy(() => true, () =>
      planCommit(
        branchModel,
        [],
        {
          idempotencyKey: 'b1',
          baseRevision: branchModel.revision,
          actor: { id: 'agent-1', name: 'Agent', kind: 'agent' },
          command: { type: 'create_level', levelId: 'L2', name: 'Level 2', elevationMm: 3600 },
        },
        now,
      ),
    )
    if (!dBranch.ok) throw new Error(dBranch.error.message)
    branchModel = dBranch.model
    branchChanges.push(dBranch.changeset)

    const mainStore = new InMemoryCommitStore(mainModel, mainChanges)
    const branchStore = new InMemoryCommitStore(branchModel, branchChanges)
    const mainHist = storeHistory(mainStore)

    // Note: intentionally NO historyOfBranch callback passed!
    const service = new BranchService({
      modelId: branch.modelId,
      registry,
      history: branchHistory(branch, branchStore, mainHist),
      main: mainHist,
      branch,
    })

    const res = await service.handle({ type: 'history_log', requestId: 'r1', includeBranches: true }, { actorId: 'u1', canWrite: true })
    expect(res.type).toBe('history_log_result')
    if (res.type !== 'history_log_result') return
    expect(res.branchCommits[branch.branchId]).toHaveLength(1)
    expect(res.branchCommits[branch.branchId]![0]!.revision).toBe(2)
  })

  it('historyGraphEdgePath curves off Main within one row instead of hugging Main across many rows', () => {
    // Same lane -> straight vertical line
    expect(historyGraphEdgePath(16, 462, 16, 22)).toBe('M 16 462 L 16 22')
    // Long fork (10 rows up): bends from x=16 to x=38 within 1 row (44px) then straight vertical along x=38
    expect(historyGraphEdgePath(16, 462, 38, 22)).toBe('M 16 462 C 16 440, 38 440, 38 418 L 38 22')
    // Short 1-row fork: single smooth S-curve with no extra line segment
    expect(historyGraphEdgePath(16, 66, 38, 22)).toBe('M 16 66 C 16 44, 38 44, 38 22')
  })

  it('BranchHistoryGraph inspector shows Rebase from Main and Merge into Main buttons for a behind active branch and shows rebased badge', async () => {
    const branch: BranchRef = {
      branchId: 'br-4d',
      modelId: `${MODEL_ID}~br-4d`,
      baseModelId: MODEL_ID,
      name: 'Schedule 4D',
      state: 'open',
      baseRevision: 10,
      createdBy: 'Engineer',
      createdAt: '2026-12-08T10:00:00.000Z',
    }
    const model = { ...initialModel(), modelId: branch.modelId, revision: asRevision(11) }
    const sent: unknown[] = []
    const onProposeMerge = jest.fn()
    const channel: BranchChannel = {
      branchesAvailable: () => true,
      branch: () => branch,
      request: async (msg) => {
        sent.push(msg)
        if (msg.type === 'branch_list') {
          return { type: 'branches', requestId: 'r', branches: [branch] }
        }
        if (msg.type === 'branch_rebase') {
          return {
            type: 'branch_rebase_result',
            requestId: 'r',
            status: 'rebased',
            branch: { ...branch, baseRevision: 15 },
            previousBaseRevision: 10,
            baseRevision: 15,
            branchHead: 16,
            mainHead: 15,
            autoMergedIds: [],
            conflicts: [],
            message: 'Rebased onto Main Rev 15',
          }
        }
        return {
          type: 'history_log_result',
          requestId: 'r',
          mainHead: 15,
          mainCommits: [
            {
              revision: 15,
              lineageId: 'main',
              actorName: 'Lead',
              actorKind: 'human',
              committedAt: '2026-12-08T11:00:00.000Z',
              summary: 'Main update',
              commandType: 'batch_edits',
              elementCount: 2,
              changedIds: ['w-1'],
              rebased: false,
            },
          ],
          branchCommits: {
            'br-4d': [
              {
                revision: 11,
                lineageId: 'br-4d',
                actorName: 'Engineer',
                actorKind: 'human',
                committedAt: '2026-12-08T10:30:00.000Z',
                summary: 'Rebased branch commit',
                commandType: 'merge_branch_part',
                elementCount: 3,
                changedIds: ['w-2'],
                rebased: true,
              },
            ],
          },
        }
      },
    }

    render(
      <BranchHistoryGraph
        model={model}
        channel={channel}
        connected={true}
        branches={[branch]}
        currentBranch={branch}
        versions={[]}
        canEdit={true}
        onProposeMerge={onProposeMerge}
        onShowInModel={() => {}}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('graph-inspect-rebase')).toBeInTheDocument()
    })
    expect(screen.getByTestId('graph-inspect-rebase')).toHaveTextContent('Rebase from Main (-5 behind)')
    expect(screen.getByTestId('graph-inspect-merge')).toHaveTextContent('Merge into Main')
    expect(screen.getByTestId('graph-rebased-badge-br-4d@11')).toHaveTextContent('rebased')

    fireEvent.click(screen.getByTestId('graph-inspect-merge'))
    expect(onProposeMerge).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('graph-inspect-rebase'))
    await waitFor(() => {
      expect(sent.some((m) => (m as { type?: string }).type === 'branch_rebase')).toBe(true)
    })
  })
})
