// @mutinybim-bare-kernel
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  asElementId,
  commandSchema,
  executeCommand,
  MAX_ELEMENT_IDS_PER_EDIT,
  modelToPaperPoint,
  viewOnPaper,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
  type RunFitting,
  type RunSegment,
  type Sheet,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { PackSet, withPackSet } from '@permitzip/bim-kernel/packs'
import { FIRST_PARTY_ADDONS } from '@permitzip/bim-first-party'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import {
  ANGLE_SNAP_OPTIONS,
  DEFAULT_ANGLE_SNAP,
  DEFAULT_SNAP_GRID_MM,
  SNAP_GRID_OPTIONS,
  angleSnapLabel,
  cycleAngleSnap,
  readAngleSnap,
  setAngleSnap,
  setSnapGridMm,
  snapAngleHeading,
  snapDragHint,
  snapGridLabel,
} from '../src/editor/snap-grid'
import { buildingModelRibbon, type BuildingModelRibbonContext } from '../src/editor/building-model-ribbon'
import { similarStartFor } from '../src/editor/create-similar'
import { routeChoicesLike } from '../src/editor/route-like'
import { DEFAULT_ROUTE, RoutePanel, elbowFamiliesFor, routeFittings } from '../src/editor/RoutePanel'
import {
  buildRouteFallbackGhost,
  clearPersistedUndoHistory,
  isSegmentStillVertical,
  normalizeVerticalSegmentDrag,
  projectPointOntoRunSegment3D,
  readPersistedUndoHistory,
  resolveVerticalOpenEndRoute,
  writePersistedUndoHistory,
} from '../src/editor/model-session'
import {
  SelectionContextMenu,
  isElementPinnedInModel,
  resolve3dHideCategoryPatch,
  resolve3dHideElementsPatch,
  resolve3dPinCommands,
} from '../src/editor/views-sheets/SelectionContextMenu'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'
import {
  computeRunTagSlideCommand,
  prioritizePickIds,
  projectTagOntoRunSegment,
} from '../src/editor/view-input/ModelDrawingLayer'
import {
  planForVerticalView,
  resolveActiveInspectedView,
  resolveCreateSimilarRoute,
  shouldLockRoomsByDefault,
} from '../src/editor/BuildingModelSurface'
import { AddonsPreview } from '../src/editor/settings/AddonsPreview'

const ALL_PACKS = PackSet.create(FIRST_PARTY_ADDONS)

