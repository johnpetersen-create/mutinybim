import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
jest.mock('../src/editor/contributions/first-party', () => ({ FIRST_PARTY_CONTRIBUTIONS: [] }))
import type { BranchRef, ScheduleDefinitionV2 } from '@permitzip/bim-kernel'
import type { RowSet } from '@permitzip/bim-kernel/schedules'
import type { ScheduleConnection as GridScheduleConnection, ScheduleEvent as GridScheduleEvent } from '@permitzip/bim-schedules-ui'
import { commit, levelRecord, modelOf, openingRecord, wallRecord } from '../../bim-kernel/__tests__/q7-fixtures'
import { branchRevisionLabel } from '../src/editor/branches/BranchPicker'
import { SelectionScheduleAction } from '../src/editor/BuildingModelSurface'
import { ModelStore } from '../src/editor/model-store'
import { AddonComponent } from '../src/editor/contributions/AddonComponent'
import { isStaleChunkError, setReloadPageHandlerForTest } from '../src/editor/contributions/chunk-error'
import { HostedWorkflow, useAddonWorkflows, workflowWaitReason } from '../src/editor/contributions/host-slots'
import { registerAddonContributions, resetContributionLoadsForTest } from '../src/editor/contributions/registry'
import { componentContribution, RAIL_SECTION, WORKFLOW_HOST } from '../src/editor/contributions/slots'
import type { ComponentContribution, RailSectionProps, WorkflowHostProps, WorkflowServices } from '../src/editor/contributions/types'
import { createLocalScheduleConnection, sanitizeRowSet, wrapGridConnectionWithFallback } from '../src/editor/schedules/local-schedule-connection'
import { KernelCellPlanner } from '../src/editor/schedules/schedule-planner'

