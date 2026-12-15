/**
 * @jest-environment jsdom
 *
 * Focused regression tests for Wave 6:
 * - Issue #1058: visibility-gated lazy linked-model loading, per-reference abort on uncheck,
 *   non-blocking background reference loads, optimistic useLinkedDisplay toggle without
 *   Fragments-worker extent() stall, and backgroundCutFor skip/excludeReferenceIds.
 * - Issue #1056: ModelSession 2D route preview skipping 3D viewer.setAuthored, exposing
 *   getPreviewChangedIds(), and preserving off-grid incoming pipe centerline alignment in branchTarget.
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as kernelModule from '@permitzip/bim-kernel'
import {
  DEFAULT_SETTINGS,
  asElementId,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type Level,
  type ModelState,
  type Revision,
  type RunSize,
  type ViewElement,
  type ViewTemplateElement,
} from '@permitzip/bim-kernel'
import { PackSet, withPackSet } from '@permitzip/bim-kernel/packs'
import { FIRST_PARTY_ADDONS } from '@permitzip/bim-first-party'
import type { EditorReferencesPort } from '@permitzip/bim-editor-host'
import { backgroundCutFor } from '../src/contracts/building-model/view-background-request'
import { useLinkedDisplay, type LinkedDisplayReference } from '../src/editor/linked-display/use-linked-display'
import { ModelSession, type ReferenceInfo, type SessionEvents } from '../src/editor/model-session'

const FT = 304.8
const IN = 25.4
const ALL_PACKS = PackSet.create(FIRST_PARTY_ADDONS)

function runCmd(model: ModelState, command: Command): ModelState {
  const res = withPackSet(ALL_PACKS, () => withUpgradePolicy(() => true, () => executeCommand(model, command)))
  if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`)
  return { ...res.model, revision: (model.revision + 1) as Revision }
}

function modelWithLevel(): ModelState {
  const empty: ModelState = { modelId: 'wave6-test', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  return runCmd(empty, { type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 })
}

function makeRef(id: string, label: string, discipline: 'architecture' | 'mep' = 'architecture'): ReferenceInfo {
  return {
    id,
    label,
    discipline,
    bytes: 1024,
    url: `https://example.test/refs/${id}.frag`,
    ifcPlacement: null,
  }
}

function makeSessionHarness(port: EditorReferencesPort) {
  const loaded = new Set<string>()
  const addReference = jest.fn(async (spec: { id: string; label: string; discipline: 'architecture' | 'mep' }) => {
    loaded.add(spec.id)
    return { id: spec.id, label: spec.label, discipline: spec.discipline, loadMs: 5, levels: [] }
  })
  const removeReference = jest.fn(async (id: string) => {
    loaded.delete(id)
  })
  const setAuthored = jest.fn()
  const setGhost = jest.fn()
  const setRouteJoin = jest.fn()
  const viewerMock = {
    hasReference: jest.fn((id: string) => loaded.has(id)),
    addReference,
    removeReference,
    setAuthored,
    setGhost,
    setRouteJoin,
  }
  const onPhase = jest.fn()
  const onReferenceLoaded = jest.fn()
  const onReferenceRemoved = jest.fn()
  const onReferenceLoading = jest.fn()
  const onActivity = jest.fn()
  const events: SessionEvents = {
    onPhase,
    onReferenceLoaded,
    onReferenceRemoved,
    onReferenceLoading,
    onModel: jest.fn(),
    onStatus: jest.fn(),
    onSaveState: jest.fn(),
    onPresence: jest.fn(),
    onActivity,
    onProblem: jest.fn(),
    onSelection: jest.fn(),
    onStats: jest.fn(),
  }

  const session = new ModelSession(
    document.createElement('div'),
    { id: 'eng-1', name: 'Engineer', kind: 'human' },
    events,
    async () => null,
    port,
  )
  const internal = session as unknown as {
    viewer: typeof viewerMock
    viewerModule: { isMat4Rows: (v: unknown) => boolean }
    kernel: typeof kernelModule
    view: ModelState | null
    accepted: ModelState | null
    referencesReady: boolean
    canEdit: () => boolean
    redraw: () => void
  }
  internal.viewer = viewerMock
  internal.viewerModule = { isMat4Rows: () => false }
  internal.kernel = kernelModule
  internal.referencesReady = true
  internal.canEdit = () => true

  return {
    session,
    internal,
    viewerMock,
    events: { onPhase, onReferenceLoaded, onReferenceRemoved, onReferenceLoading, onActivity },
  }
}

describe('Wave 6 (#1058) — ModelSession visibility-gated lazy linked-model loading', () => {
  it('skips fetching unchecked references and lazily fetches them when checked ON without blocking onPhase', async () => {
    const requestedUrls: string[] = []
    const port: EditorReferencesPort = {
      bytes: jest.fn(async ({ url }) => {
        requestedUrls.push(url)
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(16) }
      }),
      read: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ available: false }), text: async () => '' })),
    }
    const { session, internal, events } = makeSessionHarness(port)
    internal.view = modelWithLevel()
    internal.accepted = internal.view

    const refA = makeRef('ref-arch', 'Architectural Model', 'architecture')
    const refB = makeRef('ref-mep', 'Existing MEP', 'mep')

    // Only refA is visible initially; refB is unchecked.
    session.setVisibleReferences(new Set(['ref-arch']))
    await session.syncReferences([refA, refB])

    expect(requestedUrls).toEqual([refA.url])
    expect(events.onReferenceLoaded).toHaveBeenCalledTimes(1)
    expect(events.onReferenceLoaded).toHaveBeenCalledWith(expect.objectContaining({ id: 'ref-arch' }))
    // Native model is already open -> secondary reference load never forces blocking full-screen splash.
    expect(events.onPhase).not.toHaveBeenCalled()
    expect(events.onReferenceLoading).toHaveBeenCalled()

    // Check refB ON -> lazily downloads only refB.
    session.setVisibleReferences(new Set(['ref-arch', 'ref-mep']))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(requestedUrls).toEqual([refA.url, refB.url])
    expect(events.onReferenceLoaded).toHaveBeenCalledTimes(2)
    expect(events.onReferenceLoaded).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'ref-mep' }))
    expect(session.loadingReferenceIds().size).toBe(0)
  })

  it('aborts an in-flight reference fetch immediately on uncheck while continuing remaining visible references', async () => {
    const signals = new Map<string, AbortSignal>()
    const port: EditorReferencesPort = {
      bytes: jest.fn(({ url }, options) => {
        const signal = options?.signal
        if (signal) signals.set(url, signal)
        if (url.includes('ref-slow')) {
          return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
          })
        }
        return Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) })
      }),
      read: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ available: false }), text: async () => '' })),
    }
    const { session, internal, events } = makeSessionHarness(port)
    internal.view = modelWithLevel()
    internal.accepted = internal.view

    const refSlow = makeRef('ref-slow', 'Large Arch Link', 'architecture')
    const refFast = makeRef('ref-fast', 'Small MEP Link', 'mep')

    session.setVisibleReferences(new Set(['ref-slow', 'ref-fast']))
    const syncPromise = session.syncReferences([refSlow, refFast])

    // Wait a microtask so ref-slow enters port.bytes and registers its AbortController.
    await Promise.resolve()
    const slowSignal = signals.get(refSlow.url)
    expect(slowSignal).toBeDefined()
    expect(slowSignal?.aborted).toBe(false)
    expect(session.loadingReferenceIds().has('ref-slow')).toBe(true)

    // Uncheck ref-slow immediately -> its AbortController aborts synchronously; ref-fast still finishes.
    session.setVisibleReferences(new Set(['ref-fast']))
    expect(slowSignal?.aborted).toBe(true)

    await syncPromise
    expect(events.onReferenceLoaded).toHaveBeenCalledTimes(1)
    expect(events.onReferenceLoaded).toHaveBeenCalledWith(expect.objectContaining({ id: 'ref-fast' }))
    expect(session.loadingReferenceIds().size).toBe(0)
  })

  it('abortInFlightReferences cancels active fetches immediately on 2D view switch', async () => {
    let capturedSignal: AbortSignal | undefined
    const port: EditorReferencesPort = {
      bytes: jest.fn((_input, options) => {
        capturedSignal = options?.signal
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
        })
      }),
      read: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ available: false }), text: async () => '' })),
    }
    const { session, internal, events } = makeSessionHarness(port)
    internal.view = modelWithLevel()
    internal.accepted = internal.view

    const refA = makeRef('ref-a', 'Model A')
    const syncPromise = session.syncReferences([refA])
    await Promise.resolve()

    expect(capturedSignal?.aborted).toBe(false)
    session.set2dDrawingActive(true)
    session.abortInFlightReferences()

    expect(capturedSignal?.aborted).toBe(true)
    await syncPromise
    expect(events.onReferenceLoaded).not.toHaveBeenCalled()
    expect(session.loadingReferenceIds().size).toBe(0)
  })
})

describe('Wave 6 (#1056) — ModelSession 2D route preview & off-grid branch alignment', () => {
  const CW = { id: 'sys-cw', kind: 'domestic_cold_water' as const, name: 'DCW' }
  const PIPE2: RunSize = { shape: 'pipe', nominalMm: 2 * IN, material: 'copper' }

  it('skips 3D viewer.setAuthored during 2D route preview and exposes getPreviewChangedIds()', () => {
    const port: EditorReferencesPort = {
      bytes: jest.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) })),
      read: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ available: false }), text: async () => '' })),
    }
    const { session, internal, viewerMock } = makeSessionHarness(port)
    const model = modelWithLevel()
    internal.view = model
    internal.accepted = model

    session.set2dDrawingActive(true)
    session.armRoute({
      domain: 'pipe',
      levelId: 'lvl-1',
      elevationMm: 9 * FT,
      size: PIPE2,
      system: CW,
      riseStyle: 'vertical',
    })

    // First click sets start point; previewRouteOnDrawing solves the route without rebuilding 3D meshes.
    withPackSet(ALL_PACKS, () => {
      session.clickRouteOnDrawing({ x: 0, y: 0 }, false, null, null)
      viewerMock.setAuthored.mockClear()
      const hint = session.previewRouteOnDrawing({ x: 6 * FT, y: 0 }, false, null, null)
      expect(hint).toBeTruthy()
    })

    expect(viewerMock.setAuthored).not.toHaveBeenCalled()
    expect(session.routePreviewModel()).not.toBeNull()
    const changedIds = session.getPreviewChangedIds()
    expect(changedIds).not.toBeNull()
    expect(changedIds!.length).toBeGreaterThan(0)

    // Returning to 3D syncs the viewer once.
    session.set2dDrawingActive(false)
    expect(viewerMock.setAuthored).toHaveBeenCalledTimes(1)
  })

  it('preserves off-grid incoming pipe centerline alignment in branchTarget instead of introducing a sub-minLeg dogleg', () => {
    const port: EditorReferencesPort = {
      bytes: jest.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) })),
      read: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ available: false }), text: async () => '' })),
    }
    const { session, internal } = makeSessionHarness(port)
    let model = modelWithLevel()
    // East-west copper main along y = 3000 mm, from x = 0 to x = 6000 mm.
    model = runCmd(model, {
      type: 'route_run',
      idPrefix: 'main',
      domain: 'pipe',
      levelId: 'lvl-1',
      elevationMm: 9 * FT,
      size: PIPE2,
      system: CW,
      points: [
        { x: 0, y: 3000 },
        { x: 6000, y: 3000 },
      ],
    })
    internal.view = model
    internal.accepted = model

    const mainSeg = Object.values(model.elements).find((e) => e.kind === 'run_segment')
    expect(mainSeg?.kind).toBe('run_segment')
    if (mainSeg?.kind !== 'run_segment') return

    const offGridX = 1234 // not on the 152.4 mm (6") grid
    session.set2dDrawingActive(true)
    session.armRoute({
      domain: 'pipe',
      levelId: 'lvl-1',
      elevationMm: 9 * FT,
      size: PIPE2,
      system: CW,
      riseStyle: 'vertical',
    })
    // Seed active route starting at off-grid x = 1234, y = 0 heading north toward the main.
    const rawInternal = session as unknown as {
      routing: { from: null; points: Array<{ x: number; y: number }> } | null
      branchTarget: (el: typeof mainSeg, at: { x: number; y: number }, spec: NonNullable<Parameters<ModelSession['armRoute']>[0]>) => { point: { x: number; y: number } } | null
    }
    rawInternal.routing = { from: null, points: [{ x: offGridX, y: 0 }] }

    const target = rawInternal.branchTarget(mainSeg, { x: offGridX, y: 3000 }, {
      domain: 'pipe',
      levelId: 'lvl-1',
      elevationMm: 9 * FT,
      size: PIPE2,
      system: CW,
      riseStyle: 'vertical',
    })
    expect(target).not.toBeNull()
    expect(target?.point.x).toBe(offGridX)
    expect(target?.point.y).toBe(3000)
  })
})

describe('Wave 6 (#1058) — useLinkedDisplay optimistic toggle without extent() stall', () => {
  const REFS: readonly LinkedDisplayReference[] = [
    { id: 'ref-arch', discipline: 'architecture' },
    { id: 'ref-mep', discipline: 'mep' },
  ]

  function Harness(props: {
    readonly submit: jest.Mock
    readonly extent: jest.Mock
    readonly onVisibilityChange: jest.Mock
    readonly views?: readonly ViewElement[]
  }) {
    const display = useLinkedDisplay({
      viewer: null,
      references: REFS,
      openView: null,
      views: props.views ?? [],
      userId: 'user-1',
      userName: 'Alex',
      canEdit: true,
      blockedReason: '',
      submit: props.submit,
      notify: jest.fn(),
      extent: props.extent,
      onVisibilityChange: props.onVisibilityChange,
    })
    return (
      <div>
        {REFS.map((r) => (
          <label key={r.id}>
            <input
              type="checkbox"
              data-testid={`chk-${r.id}`}
              checked={display.entry(r.id).resolved.visible}
              onChange={(e) => display.setVisible(r.id, r.id, e.target.checked)}
            />
            {r.id}
          </label>
        ))}
      </div>
    )
  }

  it('flips checkbox optimistically on click frame and submits create_3d_view synchronously without awaiting extent()', () => {
    const submit = jest.fn(() => null)
    // Never-resolving extent promise simulates a stalled Fragments worker.
    const extent = jest.fn(() => new Promise<undefined>(() => {}))
    const onVisibilityChange = jest.fn()

    render(<Harness submit={submit} extent={extent} onVisibilityChange={onVisibilityChange} />)

    const archCheckbox = screen.getByTestId('chk-ref-arch') as HTMLInputElement
    expect(archCheckbox.checked).toBe(true)

    act(() => {
      fireEvent.click(archCheckbox)
    })

    // Flipped immediately on click frame even though model views haven't updated yet and extent() never resolved.
    expect(archCheckbox.checked).toBe(false)
    expect(extent).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'create_3d_view',
        cropView: false,
        showCropBox: false,
        references: expect.objectContaining({
          'ref-arch': expect.objectContaining({ visible: false }),
        }),
      }),
      'hide ref-arch',
    )
    expect(onVisibilityChange).toHaveBeenCalledWith(new Set(['ref-mep']))
  })

  it('rolls back optimistic visibility when submit returns a refusal', () => {
    const submit = jest.fn(() => 'View is locked')
    const extent = jest.fn(() => new Promise<undefined>(() => {}))
    const onVisibilityChange = jest.fn()

    render(<Harness submit={submit} extent={extent} onVisibilityChange={onVisibilityChange} />)

    const archCheckbox = screen.getByTestId('chk-ref-arch') as HTMLInputElement
    expect(archCheckbox.checked).toBe(true)

    act(() => {
      fireEvent.click(archCheckbox)
    })

    expect(archCheckbox.checked).toBe(true)
    expect(submit).toHaveBeenCalledTimes(1)
  })
})

describe('Wave 6 (#1058) — backgroundCutFor linked-model visibility skipping & excludeReferenceIds', () => {
  const levels: Level[] = [
    { id: asElementId('lvl-1'), kind: 'level', version: 1, authoredRev: {}, name: 'Level 1', elevationMm: 0, buildingStory: true },
  ]

  function planView(references?: NonNullable<ViewElement['props']>['references'], extra?: Partial<NonNullable<ViewElement['props']>>): ViewElement {
    return {
      id: asElementId('view-plan-1'),
      kind: 'view',
      version: 1,
      authoredRev: {},
      name: 'Level 1 Plan',
      viewType: 'floor_plan',
      cropMin: { x: 0, y: 0 },
      cropMax: { x: 10000, y: 10000 },
      props: {
        level: 'Level 1',
        ...(references ? { references } : {}),
        ...extra,
      },
    }
  }

  it('returns null (skips server cut) when projectReferenceIds are known and every linked model is explicitly visible: false', () => {
    const view = planView({
      'ref-arch': { visible: false, halftone: true },
      'ref-mep': { visible: false, halftone: true },
    })
    const cut = backgroundCutFor(view, levels, [], { projectReferenceIds: ['ref-arch', 'ref-mep'] })
    expect(cut).toBeNull()
  })

  it('carries deterministically sorted excludeReferenceIds when a subset of linked models is hidden', () => {
    const viewA = planView({
      'ref-z': { visible: false, halftone: true },
      'ref-a': { visible: false, halftone: true },
      'ref-m': { visible: true, halftone: true },
    })
    const viewB = planView({
      'ref-a': { visible: false, halftone: true },
      'ref-m': { visible: true, halftone: true },
      'ref-z': { visible: false, halftone: true },
    })
    const cutA = backgroundCutFor(viewA, levels, [], { projectReferenceIds: ['ref-a', 'ref-m', 'ref-z'] })
    const cutB = backgroundCutFor(viewB, levels, [], { projectReferenceIds: ['ref-a', 'ref-m', 'ref-z'] })
    expect(cutA).not.toBeNull()
    expect(cutA?.excludeReferenceIds).toEqual(['ref-a', 'ref-z'])
    expect(JSON.stringify(cutA)).toBe(JSON.stringify(cutB))
  })

  it('resolves template-locked view props via resolveViewProps when elements context is provided', () => {
    const tpl: ViewTemplateElement = {
      id: asElementId('tpl-wire'),
      kind: 'view_template',
      version: 1,
      authoredRev: {},
      name: 'Wireframe Plan',
      locks: ['visual_style'],
      props: { visualStyle: 'wireframe' },
    }
    const view = planView({ 'ref-mep': { visible: false, halftone: true } }, { viewTemplateId: tpl.id })
    const elements: Record<string, BimElement> = { [tpl.id]: tpl, [view.id]: view }
    const cut = backgroundCutFor(view, levels, [], { elements, projectReferenceIds: ['ref-arch', 'ref-mep'] })
    expect(cut).not.toBeNull()
    expect(cut?.hiddenLines).toBe(false)
    expect(cut?.excludeReferenceIds).toEqual(['ref-mep'])
  })
})