function run(model: ModelState, cmd: Command): ModelState {
  const res = withPackSet(ALL_PACKS, () => withUpgradePolicy(() => true, () => executeCommand(model, cmd)))
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`)
  return { ...res.model, revision: (model.revision + 1) as Revision }
}

function modelWithLevel(): ModelState {
  const empty: ModelState = { modelId: 'ws7b-test', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  return run(empty, { type: 'create_level', levelId: 'lvl-1', name: 'L1', elevationMm: 0 })
}

function minimalRibbonCtx(overrides: Partial<BuildingModelRibbonContext> = {}): BuildingModelRibbonContext {
  return {
    tool: 'select',
    chooseTool: jest.fn(),
    canEdit: true,
    editBlocked: null,
    modelToolsOff: false,
    sheetLabel: null,
    openView: null,
    openSheet: null,
    planOpen: false,
    drawingOpen: null,
    drawingTool: 'select',
    drawingTools: ['select', 'text', 'line', 'tag', 'dimension'],
    setDrawingTool: jest.fn(),
    lastDetailShape: 'line',
    openModel: jest.fn(),
    viewDisplay: 'model',
    setViewDisplay: jest.fn(),
    request: jest.fn(),
    sectionDrawing: false,
    toggleSection: jest.fn(),
    routeAs: jest.fn(),
    route: {
      kind: 'duct',
      axisLock: 'auto',
      setAxisLock: jest.fn(),
      riseStyle: 'vertical',
      setRiseStyle: jest.fn(),
      offsetArmed: false,
      toggleOffset: jest.fn(),
      inheritArmed: false,
      toggleInherit: jest.fn(),
      chooseElbow: jest.fn(),
      chooseTakeoff: jest.fn(),
      finishBlocked: null,
      finish: jest.fn(),
      stop: jest.fn(),
    },
    boxFilter: { duct: true, pipe: true, parts: true },
    setBoxFilter: jest.fn(),
    boxSelect: jest.fn(),
    parts: { newPart: jest.fn(), newBlocked: null, editPart: jest.fn(), editBlocked: null, inPlace: jest.fn(), inPlaceBlocked: null, inPlaceActive: false },
    selection: null,
    clearSelection: jest.fn(),
    deleteSelected: jest.fn(),
    resizeSelected: jest.fn(),
    splitSelected: jest.fn(),
    chooseFittingType: jest.fn(),
    reducerShape: jest.fn(),
    focusRunInsulation: jest.fn(),
    showPressure: jest.fn(),
    editType: jest.fn(),
    createSimilar: jest.fn(),
    addElbowOnRun: jest.fn(),
    snapGrid: { mm: DEFAULT_SNAP_GRID_MM, set: jest.fn() },
    viewGraphics: null,
    live3dOpen: true,
    projection: 'perspective',
    toggleProjection: jest.fn(),
    crop3d: { active: true, on: false, shown: false, toggleOn: jest.fn(), toggleShown: jest.fn(), toSelection: jest.fn(), newView: jest.fn(), reset: jest.fn(), selectionBlocked: null },
    workingAngle: { active: false, label: '', startPick: jest.fn(), clear: jest.fn(), alignCrop: jest.fn(), alignCropBlocked: null },
    sectionBoxOn: false,
    toggleSectionBox: jest.fn(),
    fitAll: jest.fn(),
    schedule: { openEquipmentList: jest.fn(), loadSchedules: [], openBuiltinList: jest.fn() },
    manage: { openProjectInfo: jest.fn(), openModelSettings: jest.fn(), openAddons: jest.fn(), openCodes: jest.fn(), openConnectAgent: jest.fn(), openParameters: jest.fn() },
    organization: { openTagStyles: jest.fn(), openFilters: jest.fn(), openPhases: jest.fn(), openGroups: jest.fn(), openTextStyles: jest.fn(), openKeynotes: jest.fn(), openLineStyles: jest.fn(), openTemplates: jest.fn(), openProjectParams: jest.fn() },
    coordinates: { openDialog: jest.fn(), toggleOrigin: jest.fn(), originShown: false, pickNorth: jest.fn(), pickingNorth: false },
    ...overrides,
  } as BuildingModelRibbonContext
}

describe('WS-7b Batch A (1): 1" default snap grid + drag hints + Views/Modify ribbon selectors', () => {
  beforeEach(() => {
    localStorage.clear()
    setSnapGridMm(DEFAULT_SNAP_GRID_MM, 'eng-1')
  })

  test('defaults to 1" (25.4 mm), offers Off / 1/2" / 1" / 2" / 3" / 6" / 12", and formats drag hints clearly', () => {
    expect(DEFAULT_SNAP_GRID_MM).toBeCloseTo(25.4, 2)
    expect(SNAP_GRID_OPTIONS.map((o) => o.shortLabel)).toEqual(['Off', '1/2"', '1"', '2"', '3"', '6"', '12"'])
    expect(snapGridLabel(0)).toBe('Off')
    expect(snapGridLabel(25.4)).toBe('1"')
    expect(snapGridLabel(50.8)).toBe('2"')
    expect(snapDragHint(25.4, false)).toContain('Snap: 1"')
    expect(snapDragHint(25.4, false)).toContain('Alt')
    expect(snapDragHint(25.4, true)).toContain('Free move (Alt held)')
    expect(snapDragHint(0, false)).toContain('Snap: Off')
  })

  test('exposes Snap grid selector directly on both Views and Modify ribbon tabs', () => {
    const onSet = jest.fn()
    const tabs = buildingModelRibbon(minimalRibbonCtx({ snapGrid: { mm: 25.4, set: onSet } }))

    const viewsTab = tabs.find((t) => t.id === 'views')!
    const viewsGraphics = viewsTab.groups.find((g) => g.id === 'graphics')!
    const viewsSnap = viewsGraphics.commands.find((c) => c.testId === 'ribbon-snap-grid-views')
    expect(viewsSnap).toBeDefined()
    expect(viewsSnap?.label).toBe('Snap: 1"')
    expect(viewsSnap?.children?.map((c) => c.testId)).toContain('ribbon-snap-views-Off')
    expect(viewsSnap?.children?.map((c) => c.testId)).toContain('ribbon-snap-views-2"')

    const modifyTab = tabs.find((t) => t.id === 'modify')!
    const modifyEdit = modifyTab.groups.find((g) => g.id === 'edit')!
    const modifySnap = modifyEdit.commands.find((c) => c.testId === 'ribbon-snap-grid-modify')
    expect(modifySnap).toBeDefined()
    expect(modifySnap?.label).toBe('Snap: 1"')

    const twoInch = modifySnap?.children?.find((c) => c.testId === 'ribbon-snap-modify-2"')
    twoInch?.run?.()
    expect(onSet).toHaveBeenCalledWith(50.8)
  })
})

describe('WS-7b Batch A (2): 3D vertical pipe drag preserves verticality + pipe elbow insertion', () => {
  function modelWithHorizontalAndVerticalPipe(): { model: ModelState; horiz: RunSegment; vert: RunSegment } {
    let m = modelWithLevel()
    m = run(m, {
      type: 'route_run',
      idPrefix: 'p',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 50.8, material: 'copper' },
      elevationMm: 500,
      system: { id: 'sys-dcw', kind: 'domestic_cold_water', name: 'DCW' },
      points: [
        { x: 0, y: 0, elevationMm: 500 },
        { x: 2000, y: 0, elevationMm: 500 },
        { x: 2000, y: 0, elevationMm: 3000 },
      ],
    })
    const segs = Object.values(m.elements).filter((el): el is RunSegment => el.kind === 'run_segment')
    const vert = segs.find((s) => Math.abs(s.end.z - s.start.z) > 1000)!
    const horiz = segs.find((s) => Math.abs(s.end.x - s.start.x) > 1000)!
    return { model: m, horiz, vert }
  }

  test('lateral drag on a vertical pipe moves BOTH endpoints horizontally and stretches the connected horizontal branch (never V-shaped)', () => {
    const { model, horiz, vert } = modelWithHorizontalAndVerticalPipe()
    // Even if user initially grabbed near the open end ('end' grip), a lateral drag must omit grip so both ends move horizontally!
    const plan = normalizeVerticalSegmentDrag(vert, 'end', { x: 254, y: 0, z: 12 }, 25.4)
    expect(plan).not.toBeNull()
    expect(plan?.grip).toBeUndefined()
    expect(plan?.delta).toEqual({ x: 254, y: 0, z: 0 })

    const moved = run(model, {
      type: 'drag_run',
      elementId: vert.id,
      delta: plan!.delta,
    })
    const afterVert = moved.elements[vert.id] as RunSegment
    const afterHoriz = moved.elements[horiz.id] as RunSegment
    expect(isSegmentStillVertical(vert, afterVert)).toBe(true)
    expect(afterVert.start.x).toBeCloseTo(2254, 1)
    expect(afterVert.end.x).toBeCloseTo(2254, 1)
    expect(afterHoriz.end.x).toBeCloseTo(2254, 1)
  })

  test('vertical drag on a vertical pipe extends/shortens its open end along Z without skewing or lifting the horizontal branch', () => {
    const { model, horiz, vert } = modelWithHorizontalAndVerticalPipe()
    const plan = normalizeVerticalSegmentDrag(vert, undefined, { x: 10, y: 0, z: 508 }, 25.4)
    expect(plan).not.toBeNull()
    expect(plan?.grip).toBe('end')
    expect(plan?.delta).toEqual({ x: 0, y: 0, z: 508 })

    const extended = run(model, {
      type: 'drag_run',
      elementId: vert.id,
      grip: plan!.grip,
      delta: plan!.delta,
    })
    const afterVert = extended.elements[vert.id] as RunSegment
    const afterHoriz = extended.elements[horiz.id] as RunSegment
    expect(isSegmentStillVertical(vert, afterVert)).toBe(true)
    expect(afterVert.start.z).toBeCloseTo(500, 1)
    expect(afterVert.end.z).toBeCloseTo(3508, 1)
    expect(afterHoriz.end.z).toBeCloseTo(500, 1)
  })

  test('adding an elbow turn on an open pipe end succeeds via turnAtStart and Pipe run ribbon exposes Add elbow', () => {
    let m = modelWithLevel()
    m = run(m, {
      type: 'route_run',
      idPrefix: 'p1',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 50.8, material: 'copper' },
      elevationMm: 1000,
      system: { id: 'sys-dcw', kind: 'domestic_cold_water', name: 'DCW' },
      points: [
        { x: 0, y: 0 },
        { x: 2000, y: 0 },
      ],
    })
    const seg = Object.values(m.elements).find((el): el is RunSegment => el.kind === 'run_segment')!
    const withElbow = run(m, {
      type: 'route_run',
      idPrefix: 'p2',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 50.8, material: 'copper' },
      elevationMm: 1000,
      system: { id: 'sys-dcw', kind: 'domestic_cold_water' },
      from: { kind: 'run_end', elementId: seg.id, port: 'end' },
      turnAtStart: true,
      points: [{ x: 2000, y: 1500 }],
    })
    const elbows = Object.values(withElbow.elements).filter((el): el is RunFitting => el.kind === 'run_fitting' && el.fittingType === 'elbow')
    expect(elbows.length).toBeGreaterThanOrEqual(1)

    const onAddElbow = jest.fn()
    const tabs = buildingModelRibbon(
      minimalRibbonCtx({
        selection: { kind: 'run', domain: 'pipe', fitting: false, label: '2" DCW pipe' },
        addElbowOnRun: onAddElbow,
      }),
    )
    const pipeTab = tabs.find((t) => t.id === 'selection')!
    const runGroup = pipeTab.groups.find((g) => g.id === 'run')!
    const elbowBtn = runGroup.commands.find((c) => c.testId === 'ribbon-add-elbow')
    expect(elbowBtn).toBeDefined()
    elbowBtn?.run?.()
    expect(onAddElbow).toHaveBeenCalledTimes(1)

    // Pipe RoutePanel elbow families & routeFittings also work cleanly
    const pipeChoices = { ...DEFAULT_ROUTE, kind: 'pipe' as const }
    const pipeElbows = elbowFamiliesFor(pipeChoices)
    expect(Array.isArray(pipeElbows)).toBe(true)
    if (pipeElbows[0]) {
      expect(routeFittings({ ...pipeChoices, elbowFamily: pipeElbows[0].id }).pipe_elbow_90).toEqual({ family: pipeElbows[0].id })
    }
  })
})

describe('WS-7b Batch A (3): Duct run Create similar + visible duct routing preview', () => {
  test('Duct run contextual ribbon keeps Create similar inline (not overflowed) alongside Pipe run', () => {
    const onCS = jest.fn()
    const tabs = buildingModelRibbon(
      minimalRibbonCtx({
        selection: { kind: 'run', domain: 'duct', fitting: false, label: '3"Ø outside air duct' },
        createSimilar: onCS,
      }),
    )
    const ductTab = tabs.find((t) => t.id === 'selection')!
    expect(ductTab.label).toBe('Duct run')
    const runGroup = ductTab.groups.find((g) => g.id === 'run')!
    // Must stay <= 4 buttons so Ribbon never pushes Create similar into the "More" overflow menu!
    expect(runGroup.commands.length).toBeLessThanOrEqual(4)
    const csBtn = runGroup.commands.find((c) => c.testId === 'ribbon-create-similar')
    expect(csBtn).toBeDefined()
    expect(csBtn?.shortcut).toBe('C S')
    csBtn?.run?.()
    expect(onCS).toHaveBeenCalledTimes(1)
  })

  test('Create similar & route fallback ghost preview work cleanly for a 3"Ø outside air duct', () => {
    const oaDuct: RunSegment = {
      id: asElementId('duct-oa-1'),
      kind: 'run_segment',
      domain: 'duct',
      levelId: asElementId('lvl-2'),
      systemId: asElementId('sys-oa'),
      version: 0,
      authoredRev: {},
      start: { x: 0, y: 0, z: 3048 },
      end: { x: 2000, y: 0, z: 3048 },
      size: { shape: 'round', diameter: 76.2 },
      flow: 0,
      links: {},
      branches: [],
    }
    expect(similarStartFor(oaDuct)).toEqual({ kind: 'route', element: oaDuct })
    const choices = routeChoicesLike(oaDuct, DEFAULT_ROUTE)
    expect(typeof choices).not.toBe('string')
    if (typeof choices !== 'string') {
      expect(choices.kind).toBe('duct')
      expect(choices.shape).toBe('round')
      expect(choices.diameterIn).toBe('3')
      expect(choices.system).toBe('sys-oa')
    }

    const ghost = buildRouteFallbackGhost(
      { x: 2000, y: 0, z: 3048 },
      { x: 2600, y: 0, z: 3048 },
      'duct',
      oaDuct.size,
      (x, y, z) => [x / 1000, z / 1000, -y / 1000],
      asElementId,
    )
    expect(ghost).not.toBeNull()
    expect(ghost?.[0]?.group).toBe('duct')
    expect(ghost?.[0]?.shape).toBe('cylinder')
  })
})

describe('WS-7b Batch A (4): 3D right-click Hide element & Hide category (including civil.grading_surface)', () => {
  test('resolve3dHideElementsPatch and resolve3dHideCategoryPatch handle both standard kinds and civil.grading_surface', () => {
    const gradingEl = {
      id: asElementId('grade-1'),
      kind: 'civil.grading_surface',
      version: 0,
      authoredRev: {},
    } as unknown as BimElement
    const view: Pick<ViewElement, 'props'> = { props: { hiddenElementIds: ['other-1'] } }
    const model: Pick<ModelState, 'elements'> = { elements: { [gradingEl.id]: gradingEl } }

    const elPatch = resolve3dHideElementsPatch(view, [gradingEl.id])
    expect(elPatch.hiddenElementIds).toEqual(['other-1', 'grade-1'])
    expect(elPatch.addedCount).toBe(1)

    const catPatch = resolve3dHideCategoryPatch(model, view, gradingEl)
    expect(catPatch.categoryId).toBe('civil.grading_surface')
    expect(catPatch.label.toLowerCase()).toContain('grading surface')
    expect(catPatch.patch.categoryOverrides?.['civil.grading_surface']?.visible).toBe(false)
  })

  test('SelectionContextMenu renders Hide element and Hide category actions in 3D and invokes callbacks', () => {
    const hideEl = jest.fn()
    const hideCat = jest.fn()
    render(
      <SelectionContextMenu
        at={{ x: 100, y: 120 }}
        onClose={jest.fn()}
        selectionLabel="Grading surface"
        onCrop={jest.fn()}
        onNewView={jest.fn()}
        visibility={{
          hideElement: { label: 'Hide in this view', blocked: null, run: hideEl },
          hideCategory: { label: 'Hide category (Grading surface) in this view', blocked: null, run: hideCat },
        }}
      />,
    )
    const hideElItem = screen.getByTestId('context-hide-element-in-view')
    const hideCatItem = screen.getByTestId('context-hide-category-in-view')
    expect(hideElItem).toHaveTextContent('Hide in this view')
    expect(hideCatItem).toHaveTextContent('Hide category (Grading surface) in this view')
    fireEvent.click(hideElItem)
    expect(hideEl).toHaveBeenCalledTimes(1)
  })
})

describe('WS-7b Batch A (5): Tag hit-testing priority over rooms + default Rooms lock on sheet/enlarged MEP views', () => {
  test('prioritizePickIds strictly ranks tags and annotations ahead of foreground runs/parts, zones/rooms, and grading surfaces/slabs', () => {
    const model: Pick<ModelState, 'elements'> = {
      elements: {
        'gs-1': { id: asElementId('gs-1'), kind: 'civil.grading_surface' } as unknown as BimElement,
        'slab-1': { id: asElementId('slab-1'), kind: 'slab' } as unknown as BimElement,
        'zone-1': { id: asElementId('zone-1'), kind: 'zone' } as unknown as BimElement,
        'room-1': { id: asElementId('room-1'), kind: 'room' } as unknown as BimElement,
        'space-1': { id: asElementId('space-1'), kind: 'space' } as unknown as BimElement,
        'wall-1': { id: asElementId('wall-1'), kind: 'wall' } as unknown as BimElement,
        'pipe-1': { id: asElementId('pipe-1'), kind: 'run_segment' } as unknown as BimElement,
        'tag-1': { id: asElementId('tag-1'), kind: 'drawing_item' } as unknown as BimElement,
      },
    }
    const ordered = prioritizePickIds(model, ['gs-1', 'room-1', 'slab-1', 'wall-1', 'pipe-1', 'zone-1', 'space-1', 'tag-1'])
    expect(ordered).toEqual(['tag-1', 'pipe-1', 'wall-1', 'room-1', 'zone-1', 'space-1', 'gs-1', 'slab-1'])
  })

  test('shouldLockRoomsByDefault locks Select: Rooms on sheets, enlarged plans, and MEP plan views, not 3D or arch overall plans', () => {
    expect(shouldLockRoomsByDefault({ kind: 'sheet', id: 'sh-1' }, null, null)).toBe(true)
    expect(
      shouldLockRoomsByDefault(
        { kind: 'view', id: 'v-enl' },
        { viewType: 'floor_plan', name: 'Enlarged Restroom Plan', props: { scale: 24 } },
        null,
      ),
    ).toBe(true)
    expect(
      shouldLockRoomsByDefault(
        { kind: 'view', id: 'v-plumb' },
        { viewType: 'floor_plan', name: 'Level 1 Plumbing', props: { scale: 48, discipline: 'plumbing' } },
        null,
      ),
    ).toBe(true)
    expect(shouldLockRoomsByDefault({ kind: 'model', mode: '3d' }, null, null)).toBe(false)
    expect(
      shouldLockRoomsByDefault(
        { kind: 'view', id: 'v-arch' },
        { viewType: 'floor_plan', name: 'Level 1 Architectural', props: { scale: 96, discipline: 'architecture' } },
        null,
      ),
    ).toBe(false)
  })
})

describe('WS-7b Batch A (6): Consolidated per-category hidden-line controls, T text shortcut, and full local add-ons list', () => {
  test('ViewPropertiesPanel delegates per-category hidden-line overrides to Visibility / Graphics instead of duplicating a category box', () => {
    const model = modelWithLevel()
    const view: ViewElement = {
      id: asElementId('v-plan-1'),
      kind: 'view',
      name: 'Plumbing Plan',
      viewType: 'floor_plan',
      version: 0,
      authoredRev: {},
      cropMin: { x: 0, y: 0 },
      cropMax: { x: 10000, y: 10000 },
      props: { visualStyle: 'hidden_line', showHiddenLines: false, hiddenLineCategories: ['pipe'] },
    }
    const submit = jest.fn(() => null)
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <ViewPropertiesPanel
            elements={{ ...model.elements, [view.id]: view }}
            view={view}
            canEdit
            blockedReason=""
            submit={submit}
            display="drawing"
            onDisplay={jest.fn()}
            onRename={jest.fn()}
            references={[]}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    expect(screen.queryByTestId('vp-hidden-lines-by-category')).not.toBeInTheDocument()
    expect(screen.getByTestId('vp-open-visibility-graphics')).toBeInTheDocument()
  })

  test('Annotate › Text › Text displays the T keyboard shortcut', () => {
    const tabs = buildingModelRibbon(minimalRibbonCtx({ drawingOpen: 'sheet' }))
    const annotate = tabs.find((t) => t.id === 'annotate')!
    const textGroup = annotate.groups.find((g) => g.id === 'text')!
    const textCmd = textGroup.commands.find((c) => c.id === 'draw-text')
    expect(textCmd?.shortcut).toBe('T')
  })

  test('AddonsPreview displays ALL installed first-party add-ons available on the local server', async () => {
    const model = modelWithLevel()
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <AddonsPreview
            model={model}
            canEdit
            blockedReason=""
            submit={jest.fn(() => null)}
            onClose={jest.fn()}
            packs={[]}
            loadDisciplineRows={async () => ({ registered: [], firm: [] })}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    expect(screen.getByTestId('addons-first-party-section')).toBeInTheDocument()
    expect(FIRST_PARTY_ADDONS.length).toBeGreaterThanOrEqual(5)
    for (const pack of FIRST_PARTY_ADDONS) {
      expect(screen.getByTestId(`addon-row-${pack.manifest.id}`)).toBeInTheDocument()
    }
    await waitFor(() => expect(screen.getByTestId('addons-preview-dialog')).toBeInTheDocument())
  })
})

describe('WS-7b Batch 3 (1): Vertical pipe continuation & refused fallback ghost suppression', () => {
  test('buildRouteFallbackGhost returns null when route decision is refused or length is absurdly huge', () => {
    const toScene = (x: number, y: number, z: number): readonly [number, number, number] => [x / 1000, z / 1000, -y / 1000]
    const pipeSize = { shape: 'pipe' as const, nominalMm: 31.75, material: 'black_steel' as const }

    // Explicitly refused route must NEVER emit a skewed fallback ghost cylinder
    expect(
      buildRouteFallbackGhost(
        { x: 1000, y: 1000, z: 711.2 },
        { x: 2500, y: 1000, z: 711.2 },
        'pipe',
        pipeSize,
        toScene,
        asElementId,
        { refused: true },
      ),
    ).toBeNull()

    // Camera-piercing absurdly long ray (> 100 m) is also suppressed
    expect(
      buildRouteFallbackGhost(
        { x: 0, y: 0, z: 711.2 },
        { x: 250_000, y: 0, z: 711.2 },
        'pipe',
        pipeSize,
        toScene,
        asElementId,
      ),
    ).toBeNull()
  })

  test('continuing from a downward vertical gas pipe auto-drops for horizontal elbow turn OR extends cleanly straight down along Z', () => {
    let m = modelWithLevel()
    const gasSize = { shape: 'pipe' as const, nominalMm: 31.75, material: 'black_steel' as const }
    // Build a vertical downward 1-1/4" black steel natural gas pipe from 2'-10.5" (876.3 mm) down to 2'-4" (711.2 mm)
    m = run(m, {
      type: 'route_run',
      idPrefix: 'gas1',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: gasSize,
      elevationMm: 876.3,
      system: { id: 'sys-gas', kind: 'natural_gas', name: 'Natural Gas' },
      points: [
        { x: 0, y: 0, elevationMm: 876.3 },
        { x: 1500, y: 0, elevationMm: 876.3 },
        { x: 1500, y: 0, elevationMm: 711.2 },
      ],
    })
    const vertSeg = Object.values(m.elements).find(
      (el): el is RunSegment => el.kind === 'run_segment' && Math.abs(el.end.z - el.start.z) > 100,
    )!
    const openPort: 'start' | 'end' = !vertSeg.links.end ? 'end' : 'start'
    const openPos = openPort === 'end' ? vertSeg.end : vertSeg.start

    // Case A: User drags horizontally while Route panel still holds 2'-4" (711.2 mm) -> auto-drops below 711.2 mm for elbow takeoff!
    const horizPlan = resolveVerticalOpenEndRoute(
      { position: openPos, direction: { x: 0, y: 0, z: -1 } },
      gasSize,
      openPos.z,
      [{ x: openPos.x + 1200, y: openPos.y }],
    )
    expect(horizPlan.extendedAlongZ).toBe(false)
    expect(horizPlan.elevationMm).toBeLessThan(openPos.z - 200)

    const routedHoriz = run(m, {
      type: 'route_run',
      idPrefix: 'gas2',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: gasSize,
      elevationMm: horizPlan.elevationMm,
      system: { id: 'sys-gas', kind: 'natural_gas' },
      from: { kind: 'run_end', elementId: vertSeg.id, port: openPort },
      turnAtStart: true,
      points: horizPlan.points,
    })
    const elbows = Object.values(routedHoriz.elements).filter(
      (el): el is RunFitting => el.kind === 'run_fitting' && el.fittingType === 'elbow',
    )
    expect(elbows.length).toBeGreaterThanOrEqual(2)

    // Case B: User drags straight down along Z to 100 mm -> extends straight down with NO elbow error!
    const zPlan = resolveVerticalOpenEndRoute(
      { position: openPos, direction: { x: 0, y: 0, z: -1 } },
      gasSize,
      openPos.z,
      [{ x: openPos.x, y: openPos.y, elevationMm: 100 }],
    )
    expect(zPlan.extendedAlongZ).toBe(true)
    expect(zPlan.elevationMm).toBe(100)

    const routedDown = run(m, {
      type: 'route_run',
      idPrefix: 'gas3',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: gasSize,
      elevationMm: zPlan.elevationMm,
      system: { id: 'sys-gas', kind: 'natural_gas' },
      from: { kind: 'run_end', elementId: vertSeg.id, port: openPort },
      points: zPlan.points,
    })
    const downSeg = Object.values(routedDown.elements).find(
      (el): el is RunSegment => el.kind === 'run_segment' && el.id.startsWith('gas3'),
    )
    expect(downSeg).toBeDefined()
    expect(Math.min(downSeg!.start.z, downSeg!.end.z)).toBeCloseTo(100, 1)

    // Case C: Upward vertical open end auto-rises above open end when dragging horizontally
    const upPlan = resolveVerticalOpenEndRoute(
      { position: { x: 500, y: 500, z: 2400 }, direction: { x: 0, y: 0, z: 1 } },
      gasSize,
      2400,
      [{ x: 1800, y: 500 }],
    )
    expect(upPlan.extendedAlongZ).toBe(false)
    expect(upPlan.elevationMm).toBeGreaterThan(2400 + 200)
  })
})

describe('WS-7b Batch 3 (2): Create similar elevation/level inheritance & 3D mid-segment tee/tap projection', () => {
  test('resolveCreateSimilarRoute inherits exact source elevation and level for BOTH pipes and ducts', () => {
    const oaDuct: RunSegment = {
      id: asElementId('duct-oa-l2'),
      kind: 'run_segment',
      domain: 'duct',
      levelId: asElementId('lvl-2'),
      systemId: asElementId('sys-oa'),
      version: 0,
      authoredRev: {},
      start: { x: 0, y: 0, z: 2895.6 }, // 9.5 ft
      end: { x: 3000, y: 0, z: 2895.6 },
      size: { shape: 'round', diameter: 76.2 },
      flow: 0,
      links: {},
      branches: [],
    }
    const dhwPipe: RunSegment = {
      id: asElementId('pipe-dhw-l2'),
      kind: 'run_segment',
      domain: 'pipe',
      levelId: asElementId('lvl-2'),
      systemId: asElementId('sys-dhw'),
      version: 0,
      authoredRev: {},
      start: { x: 1000, y: 1000, z: 1536.7 }, // 5'-0.5"
      end: { x: 1000, y: 1000, z: 2755.9 }, // 9'-0.5"
      size: { shape: 'pipe', nominalMm: 19.05, material: 'copper' },
      flow: 0,
      links: {},
      branches: [],
    }

    const ductRes = resolveCreateSimilarRoute(oaDuct, DEFAULT_ROUTE)
    expect(typeof ductRes).not.toBe('string')
    if (typeof ductRes !== 'string') {
      expect(ductRes.levelId).toBe('lvl-2')
      expect(ductRes.elevationMm).toBeCloseTo(2895.6, 1)
      expect(ductRes.choices.elevationFt).toBe('9.5')
      expect(ductRes.choices.kind).toBe('duct')
      expect(ductRes.choices.diameterIn).toBe('3')
    }

    const pipeRes = resolveCreateSimilarRoute(dhwPipe, DEFAULT_ROUTE)
    expect(typeof pipeRes).not.toBe('string')
    if (typeof pipeRes !== 'string') {
      expect(pipeRes.levelId).toBe('lvl-2')
      // Vertical segment uses midpoint (2146.3 mm = 7.0417 ft) rather than snapping down to start
      expect(pipeRes.elevationMm).toBeCloseTo((1536.7 + 2755.9) / 2, 1)
      expect(Number(pipeRes.choices.elevationFt)).toBeCloseTo(7.0417, 3)
      expect(pipeRes.choices.kind).toBe('pipe')
      expect(pipeRes.choices.nominalIn).toBe('0.75')
    }
  })

  test('projectPointOntoRunSegment3D picks clicked mid-segment t (horizontal & vertical) and emits valid run_branch tees', () => {
    let m = modelWithLevel()
    // Horizontal 3"Ø duct + vertical 3/4" DHW pipe
    m = run(m, {
      type: 'route_run',
      idPrefix: 'd1',
      levelId: 'lvl-1',
      domain: 'duct',
      size: { shape: 'round', diameter: 152.4 },
      elevationMm: 2743.2,
      system: { id: 'sys-oa', kind: 'outside_air', name: 'Outside Air' },
      points: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
      ],
    })
    m = run(m, {
      type: 'route_run',
      idPrefix: 'dhw1',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 25.4, material: 'copper' },
      elevationMm: 1000,
      system: { id: 'sys-dhw', kind: 'domestic_hot_water', name: 'DHW' },
      points: [
        { x: 5000, y: 0, elevationMm: 1000 },
        { x: 5000, y: 1200, elevationMm: 1000 },
        { x: 5000, y: 1200, elevationMm: 3000 },
      ],
    })
    const ductSeg = Object.values(m.elements).find((el): el is RunSegment => el.kind === 'run_segment' && el.domain === 'duct')!
    const vertPipe = Object.values(m.elements).find(
      (el): el is RunSegment => el.kind === 'run_segment' && el.domain === 'pipe' && Math.abs(el.end.z - el.start.z) > 1000,
    )!

    // Click at x = 2600 along the 4000 mm duct -> must project to ~2600 mm (t ≈ 0.65), NOT jump to start (0)
    const ductProj = projectPointOntoRunSegment3D(ductSeg, { x: 2600, y: 30, z: 2743.2 }, 25.4)
    expect(ductProj.nearestEnd).toBeNull()
    expect(ductProj.t).toBeGreaterThan(0.6)
    expect(ductProj.t).toBeLessThan(0.7)
    expect(ductProj.point.x).toBeCloseTo(2590.8, 0)

    // Mid-duct tap succeeds cleanly at the clicked point
    const tappedDuct = run(m, {
      type: 'route_run',
      idPrefix: 'd-tap',
      levelId: 'lvl-1',
      domain: 'duct',
      size: { shape: 'round', diameter: 101.6 },
      elevationMm: ductProj.point.z,
      system: { id: 'sys-oa', kind: 'outside_air' },
      from: { kind: 'run_branch', segmentId: ductSeg.id },
      points: [
        { x: ductProj.point.x, y: ductProj.point.y },
        { x: ductProj.point.x, y: 1500 },
      ],
    })
    expect(Object.values(tappedDuct.elements).some((el) => el.kind === 'run_segment' && el.id.startsWith('d-tap'))).toBe(true)

    // Click mid-riser on the vertical DHW pipe at z = 2300 mm -> must stay at ~2300 mm, NEVER jumping down to start.z (1000 mm)
    const pipeProj = projectPointOntoRunSegment3D(vertPipe, { x: 5005, y: 1205, z: 2300 }, 25.4)
    expect(pipeProj.isVertical).toBe(true)
    expect(pipeProj.nearestEnd).toBeNull()
    expect(pipeProj.point.z).toBeGreaterThan(2250)
    expect(pipeProj.point.z).toBeLessThan(2350)

    const tappedPipe = run(m, {
      type: 'route_run',
      idPrefix: 'dhw-tap',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 19.05, material: 'copper' },
      elevationMm: pipeProj.point.z,
      system: { id: 'sys-dhw', kind: 'domestic_hot_water' },
      from: { kind: 'run_branch', segmentId: vertPipe.id },
      points: [
        { x: pipeProj.point.x, y: pipeProj.point.y },
        { x: pipeProj.point.x + 1500, y: pipeProj.point.y },
      ],
    })
    const branchPipe = Object.values(tappedPipe.elements).find(
      (el): el is RunSegment => el.kind === 'run_segment' && el.id.startsWith('dhw-tap'),
    )
    expect(branchPipe).toBeDefined()
    expect(branchPipe!.start.z).toBeCloseTo(pipeProj.point.z, 1)
  })
})

describe('WS-7b Batch 3 (3): Angle snap setting (90° / 45° / Free) in snap-grid, RoutePanel, and ribbon', () => {
  beforeEach(() => {
    localStorage.clear()
    setAngleSnap(DEFAULT_ANGLE_SNAP, 'eng-angle')
  })

  test('snap-grid supports 90° / 45° / Free angle snapping, persistence, and cycling', () => {
    expect(ANGLE_SNAP_OPTIONS.map((o) => o.shortLabel)).toEqual(['90°', '45°', 'Free'])
    expect(angleSnapLabel('90')).toBe('90°')
    expect(angleSnapLabel('45')).toBe('45°')
    expect(angleSnapLabel('free')).toBe('Free')

    // 30° raw vector from origin: 90° snaps to +X, 45° snaps to 45° diagonal, Free preserves ~30°
    const raw30 = { x: 866, y: 500 }
    const p90 = snapAngleHeading({ x: 0, y: 0 }, raw30, '90', 25.4)
    expect(p90.y).toBeCloseTo(0, 1)
    expect(p90.x).toBeGreaterThan(800)

    const p45 = snapAngleHeading({ x: 0, y: 0 }, raw30, '45', 25.4)
    expect(Math.abs(p45.x - p45.y)).toBeLessThan(1)

    const pFree = snapAngleHeading({ x: 0, y: 0 }, raw30, 'free', 0)
    expect(Math.atan2(pFree.y, pFree.x) * (180 / Math.PI)).toBeCloseTo(30, 0)

    setAngleSnap('90', 'eng-angle')
    expect(readAngleSnap('eng-angle')).toBe('90')
    expect(cycleAngleSnap('eng-angle')).toBe('45')
    expect(cycleAngleSnap('eng-angle')).toBe('free')
    expect(cycleAngleSnap('eng-angle')).toBe('90')
  })

  test('Angle snap is exposed on Route and Views ribbon tabs and inside RoutePanel', () => {
    const onAngle = jest.fn()
    const tabs = buildingModelRibbon(minimalRibbonCtx({ angleSnap: { mode: '45', set: onAngle } }))

    const routeTab = tabs.find((t) => t.id === 'route')!
    const axisGroup = routeTab.groups.find((g) => g.id === 'axis')!
    const routeAngle = axisGroup.commands.find((c) => c.testId === 'ribbon-angle-snap-route')
    expect(routeAngle).toBeDefined()
    expect(routeAngle?.label).toBe('Angle: 45°')
    routeAngle?.children?.find((c) => c.testId === 'ribbon-angle-route-90')?.run?.()
    expect(onAngle).toHaveBeenCalledWith('90')

    const viewsTab = tabs.find((t) => t.id === 'views')!
    const viewsGraphics = viewsTab.groups.find((g) => g.id === 'graphics')!
    const viewsAngle = viewsGraphics.commands.find((c) => c.testId === 'ribbon-angle-snap-views')
    expect(viewsAngle).toBeDefined()
    expect(viewsAngle?.label).toBe('Angle: 45°')

    render(
      <RoutePanel
        choices={DEFAULT_ROUTE}
        onChange={jest.fn()}
        systems={[]}
        levels={[]}
        levelId={null}
        onLevel={jest.fn()}
        pointCount={0}
        finishBlocked="Click start"
        onFinish={jest.fn()}
        onStop={jest.fn()}
      />,
    )
    expect(screen.getByTestId('route-angle-snap')).toBeInTheDocument()
    expect(screen.getByTestId('route-angle-snap-90')).toBeInTheDocument()
    expect(screen.getByTestId('route-angle-snap-45')).toBeInTheDocument()
    expect(screen.getByTestId('route-angle-snap-free')).toBeInTheDocument()
  })
})

describe('WS-7b Batch 3 (4): 3D right-click Pin / Lock & Unpin / Unlock', () => {
  test('resolve3dPinCommands toggles pin/unpin for MEP elements via set_element_locks and renders in SelectionContextMenu', () => {
    let m = modelWithLevel()
    m = run(m, {
      type: 'route_run',
      idPrefix: 'p-pin',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 25.4, material: 'copper' },
      elevationMm: 2400,
      system: { id: 'sys-dcw', kind: 'domestic_cold_water', name: 'DCW' },
      points: [
        { x: 0, y: 0 },
        { x: 2000, y: 0 },
      ],
    })
    const pipe = Object.values(m.elements).find((el): el is RunSegment => el.kind === 'run_segment')!

    expect(isElementPinnedInModel(m, pipe.id)).toBe(false)
    const pinPlan = resolve3dPinCommands(m, [pipe.id])
    expect(pinPlan.pinned).toBe(false)
    expect(pinPlan.nextLocked).toBe(true)
    expect(pinPlan.label).toBe('Pin / Lock')
    expect(pinPlan.commands).toEqual([{ type: 'set_element_locks', ids: [pipe.id], locked: true }])

    for (const cmd of pinPlan.commands) m = run(m, cmd)
    expect(isElementPinnedInModel(m, pipe.id)).toBe(true)

    const unpinPlan = resolve3dPinCommands(m, [pipe.id])
    expect(unpinPlan.pinned).toBe(true)
    expect(unpinPlan.nextLocked).toBe(false)
    expect(unpinPlan.label).toBe('Unpin / Unlock')
    expect(unpinPlan.commands).toEqual([{ type: 'set_element_locks', ids: [pipe.id], locked: false }])

    for (const cmd of unpinPlan.commands) m = run(m, cmd)
    expect(isElementPinnedInModel(m, pipe.id)).toBe(false)

    const onPin = jest.fn()
    render(
      <SelectionContextMenu
        at={{ x: 80, y: 90 }}
        onClose={jest.fn()}
        selectionLabel='1" DCW pipe'
        onCrop={jest.fn()}
        onNewView={jest.fn()}
        visibility={{
          hideElement: { label: 'Hide in this view', blocked: null, run: jest.fn() },
          hideCategory: { label: 'Hide category (Pipe) in this view', blocked: null, run: jest.fn() },
        }}
        pin={{ pinned: false, label: 'Pin / Lock', blocked: null, run: onPin }}
      />,
    )
    const pinItem = screen.getByTestId('context-pin-element')
    expect(pinItem).toHaveTextContent('Pin / Lock')
    fireEvent.click(pinItem)
    expect(onPin).toHaveBeenCalledTimes(1)
  })

  test('unpinning clears whichever locks each element holds, and pinning leaves pinned elements alone, in one step each', () => {
    const wall = (elementId: string, y: number): Command => ({ type: 'create_element', kind: 'wall', elementId, levelId: 'lvl-1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: 0, y }, end: { x: 6000, y } } })
    const base = [wall('free', 0), wall('own', 2000), wall('menu', 4000), wall('both', 6000)].reduce(run, modelWithLevel())
    const issued = { state: 'issued', reason: 'Issued for permit' } as const
    const locked = [
      { type: 'lock_elements', elementIds: ['own', 'both'], ...issued },
      { type: 'set_element_locks', ids: ['menu', 'both'], locked: true },
    ].reduce((m, c) => run(m, c as Command), base)
    const toggle = (m: ModelState, ids: string[]) => {
      const { commands } = resolve3dPinCommands(m, ids)
      expect(commands).toHaveLength(1)
      return commands.reduce(run, m)
    }
    const pinned = (m: ModelState) => ['free', 'own', 'menu', 'both'].filter((id) => isElementPinnedInModel(m, id))

    expect(pinned(toggle(locked, ['menu']))).toEqual(['own', 'both'])
    expect(pinned(toggle(locked, ['both']))).toEqual(['own', 'menu'])
    expect(pinned(toggle(locked, ['own', 'menu', 'both', 'gone']))).toEqual([])

    const all = toggle(locked, ['free', 'own', 'menu', 'both'])
    expect(pinned(all)).toEqual(['free', 'own', 'menu', 'both'])
    expect(all.elements.own).toMatchObject({ locked: issued })
    expect(all.elements.menu).not.toHaveProperty('locked')
    expect(pinned(toggle(all, ['free', 'own', 'menu', 'both']))).toEqual([])
    expect(resolve3dPinCommands(locked, ['gone']).commands).toEqual([])
  })

  test('a selection larger than one edit step takes is still pinned and unpinned in one step', () => {
    const ids = Array.from({ length: MAX_ELEMENT_IDS_PER_EDIT + 1 }, (_, i) => `w-${i}`)
    const wall = run(modelWithLevel(), { type: 'create_element', kind: 'wall', elementId: 'w-0', levelId: 'lvl-1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } })
    const free = { ...wall, elements: Object.fromEntries(ids.map((id) => [id, { ...wall.elements['w-0'], id }])) } as ModelState
    const toggle = (m: ModelState) => {
      const { commands } = resolve3dPinCommands(m, ids)
      expect(commands).toHaveLength(1)
      expect(commands.map((c) => commandSchema.safeParse(c).error)).toEqual([undefined])
      return commands.reduce(run, m)
    }
    const pinned = (m: ModelState) => ids.filter((id) => isElementPinnedInModel(m, id)).length
    const own = toggle(free)
    expect(pinned(own)).toBe(ids.length)
    const both = [ids.slice(0, MAX_ELEMENT_IDS_PER_EDIT), ids.slice(MAX_ELEMENT_IDS_PER_EDIT)].reduce((m, part) => run(m, { type: 'set_element_locks', ids: part, locked: true }), own)
    expect(pinned(toggle(both))).toBe(0)
  })
})

describe('WS-7b Batch 3 (5): Undo history survives view/sheet switches after deleting parts', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  test('persisted undo stack retains delete_elements revisions across view switches and session reloads, isolated by model/actor', () => {
    writePersistedUndoHistory('model-showcase', 'avery', {
      undoStack: [
        { revision: 12, label: 'delete WH-1', seq: 1 },
        { revision: 13, label: 'delete WH-2', seq: 2 },
      ],
      redoStack: [],
      undoSeq: 2,
    })

    // Simulate switching views/sheets or re-attaching session on the same model
    const restored = readPersistedUndoHistory('model-showcase', 'avery')
    expect(restored.undoStack).toEqual([
      { revision: 12, label: 'delete WH-1', seq: 1 },
      { revision: 13, label: 'delete WH-2', seq: 2 },
    ])
    expect(restored.undoSeq).toBe(2)

    // Different branch/model stays isolated
    expect(readPersistedUndoHistory('model-showcase~branch-2', 'avery').undoStack).toEqual([])

    clearPersistedUndoHistory('model-showcase', 'avery')
    expect(readPersistedUndoHistory('model-showcase', 'avery').undoStack).toEqual([])
  })
})

describe('WS-7b Batch 3 (6): 2D pipe/duct tag slides smoothly along host segment (not pinned to midpoint)', () => {
  test('projectTagOntoRunSegment and computeRunTagSlideCommand slide smoothly along any t ∈ [0,1] without bogus midpoint leader', () => {
    let m = modelWithLevel()
    m = run(m, {
      type: 'route_run',
      idPrefix: 'p-slide',
      levelId: 'lvl-1',
      domain: 'pipe',
      size: { shape: 'pipe', nominalMm: 50.8, material: 'copper' },
      elevationMm: 2400,
      system: { id: 'sys-dcw', kind: 'domestic_cold_water', name: 'DCW' },
      points: [
        { x: 0, y: 0 },
        { x: 10000, y: 0 }, // 10 m long pipe
      ],
    })
    const pipe = Object.values(m.elements).find((el): el is RunSegment => el.kind === 'run_segment')!

    // Paper geometry test: 0 -> 200 mm long segment on paper; midpoint is at x = 100 mm.
    // Dragging to x = 170 mm (70 mm from midpoint, only 2 mm perpendicular!) must STILL be alongSegment = true!
    const nearEnd = projectTagOntoRunSegment({ x: 0, y: 50 }, { x: 200, y: 50 }, { x: 170, y: 52 })
    expect(nearEnd.alongSegment).toBe(true)
    expect(nearEnd.t).toBeCloseTo(0.85, 2)
    expect(nearEnd.perpDist).toBeCloseTo(2, 2)

    // Pulling 18 mm perpendicular away from the segment enables a leader anchored at closest point (t = 0.25), NOT midpoint
    const pulledAway = projectTagOntoRunSegment({ x: 0, y: 50 }, { x: 200, y: 50 }, { x: 50, y: 68 })
    expect(pulledAway.alongSegment).toBe(false)
    expect(pulledAway.t).toBeCloseTo(0.25, 2)
    expect(pulledAway.closest).toEqual({ x: 50, y: 50 })

    // Full command computation on a real ViewOnPaper
    const planView: ViewElement = {
      id: asElementId('v-plumb-slide'),
      kind: 'view',
      name: 'Level 1 Plumbing',
      viewType: 'floor_plan',
      version: 0,
      authoredRev: {},
      cropMin: { x: -1000, y: -2000 },
      cropMax: { x: 12000, y: 2000 },
      props: { level: 'L1', scale: 48 },
    }
    const modelWithView: ModelState = { ...m, elements: { ...m.elements, [planView.id]: planView } }
    const vop = viewOnPaper(modelWithView, planView, {
      center: { x: 170, y: 80 },
      size: { x: 300, y: 120 },
      modelCenter: { x: 5500, y: 0 },
      scale: 48,
    })

    // Slide an existing pipe tag near t = 0.85 along the 10 m pipe (x = 8500 mm, y = 0)
    const alongPaper = modelToPaperPoint(vop, { x: 8500, y: 0, z: 2400 })
    const dropAlong = { x: alongPaper.x, y: alongPaper.y + 1 }
    const existingTag: DrawingItem = {
      id: asElementId('tag-pipe-1'),
      kind: 'drawing_item',
      ownerId: planView.id,
      shape: 'tag',
      points: [{ x: 5000, y: 0 }],
      version: 0,
      authoredRev: {},
      tag: { elementId: pipe.id, template: 'pipe_size', leader: true, leaderOverride: true, elbow: 'auto' },
    }
    const slideRes = computeRunTagSlideCommand(modelWithView, vop, pipe.id, dropAlong, existingTag)
    expect(slideRes).not.toBeNull()
    expect(slideRes?.alongSegment).toBe(true)
    expect(slideRes?.leader).toBe(false)
    expect(slideRes?.t).toBeGreaterThan(0.8)
    expect(slideRes?.command.type).toBe('update_drawing_item')
    if (slideRes?.command.type === 'update_drawing_item') {
      expect(slideRes.command.points?.[0]?.x).toBeGreaterThan(8000)
      expect(slideRes.command.tag?.leader).toBe(false)
    }
  })
})

describe('WS-7b Batch 3 (7): Full view settings available when editing a viewport on a sheet', () => {
  test('section and elevation cuts use the active sheet or printed plan before the first floor plan', () => {
    const first: ViewElement = {
      id: asElementId('water'), kind: 'view', name: 'Water', viewType: 'floor_plan',
      cropMin: { x: 0, y: 0 }, cropMax: { x: 10000, y: 10000 },
      version: 0, authoredRev: {}, props: { discipline: 'plumbing' },
    }
    const plan: ViewElement = { ...first, id: asElementId('air'), name: 'Air', props: { discipline: 'mechanical' } }
    const sheet: Sheet = {
      id: asElementId('sheet'), kind: 'sheet', number: 'M-1', title: 'Air',
      version: 0, authoredRev: {}, viewIds: [plan.id],
    }
    const views = [first, plan]
    const activated = resolveActiveInspectedView(null, sheet, plan.id, views)
    expect(planForVerticalView(activated, views)).toBe(plan)
    expect(planForVerticalView(plan, views)).toBe(plan)
    const ceiling: ViewElement = { ...plan, viewType: 'ceiling_plan' }
    expect(planForVerticalView(ceiling, [first, ceiling])).toBe(ceiling)
    expect(planForVerticalView({ ...plan, viewType: 'section' }, views)).toBe(first)
    expect(planForVerticalView(null, views)).toBe(first)
    expect(planForVerticalView(null, [])).toBeUndefined()
  })

  test('resolveActiveInspectedView resolves live on-sheet viewport ViewElement and renders full ViewPropertiesPanel', () => {
    const model = modelWithLevel()
    const planView: ViewElement = {
      id: asElementId('v-p101'),
      kind: 'view',
      name: 'Level 1 Domestic Water Plan',
      viewType: 'floor_plan',
      version: 0,
      authoredRev: {},
      cropMin: { x: 0, y: 0 },
      cropMax: { x: 10000, y: 10000 },
      props: { level: 'L1', scale: 48, discipline: 'plumbing', visualStyle: 'hidden_line', hiddenLineCategories: ['pipe'] },
    }
    const sheet: Sheet = {
      id: asElementId('sh-p101'),
      kind: 'sheet',
      number: 'P-101',
      title: 'PLUMBING PLAN',
      viewIds: [],
      version: 0,
      authoredRev: {},
    }
    const elements = { ...model.elements, [planView.id]: planView, [sheet.id]: sheet }

    // Editing viewport directly on sheet (`openView = null`, `openSheet = sheet`, `sheetModelView = planView.id`)
    const onSheet = resolveActiveInspectedView(null, sheet, planView.id, [planView], elements)
    expect(onSheet?.id).toBe(planView.id)
    expect(onSheet?.props?.discipline).toBe('plumbing')

    // Not editing any viewport on sheet -> null
    expect(resolveActiveInspectedView(null, sheet, null, [planView], elements)).toBeNull()

    // Full ViewPropertiesPanel renders all view controls (discipline, hidden-line categories, etc.) for on-sheet editing
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <ViewPropertiesPanel
            elements={elements}
            view={onSheet!}
            canEdit
            blockedReason=""
            submit={jest.fn(() => null)}
            display="drawing"
            onDisplay={jest.fn()}
            onRename={jest.fn()}
            references={[]}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    expect(screen.getByTestId('vp-open-visibility-graphics')).toBeInTheDocument()
  })
})