describe('wave3 stale-deploy chunk error detection & collapsed reload UX (65026e77)', () => {
  afterEach(() => {
    setReloadPageHandlerForTest(null)
    resetContributionLoadsForTest()
    jest.restoreAllMocks()
  })

  it('classifies stale-deploy chunk errors and excludes transient network failures', () => {
    const chunkErr = Object.assign(new Error('Loading chunk 42 failed.'), { name: 'ChunkLoadError' })
    expect(isStaleChunkError(chunkErr)).toBe(true)
    expect(isStaleChunkError(new Error('Cannot read module: module factory is not available'))).toBe(true)
    expect(isStaleChunkError('Loading chunk _next/static/chunks/123.js failed')).toBe(true)
    expect(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://app.example.com/assets/trade.js'))).toBe(true)
    expect(isStaleChunkError(new Error('Importing a module script failed.'))).toBe(true)
    expect(isStaleChunkError(new Error('wrapper', { cause: chunkErr }))).toBe(true)

    expect(isStaleChunkError(new Error('NetworkError when attempting to fetch resource'))).toBe(false)
    expect(isStaleChunkError('HTTP 503 Service Unavailable')).toBe(false)
    expect(isStaleChunkError(null)).toBe(false)
    expect(isStaleChunkError(undefined)).toBe(false)
  })

  it('collapses 4 failing stale-chunk trade hosts into ONE App updated — Reload page banner', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const reloadSpy = jest.fn()
    setReloadPageHandlerForTest(reloadSpy)

    const testAddons = ['test-mech', 'test-elec', 'test-plumb', 'test-arch']
    const staleMessages = [
      'Loading chunk 101 failed',
      'module factory is not available',
      'Failed to fetch dynamically imported module',
      'ChunkLoadError: Loading CSS chunk 202 failed',
    ]

    const cleanups = testAddons.map((addon, idx) =>
      registerAddonContributions({
        ribbon: [],
        components: [
          componentContribution({
            slot: WORKFLOW_HOST,
            addon,
            id: `${addon}-workflow-host`,
            label: `${addon} tools`,
            load: () => Promise.reject(new Error(staleMessages[idx])),
          }),
        ],
      }),
    )

    const availability = { active: new Set(testAddons), notLoaded: new Map<string, string>() }
    const dummyServices = {} as unknown as WorkflowServices

    function Harness() {
      const wf = useAddonWorkflows(dummyServices, availability)
      return (
        <div>
          {wf.overlays}
          <div data-testid="wait-reason">
            {'waiting' in (wf.ribbonInputs['test-mech'] ?? {}) ? (wf.ribbonInputs['test-mech'] as { waiting: string }).waiting : ''}
          </div>
        </div>
      )
    }

    try {
      await act(async () => {
        render(<Harness />)
        await new Promise((r) => setTimeout(r, 0))
      })

      expect(screen.getAllByTestId('addon-stale-chunk-banner')).toHaveLength(1)
      expect(screen.getByTestId('addon-stale-chunk-banner')).toHaveTextContent('App updated')
      expect(screen.queryByTestId('addon-error-test-mech-workflow-host')).not.toBeInTheDocument()
      expect(screen.queryByTestId('addon-error-test-elec-workflow-host')).not.toBeInTheDocument()
      expect(screen.queryByTestId('addon-error-test-plumb-workflow-host')).not.toBeInTheDocument()
      expect(screen.queryByTestId('addon-error-test-arch-workflow-host')).not.toBeInTheDocument()
      expect(screen.getByTestId('wait-reason')).toHaveTextContent('App updated — reload the page')

      fireEvent.click(screen.getByTestId('addon-stale-chunk-reload'))
      expect(reloadSpy).toHaveBeenCalledTimes(1)
    } finally {
      for (const undo of cleanups) undo()
    }
  })

  it('keeps Retry for transient network errors while showing Reload page for stale chunks', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const reloadSpy = jest.fn()
    setReloadPageHandlerForTest(reloadSpy)

    const transientHost: ComponentContribution<WorkflowHostProps> = {
      slot: WORKFLOW_HOST,
      addon: 'test-transient',
      id: 'transient-host',
      label: 'Transient tools',
      load: () => Promise.reject(new Error('Network timeout')),
    }

    const stalePanel: ComponentContribution<RailSectionProps> = {
      slot: RAIL_SECTION,
      addon: 'test-stale-panel',
      id: 'stale-panel',
      label: 'Stale panel',
      load: () => Promise.reject(new Error('Failed to fetch dynamically imported module')),
    }

    await act(async () => {
      render(
        <div>
          <HostedWorkflow contribution={transientHost} props={{} as WorkflowHostProps} />
          <AddonComponent contribution={stalePanel} props={{} as RailSectionProps} />
        </div>,
      )
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(screen.getByTestId('addon-retry-transient-host')).toHaveTextContent('Retry')
    expect(screen.getByTestId('addon-stale-chunk-stale-panel')).toHaveTextContent('App updated')
    fireEvent.click(screen.getByTestId('addon-reload-stale-panel'))
    expect(reloadSpy).toHaveBeenCalledTimes(1)

    expect(workflowWaitReason('duct', { status: 'error', message: 'Network timeout' })).toContain('Press Retry')
    expect(workflowWaitReason('duct', { status: 'error', message: 'Loading chunk 9 failed', staleChunk: true })).toContain('reload the page')
  })
})

describe('wave3 itemize:false groups:[] scheduleV2 resilience (333b31a8)', () => {
  const viewId = 'door-summary-v2'
  const summaryDef: ScheduleDefinitionV2 = {
    name: 'Door Summary',
    source: { kind: 'classes', classes: ['arch.door'], includeSubclasses: false },
    columns: [
      { id: 'width', kind: 'field', path: 'width', heading: 'WIDTH' },
      { id: 'height', kind: 'field', path: 'height', heading: 'HEIGHT' },
    ],
    filters: [],
    sort: [],
    groups: [],
    grandTotals: false,
    itemize: false,
    presentation: { kind: 'list' },
    display: { textSizeMm: 2.5, emptyText: 'NONE' },
  }

  function summaryModel() {
    const base = modelOf([
      levelRecord(),
      wallRecord('host-wall', { x: 0, y: 0 }, { x: 6000, y: 0 }),
      openingRecord('door-a', 'host-wall', 'door', 900, 2100, 1000),
      openingRecord('door-b', 'host-wall', 'door', 900, 2100, 3500),
    ], 'wave3-schedule-summary')
    return commit(base, {
      type: 'create_view',
      viewId,
      name: summaryDef.name,
      viewType: 'schedule',
      props: { scheduleV2: summaryDef },
    })
  }

  it('evaluates itemize:false groups:[] scheduleV2 locally with combined row count and falls back when live sync closes', () => {
    const model = summaryModel()
    const actor = { id: 'u1', name: 'Engineer', color: '#2563eb' }
    const local = createLocalScheduleConnection({
      actor,
      getModel: () => model,
      planner: new KernelCellPlanner({ model: () => model }),
      submit: () => null,
      onUndo: () => {},
      onRedo: () => {},
    })

    const failingLive: GridScheduleConnection = {
      actor,
      open(_target, listener) {
        listener({ type: 'closed', reason: 'closed', message: 'Server evaluator closed' })
        return {
          close: () => {},
          requestWindow: () => {},
          preview: () => Promise.resolve({ typeScope: [], refusals: [] }),
          edit: () => Promise.resolve({ ok: false, message: 'closed' }),
          setEditingCell: () => {},
          explain: () => Promise.resolve(null),
          undo: () => {},
          redo: () => {},
        }
      },
    }

    const wrapped = wrapGridConnectionWithFallback(failingLive, local)
    const events: GridScheduleEvent[] = []
    const sub = wrapped.open({ viewId }, (ev) => events.push(ev))

    const rowsEvent = events.find((e): e is Extract<GridScheduleEvent, { type: 'rows' }> => e.type === 'rows')
    expect(rowsEvent).toBeDefined()
    expect(rowsEvent?.rows.rowCount).toBe(1)
    expect(rowsEvent?.rows.rowKeys[0]).toBe('combined:door-a')
    expect(rowsEvent?.rows.rowElementIds?.[0]).toEqual(['door-a', 'door-b'])
    const countCol = rowsEvent?.rows.values.get('count')
    expect(countCol?.type).toBe('quantity')
    if (countCol?.type === 'quantity') expect(countCol.values[0]).toBe(2)

    sub.close()
    local.dispose()
  })

  function selectedDoor() {
    const model = summaryModel()
    const element = model.elements['door-b']
    if (!element) throw new Error('Missing fixture door')
    const store = new ModelStore()
    store.publish(model, null)
    return { store, selection: { kind: 'authored' as const, element } }
  }

  const group = { kind: 'group', scope: 'box', ids: ['door-a', 'door-b'], anchorId: null } as const

  it('loads the schedule action for an authored selection and opens its combined row schedule', async () => {
    const door = selectedDoor()
    const onOpen = jest.fn()
    const view = render(<SelectionScheduleAction store={door.store} selection={group} onOpen={onOpen} />)
    expect(screen.queryByRole('button', { name: 'Show in schedule' })).not.toBeInTheDocument()
    view.rerender(<SelectionScheduleAction {...door} onOpen={onOpen} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show in schedule' }))
    expect(onOpen).toHaveBeenCalledWith(viewId)
  })

  it('keeps the editor mounted and offers reload when the schedule download fails', async () => {
    // React.lazy caches each load. Use a fresh surface with the same React renderer.
    const react = jest.requireActual<typeof import('react')>('react')
    const failLoad = jest.fn(() => { throw new TypeError('Failed to fetch dynamically imported module') })
    const reload = jest.fn()
    try {
      await jest.isolateModulesAsync(async () => {
        jest.doMock('react', () => react)
        jest.doMock('../src/editor/schedules/ShowInScheduleButton', failLoad)
        const { SelectionScheduleAction: Action } = await import('../src/editor/BuildingModelSurface')
        const { setReloadPageHandlerForTest: setReload } = await import('../src/editor/contributions/chunk-error')
        setReload(reload)
        const door = selectedDoor()
        const view = render(<><span>Properties</span><Action store={door.store} selection={group} onOpen={jest.fn()} /></>)
        const properties = screen.getByText('Properties')
        await act(async () => {})
        expect(failLoad).not.toHaveBeenCalled()
        view.rerender(<><span>Properties</span><Action {...door} onOpen={jest.fn()} /></>)
        const button = await screen.findByRole('button', { name: 'Reload page' })
        expect(failLoad).toHaveBeenCalledTimes(1)
        expect(properties).toBeInTheDocument()
        expect(reload).not.toHaveBeenCalled()
        fireEvent.click(button)
        expect(reload).toHaveBeenCalledTimes(1)
        view.unmount()
      })
    } finally {
      jest.dontMock('react')
      jest.dontMock('../src/editor/schedules/ShowInScheduleButton')
    }
  })

  it('finds every element behind a combined itemize:false row in schedulesListing and deduplicates duplicate column ids', async () => {
    const { schedulesListing } = await import('../src/editor/schedules/ShowInScheduleButton')
    const model = summaryModel()
    expect(schedulesListing(model, 'door-a')).toEqual([{ id: viewId, name: summaryDef.name }])
    expect(schedulesListing(model, 'door-b')).toEqual([{ id: viewId, name: summaryDef.name }])

    const dupRowSet = {
      viewId,
      revision: 1,
      columns: [
        { id: 'count', heading: 'OLD COUNT', kind: 'field' as const, valueType: 'quantity' as const, writer: null },
        { id: 'width', heading: 'WIDTH', kind: 'field' as const, valueType: 'quantity' as const, writer: null },
        { id: 'count', heading: 'COUNT', kind: 'field' as const, valueType: 'quantity' as const, writer: null },
      ],
      rowCount: 0,
      rowKeys: [],
      elementIds: [],
      values: new Map(),
      children: new Map(),
    } as unknown as RowSet

    const sanitized = sanitizeRowSet(dupRowSet)
    expect(sanitized.columns.map((c) => c.id)).toEqual(['width', 'count'])
    expect(sanitized.columns[1]?.heading).toBe('COUNT')
  })
})

describe('wave3 BranchPicker revision label clarity', () => {
  const baseBranch: BranchRef = {
    branchId: 'branch-1',
    modelId: 'm-main~branch-1',
    baseModelId: 'm-main',
    name: 'Option B — North riser',
    baseRevision: 14,
    state: 'open',
    createdBy: 'u1',
    createdAt: '2026-12-11T00:00:00Z',
  }

  it('clearly states Branched from Main vN when headRevision is absent', () => {
    expect(branchRevisionLabel(baseBranch)).toBe('Branched from Main v14')
    expect(branchRevisionLabel({ ...baseBranch, state: 'merge_proposed' })).toBe('Branched from Main v14, merge proposed')
  })

  it('shows branch headRevision alongside Main baseRevision when headRevision is present', () => {
    expect(branchRevisionLabel({ ...baseBranch, headRevision: 21 })).toBe('Rev 21 · branched from Main v14')
    expect(branchRevisionLabel({ ...baseBranch, headRevision: 21, state: 'merge_proposed' })).toBe('Rev 21 · branched from Main v14, merge proposed')
  })
})
