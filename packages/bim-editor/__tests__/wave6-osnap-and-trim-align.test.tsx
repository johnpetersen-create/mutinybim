/**
 * @jest-environment jsdom
 *
 * Wave 6 (#1056) editor tests:
 * - Spatial O(local_cells) 2D OSNAP classification (`endpoint`, `midpoint`, `intersection`, `perpendicular`, `tap`, `center`)
 * - O(k) `runPreviewOnPaper` `changedIds` fast path
 * - `TR` / `AL` two-key chord recognition + 2-click `TrimExtendSession` / `AlignSession` kernel command generation
 * - `modify-tab.ts` enablement & shortcuts (`TR`, `AL`) on model elements
 * - `OsnapMarker` CAD SVG glyphs + `ModelDrawingLayer` rAF-coalesced routing hover, hint deduplication, and 2-click Trim/Align
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import {
  asRevision,
  buildViewPickIndex,
  buildViewScene,
  commandSchema,
  DEFAULT_SETTINGS,
  executeCommand,
  modelToPaperPoint,
  viewOnPaper,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type RunSegment,
  type Vec2,
  type ViewElement,
  type ViewOnPaper,
} from '@permitzip/bim-kernel'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { TYPES } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import type { BuildingModelRibbonContext } from '../src/editor/building-model-ribbon'
import { modifyGroups } from '../src/editor/ribbon/modify-tab'
import { KEYBOARD_SHORTCUT_REFERENCE, TOOL_SHORTCUTS } from '../src/editor/ribbon/tool-shortcuts'
import { AlignChord, AlignSession, TrimExtendChord, TrimExtendSession, useTrimAlignChords } from '../src/editor/trim-align-chord'
import type { ModelEditBridge } from '../src/editor/view-input/bridge'
import { ModelDrawingLayer, OsnapMarker } from '../src/editor/view-input/ModelDrawingLayer'
import { openEndNear, runPreviewOnPaper, snapOnPaper } from '../src/editor/view-input/run-drag'

function run(model: ModelState, ...cmds: Array<Record<string, unknown> & { type: string }>): ModelState {
  let cur = model
  for (const raw of cmds) {
    const res = withUpgradePolicy(
      () => true,
      () => executeCommand(cur, commandSchema.parse(raw)),
    )
    if (!res.ok) throw new Error(`${raw.type} failed: ${res.error.message}`)
    cur = { ...res.model, revision: asRevision(cur.revision + 1) }
  }
  return cur
}

function buildPipePlanModel(): { model: ModelState; view: ViewElement; vop: ViewOnPaper } {
  let m: ModelState = { modelId: 'wave6-osnap', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  m = run(
    m,
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    {
      type: 'route_run',
      idPrefix: 'p1',
      levelId: 'L1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 50, material: 'copper' },
      system: { id: 'dcw-1', kind: 'domestic_cold_water', name: 'Cold Water' },
      elevationMm: 2700,
      points: [
        { x: 0, y: 0 },
        { x: 6000, y: 0 },
      ],
    },
    {
      type: 'route_run',
      idPrefix: 'p2',
      levelId: 'L1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 50, material: 'copper' },
      system: { id: 'dcw-1', kind: 'domestic_cold_water', name: 'Cold Water' },
      elevationMm: 2700,
      points: [
        { x: 7000, y: 1000 },
        { x: 7000, y: 5000 },
      ],
    },
    {
      type: 'create_view',
      viewId: 'v-plan',
      name: 'Level 1 Plan',
      viewType: 'floor_plan',
      props: { level: 'L1', scale: 48 },
    },
  )
  const view = m.elements['v-plan'] as ViewElement
  const drawn = buildViewScene(m, 'v-plan')
  const vop = viewOnPaper(m, view, drawn.frame!)
  return { model: m, view, vop }
}

function makeBridge(overrides: Partial<ModelEditBridge> = {}): ModelEditBridge {
  return {
    canEdit: true,
    blockedReason: '',
    tool: 'select',
    selectedIds: [],
    hover: jest.fn(() => null),
    highlighted: () => null,
    tab: () => null,
    select: jest.fn(),
    selectBox: () => '',
    moveBy: () => null,
    submit: jest.fn(() => null),
    runDrag: {
      begin: () => null,
      preview: () => null,
      previewModel: () => null,
      previewChangedIds: () => null,
      end: () => null,
      toLength: () => null,
    },
    tools: {
      previewSplit: () => '',
      split: () => '',
      previewRoute: jest.fn(() => 'Click next point'),
      clickRoute: jest.fn(() => 'Added point'),
      finishRoute: () => null,
      cancelRoute: () => false,
      routeLastPoint: () => null,
      routePreviewModel: () => null,
      routePreviewChangedIds: () => null,
      routeTicks: () => [],
    },
    hint: jest.fn(),
    stopTool: jest.fn(),
    ...overrides,
  }
}

beforeAll(() => {
  // jsdom omits PointerEvent, causing fireEvent.pointer* to drop button/pointerId.
  if (typeof globalThis.PointerEvent === 'undefined') {
    ;(globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent
  }
  if (typeof Element !== 'undefined' && !Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = function () {}
  }
})

describe('Spatial O(1) 2D OSNAP classification & O(k) runPreviewOnPaper', () => {
  it('classifies endpoint, midpoint, perpendicular (with trackingFrom), and tap snaps using spatial indices', () => {
    const { model, view, vop } = buildPipePlanModel()
    const index = buildViewPickIndex(model, view)
    const tol = 250

    // 1. Endpoint via openEndNear & snapOnPaper
    const startPaper = modelToPaperPoint(vop, { x: 40, y: 20, z: 2700 })
    const open = openEndNear(model, vop, startPaper, tol, index)
    expect(open).not.toBeNull()
    expect(open?.elementId).toBe('p1-s1')
    expect(open?.port).toBe('start')

    const endSnap = snapOnPaper(model, vop, startPaper, tol, new Set(), { index })
    expect(endSnap?.kind).toBe('endpoint')
    expect(endSnap?.modelPoint.x).toBeCloseTo(0, 1)
    expect(endSnap?.modelPoint.y).toBeCloseTo(0, 1)
    expect(endSnap?.paperPoint).toEqual(endSnap?.paper)

    // 2. Midpoint at (3000, 0)
    const midPaper = modelToPaperPoint(vop, { x: 3020, y: 30, z: 2700 })
    const midSnap = snapOnPaper(model, vop, midPaper, tol, new Set(), { index })
    expect(midSnap?.kind).toBe('midpoint')
    expect(midSnap?.modelPoint.x).toBeCloseTo(3000, 1)
    expect(midSnap?.modelPoint.y).toBeCloseTo(0, 1)

    // 3. Perpendicular drop from (1800, 2000) onto horizontal pipe p1-s1 at (1800, 0)
    const perpCursor = modelToPaperPoint(vop, { x: 1825, y: 35, z: 2700 })
    const perpSnap = snapOnPaper(model, vop, perpCursor, tol, new Set(), {
      index,
      fromPoint: { x: 1800, y: 2000, z: 2700 },
    })
    expect(perpSnap?.kind).toBe('perpendicular')
    expect(perpSnap?.modelPoint.x).toBeCloseTo(1800, 1)
    expect(perpSnap?.modelPoint.y).toBeCloseTo(0, 1)
    expect(perpSnap?.trackingFrom).toBeDefined()

    // 4. Side tap along p1-s1 away from endpoints/midpoint/perpendicular
    const tapCursor = modelToPaperPoint(vop, { x: 1500, y: 30, z: 2700 })
    const tapSnap = snapOnPaper(model, vop, tapCursor, tol, new Set(), { index })
    expect(tapSnap?.kind).toBe('tap')
    expect(tapSnap?.modelPoint.x).toBeCloseTo(1500, 1)
    expect(tapSnap?.modelPoint.y).toBeCloseTo(0, 1)
  })

  it('runPreviewOnPaper uses the O(k) changedIds fast path without enumerating unrelated elements', () => {
    const { model, vop } = buildPipePlanModel()
    const orig = model.elements['p1-s1'] as RunSegment
    const moved: RunSegment = { ...orig, end: { ...orig.end, x: 6500 } }
    let ownKeysCalls = 0
    const proxyElements = new Proxy(
      { ...model.elements, 'p1-s1': moved },
      {
        ownKeys(target) {
          ownKeysCalls += 1
          return Reflect.ownKeys(target)
        },
      },
    )
    const after: ModelState = { ...model, elements: proxyElements }

    const strokes = runPreviewOnPaper(model, after, vop, 100, ['p1-s1'])
    expect(strokes).toHaveLength(1)
    expect(strokes[0]?.id).toBe('p1-s1')
    expect(ownKeysCalls).toBe(0)
  })
})

describe('TR & AL two-key chords and 2-click command state machines', () => {
  it('recognizes TR and AL chords within CHORD_MS and rejects broken or timed-out sequences', () => {
    const tr = new TrimExtendChord()
    expect(tr.press('t', 100)).toBe(false)
    expect(tr.press('r', 500)).toBe(true)
    // Timeout (> 1200ms) fails
    expect(tr.press('t', 1000)).toBe(false)
    expect(tr.press('r', 2500)).toBe(false)
    // Intervening key breaks chord
    expect(tr.press('t', 3000)).toBe(false)
    expect(tr.press('x', 3100)).toBe(false)
    expect(tr.press('r', 3200)).toBe(false)

    const al = new AlignChord()
    expect(al.press('A', 100)).toBe(false)
    expect(al.press('L', 400)).toBe(true)
    expect(al.press('a', 1000)).toBe(false)
    expect(al.press('l', 2500)).toBe(false)
  })

  it('useTrimAlignChords fires callbacks on TR and AL and ignores inputs and modifier keys', () => {
    const onTrimExtend = jest.fn()
    const onAlign = jest.fn()
    function Harness() {
      useTrimAlignChords({ active: true, onTrimExtend, onAlign })
      return <input data-testid="chord-input" />
    }
    render(<Harness />)

    // Ignored inside an input
    const input = screen.getByTestId('chord-input')
    fireEvent.keyDown(input, { key: 't' })
    fireEvent.keyDown(input, { key: 'r' })
    expect(onTrimExtend).not.toHaveBeenCalled()

    // Ignored with Ctrl modifier
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'l' })
    expect(onAlign).not.toHaveBeenCalled()

    // Fires on plain TR and AL
    fireEvent.keyDown(window, { key: 't' })
    fireEvent.keyDown(window, { key: 'r' })
    expect(onTrimExtend).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(window, { key: 'a' })
    fireEvent.keyDown(window, { key: 'l' })
    expect(onAlign).toHaveBeenCalledTimes(1)
  })

  it('TrimExtendSession and AlignSession emit exact kernel commands on 2 clicks', () => {
    const { model } = buildPipePlanModel()

    const trimCorner = new TrimExtendSession('corner')
    const s1 = trimCorner.pick('p1-s1', model)
    expect(s1.status).toBe('need_second')
    const s2 = trimCorner.pick('p2-s1', model)
    expect(s2.status).toBe('ready')
    if (s2.status === 'ready') {
      expect(s2.command).toEqual({
        type: 'trim_extend_runs',
        mode: 'corner',
        primaryId: 'p1-s1',
        targetIds: ['p2-s1'],
      })
    }

    const trimSingle = new TrimExtendSession('single')
    expect(trimSingle.pick('p1-s1', model).status).toBe('need_second')
    const ts2 = trimSingle.pick('p2-s1', model)
    expect(ts2.status).toBe('ready')
    if (ts2.status === 'ready') {
      expect(ts2.command).toEqual({
        type: 'trim_extend_runs',
        mode: 'single',
        primaryId: 'p1-s1',
        targetIds: ['p2-s1'],
      })
    }

    const align = new AlignSession('center')
    expect(align.pick('p1-s1', model).status).toBe('need_target')
    const a2 = align.pick('p2-s1', model)
    expect(a2.status).toBe('ready')
    if (a2.status === 'ready') {
      expect(a2.command).toEqual({
        type: 'align_elements',
        referenceId: 'p1-s1',
        elementIds: ['p2-s1'],
        axis: 'center',
      })
    }
  })

  it('Align takes a level as the reference only when it lines up heights', () => {
    const { model } = buildPipePlanModel()
    const level = Object.values(model.elements).find((el) => el.kind === 'level')!
    const plan = new AlignSession()
    expect(plan.pick(level.id, model)).toEqual({ status: 'refused', reason: expect.stringContaining('is a level, so it only sets a height. Click a run, wall') })
    expect(plan.step).toBe(1)
    expect(new AlignSession('elevation').pick(level.id, model).status).toBe('need_target')
  })
})

describe('modify-tab.ts & tool-shortcuts.ts enablement for model elements', () => {
  it('enables Trim/Extend (corner & single) and Align on model elements with TR and AL shortcuts', () => {
    const chooseTool = jest.fn()
    const ctx = {
      tool: 'select',
      chooseTool,
      editBlocked: null,
      drawingOpen: null,
      liveViewOnDrawing: false,
      selection: null,
      moveSelected: jest.fn(),
      rotateSelected: jest.fn(),
      splitSelected: jest.fn(),
      deleteSelected: jest.fn(),
      setDrawingTool: jest.fn(),
    } as unknown as BuildingModelRibbonContext

    const groups = modifyGroups(ctx, null)
    const geometry = groups.find((g) => g.id === 'geometry')
    const trimCmd = geometry?.commands.find((c) => c.id === 'draft-trim-extend')
    expect(trimCmd).toBeDefined()
    expect(trimCmd?.disabledReason).toBeNull()
    expect(trimCmd?.shortcut).toBe('TR')

    const singleChild = trimCmd?.children?.find((c) => c.id === 'draft-trim_extend_single')
    expect(singleChild?.disabledReason).toBeNull()

    trimCmd?.run?.()
    expect(chooseTool).toHaveBeenCalledWith('trim_extend_corner')

    singleChild?.run?.()
    expect(chooseTool).toHaveBeenCalledWith('trim_extend_single')

    const modify = groups.find((g) => g.id === 'modify')
    const more = modify?.commands.find((c) => c.id === 'draft-modify-more')
    const alignCmd = more?.children?.find((c) => c.id === 'draft-align')
    expect(alignCmd).toBeDefined()
    expect(alignCmd?.disabledReason).toBeNull()
    expect(alignCmd?.shortcut).toBe('AL')

    alignCmd?.run?.()
    expect(chooseTool).toHaveBeenCalledWith('align')

    expect(TOOL_SHORTCUTS.trim_extend_corner).toBe('TR')
    expect(TOOL_SHORTCUTS.align).toBe('AL')
    expect(KEYBOARD_SHORTCUT_REFERENCE.some((e) => e.id === 'trim_extend_corner' && e.shortcut === 'TR')).toBe(true)
    expect(KEYBOARD_SHORTCUT_REFERENCE.some((e) => e.id === 'align' && e.shortcut === 'AL')).toBe(true)
  })
})

describe('OsnapMarker glyphs & ModelDrawingLayer rAF routing hover + 2-click Trim/Extend', () => {
  it('renders crisp CAD SVG glyphs, tracking guide line, and compact badges', () => {
    const cases: Array<{ kind: 'endpoint' | 'midpoint' | 'intersection' | 'perpendicular' | 'tap'; glyph: string; badge: string }> = [
      { kind: 'endpoint', glyph: 'square', badge: 'END' },
      { kind: 'midpoint', glyph: 'triangle', badge: 'MID' },
      { kind: 'intersection', glyph: 'x', badge: 'INT' },
      { kind: 'perpendicular', glyph: 'perp', badge: 'PERP' },
      { kind: 'tap', glyph: 'circle-crosshair', badge: 'TAP' },
    ]
    for (const c of cases) {
      const { container, unmount } = render(
        <svg>
          <OsnapMarker
            snap={{
              kind: c.kind,
              paper: { x: 50, y: 60 },
              paperPoint: { x: 50, y: 60 },
              modelPoint: { x: 1000, y: 2000, z: 2700 },
              label: c.kind,
              trackingFrom: { x: 10, y: 60 },
            }}
          />
        </svg>,
      )
      expect(container.querySelector(`[data-osnap-glyph="${c.glyph}"]`)).not.toBeNull()
      expect(container.querySelector('[data-testid="model-osnap-tracking-line"]')).not.toBeNull()
      expect(container.querySelector('[data-testid="model-osnap-badge"]')?.textContent).toBe(c.badge)
      unmount()
    }
  })

  it('keeps the hovered part and first-use hint while crossing onto its grip, then clears both off the drawing', async () => {
    const { model: start, vop } = buildPipePlanModel()
    const model = run(start, {
      type: 'place_part', partId: 'panel', typeId: 'distribution', partType: TYPES.panel208, levelId: 'L1',
      position: { x: 5200, y: 3000 }, mark: 'L1', values: { panel_name: 'LP1' },
    }, {
      type: 'place_part', partId: 'outlet', typeId: 'fixture', partType: TYPES.receptacle, levelId: 'L1',
      position: { x: 2000, y: 2200 }, mark: 'R1', values: { voltage: 120, load_va: 180 },
    })
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    const hint = jest.fn()
    const bridge = makeBridge({ hint, hover: id => id ? 'Click to select it.' : null })
    const at = modelToPaperPoint(vop, { x: 2000, y: 2200, z: 0 })
    render(
      <EditorHostProvider host={host}>
        <svg><ModelDrawingLayer model={model} view={vop} bridge={bridge} paperOf={() => at} paperMmPerPx={0.5} /></svg>
      </EditorHostProvider>,
    )
    const hit = screen.getByTestId('model-drawing-hit')
    await act(async () => { fireEvent.pointerMove(hit) })
    const grip = await screen.findByTestId('connect-grip', {}, { timeout: 5000 })
    expect(hint).toHaveBeenLastCalledWith('Drag the + to a panel')
    fireEvent.pointerOut(hit, { relatedTarget: grip })
    expect(screen.getByTestId('connect-grip')).toBe(grip)
    expect(hint).toHaveBeenLastCalledWith('Drag the + to a panel')
    fireEvent.pointerOut(grip, { relatedTarget: document.body })
    expect(screen.queryByTestId('connect-grip')).toBeNull()
    expect(hint).toHaveBeenLastCalledWith(null)
  })

  it('coalesces rapid routing pointermoves via rAF and deduplicates identical hints', () => {
    const { model, vop } = buildPipePlanModel()
    const rafQueue: FrameRequestCallback[] = []
    const origRaf = globalThis.requestAnimationFrame
    const origCancel = globalThis.cancelAnimationFrame
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    }) as typeof requestAnimationFrame
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame

    try {
      const previewRoute = jest.fn(() => 'Same routing hint')
      const hint = jest.fn()
      const bridge = makeBridge({
        tool: 'route',
        hint,
        tools: {
          previewSplit: () => '',
          split: () => '',
          previewRoute,
          clickRoute: () => '',
          finishRoute: () => null,
          cancelRoute: () => false,
          routeLastPoint: () => null,
          routePreviewModel: () => null,
          routeTicks: () => [],
        },
      })
      const p1 = modelToPaperPoint(vop, { x: 100, y: 0, z: 2700 })
      const p2 = modelToPaperPoint(vop, { x: 200, y: 0, z: 2700 })
      const p3 = modelToPaperPoint(vop, { x: 3000, y: 0, z: 2700 })
      let curPaper: Vec2 = p1

      render(
        <svg>
          <ModelDrawingLayer
            model={model}
            view={vop}
            bridge={bridge}
            paperOf={() => curPaper}
            paperMmPerPx={0.5}
          />
        </svg>,
      )

      const hit = screen.getByTestId('model-drawing-hit')
      curPaper = p1
      fireEvent.pointerMove(hit)
      curPaper = p2
      fireEvent.pointerMove(hit)
      curPaper = p3
      fireEvent.pointerMove(hit)

      // 3 rapid raw pointermove events should schedule only 1 rAF solve
      expect(previewRoute).toHaveBeenCalledTimes(0)
      expect(rafQueue).toHaveLength(1)

      act(() => {
        rafQueue.shift()?.(16)
      })
      expect(previewRoute).toHaveBeenCalledTimes(1)
      expect(hint).toHaveBeenCalledTimes(1)

      // A second frame returning the identical hint string should NOT re-emit `bridge.hint`
      curPaper = p2
      fireEvent.pointerMove(hit)
      act(() => {
        rafQueue.shift()?.(32)
      })
      expect(previewRoute).toHaveBeenCalledTimes(2)
      expect(hint).toHaveBeenCalledTimes(1)
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCancel
    }
  })

  it('submits trim_extend_runs on 2 clicks in ModelDrawingLayer when tool is trim_extend_corner', () => {
    const { model, vop } = buildPipePlanModel()
    const submit = jest.fn(() => null)
    const bridge = makeBridge({ tool: 'trim_extend_corner', submit })
    const pt1 = modelToPaperPoint(vop, { x: 3000, y: 0, z: 2700 })
    const pt2 = modelToPaperPoint(vop, { x: 7000, y: 3000, z: 2700 })
    let curPaper: Vec2 = pt1

    render(
      <svg>
        <ModelDrawingLayer
          model={model}
          view={vop}
          bridge={bridge}
          paperOf={() => curPaper}
          paperMmPerPx={0.5}
        />
      </svg>,
    )

    const hit = screen.getByTestId('model-drawing-hit')
    curPaper = pt1
    fireEvent.pointerDown(hit, { button: 0, pointerId: 1 })
    fireEvent.pointerUp(hit, { button: 0, pointerId: 1 })
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('model-trim-align-primary')).toHaveAttribute('data-element-id', 'p1-s1')

    curPaper = pt2
    fireEvent.pointerDown(hit, { button: 0, pointerId: 1 })
    fireEvent.pointerUp(hit, { button: 0, pointerId: 1 })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledWith(
      {
        type: 'trim_extend_runs',
        mode: 'corner',
        primaryId: 'p1-s1',
        targetIds: ['p2-s1'],
      },
      'trim/extend runs to corner',
    )
  })
})

it('requires a fresh right press when a model revision remounts the symbol grips after Escape', () => {
  const log = twoLevels('symbol-revision')
  log.ok({ type: 'create_view', viewId: 'plan', name: 'Plan', viewType: 'floor_plan', props: { level: 'L1', scale: 50 } })
  log.ok({
    type: 'place_part', partId: 'stop', typeId: 'type', levelId: 'L1', position: { x: 0, y: 0 }, mark: 'A',
    partType: {
      familyName: 'Stop', typeName: 'Sample', category: 'generic', typeParams: [], typeValues: {}, connectors: [],
      instanceParams: [
        { name: 'w', label: 'Width', kind: 'length', default: 400 },
        { name: 'd', label: 'Depth', kind: 'length', default: 200 },
      ],
      symbol: [{ kind: 'rect', center: [0, 0], size: [{ param: 'w' }, { param: 'd' }] }],
      geometry: [{ kind: 'box', center: [0, 0, 500], size: [600, 300, 1000] }],
      tagFields: ['mark'], source: { kind: 'script' },
    },
  })
  const submit = jest.fn((command: Command) => {
    log.ok({ ...command })
    return null
  })
  const bridge = makeBridge({ selectedIds: ['stop'], submit })
  const draw = () => {
    const plan = log.head.elements.plan
    const { frame } = buildViewScene(log.head, 'plan')
    if (plan?.kind !== 'view' || !frame) throw new Error('Missing plan')
    const view = viewOnPaper(log.head, plan, frame)
    return <svg><ModelDrawingLayer model={log.head} view={view} bridge={bridge} paperOf={() => null} paperMmPerPx={0.1} /></svg>
  }
  const grip = () => {
    const circle = screen.getByTestId('plan-symbol-resize').querySelector('circle')
    if (!circle) throw new Error('Missing grip')
    return circle
  }
  const { rerender } = render(draw())
  const first = grip()
  fireEvent.mouseDown(first, { button: 2, buttons: 2 })
  fireEvent.wheel(first, { buttons: 2, deltaY: -100 })
  expect(screen.getByText(/Plan only/)).toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'Escape' })
  log.ok({ type: 'create_level', levelId: 'L3', name: 'Level 3', elevationMm: 8000 })
  const count = log.log.length
  rerender(draw())
  const next = grip()
  expect(next).not.toBe(first)
  fireEvent.wheel(next, { buttons: 2, deltaY: -100 })
  fireEvent.mouseUp(window, { button: 2 })
  expect(submit).not.toHaveBeenCalled()
  expect(log.log).toHaveLength(count)

  fireEvent.mouseDown(next, { button: 2, buttons: 2 })
  fireEvent.wheel(next, { buttons: 2, deltaY: -100 })
  fireEvent.mouseUp(window, { button: 2 })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(log.log).toHaveLength(count + 1)
  expect(log.head.elements.stop).toMatchObject({ values: { w: expect.closeTo(440), d: expect.closeTo(220) } })
  log.ok({ type: 'undo', revision: log.head.revision })
  expect(log.head.elements.stop).toHaveProperty('values', {})
})
