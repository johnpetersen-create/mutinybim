import {
  anchorInView,
  DEFAULT_SETTINGS,
  drawDimension,
  enlargedPlanCommands,
  modelToPaper,
  paperToModel,
  turnedFrame,
  planCommit,
  withUpgradePolicy,
  type Command,
  type DrawingItem,
  type ModelState,
  type Primitive,
  type Vec2,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { annotationBox, buildGraphicsSnapIndex, dimensionFromDrag, movedDimension, snapPoints, snapToGraphics } from '../src/editor/views-sheets/annotation-tools'
import { annotationGrips, gripCommand } from '../src/editor/views-sheets/draft/grips'

let seq = 0
function emptyModel(): ModelState {
  return { modelId: 'm-callout-editor', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }
}

function runAll(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model
  for (const cmd of cmds) {
    const res = withUpgradePolicy(
      () => true,
      () =>
        planCommit(
          cur,
          [],
          { idempotencyKey: `ce-${++seq}`, baseRevision: cur.revision, actor: { id: 'tester', name: 'Tester', kind: 'human' }, command: cmd },
          () => '2026-11-22T00:00:00.000Z',
        ),
    )
    if (!res.ok) throw new Error(`Command ${cmd.type} refused: ${res.error.code} — ${res.error.message}`)
    cur = res.model
  }
  return cur
}

const FT = 304.8
const pt = (xFt: number, yFt: number): Vec2 => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) })

// 1:100 paper transform (100 model mm = 1 paper mm, y flipped)
const toPaper = (p: Vec2): Vec2 => ({ x: p.x / 100, y: 200 - p.y / 100 })
const toStored = (p: Vec2): Vec2 => ({ x: p.x * 100, y: (200 - p.y) * 100 })

describe('Revit-style callout grips, live crop sync, and graphics snapping', () => {
  test('rectangular callout emits 4 corner + 4 edge + 1 head grip and dragging an edge syncs the enlarged plan crop', () => {
    let m = emptyModel()
    m = runAll(m, [
      { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
      { type: 'create_view', viewId: 'v-plan', name: 'Level 1 Plan', viewType: 'floor_plan', crop: { min: pt(-2, -2), max: pt(30, 30) }, props: { level: 'Level 1', scale: 96 } },
    ])
    const init = enlargedPlanCommands(m, {
      parentViewId: 'v-plan',
      viewId: 'v-enlarged',
      calloutId: 'co-rect',
      name: 'Enlarged Restroom',
      box: { min: pt(0, 0), max: pt(12, 10) },
      scale: 48,
    })
    if (typeof init === 'string') throw new Error(init)
    m = runAll(m, init)

    const view = m.elements['v-plan'] as ViewElement
    const item = m.elements['co-rect'] as DrawingItem
    const grips = annotationGrips(m, view, item, toPaper)
    expect(grips.filter((g) => g.kind === 'callout-corner')).toHaveLength(4)
    expect(grips.filter((g) => g.kind === 'callout-edge')).toHaveLength(4)
    expect(grips.filter((g) => g.kind === 'callout-head')).toHaveLength(1)

    // Drag the east edge grip (`e1`) out from 12' to 18'
    const eastGrip = grips.find((g) => g.key === 'e1')!
    const cmd = gripCommand({ model: m, view, item, grip: eastGrip, to: toPaper(pt(18, 5)), snap: null, toPaper, toStored })
    expect(cmd).not.toBeNull()
    expect(typeof cmd).toBe('object')
    if (!cmd || typeof cmd === 'string') throw new Error('expected command')
    expect(cmd.type).toBe('batch_documents')
    m = runAll(m, [cmd])

    const updatedEnlarged = m.elements['v-enlarged'] as ViewElement
    expect(updatedEnlarged.cropMax.x).toBeCloseTo(18 * FT, 0)
  })

  test('polygonal L-shape callout emits vertex grips and dragging a vertex updates both boundary and cropPolygon', () => {
    let m = emptyModel()
    m = runAll(m, [
      { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
      { type: 'create_view', viewId: 'v-plan', name: 'Level 1 Plan', viewType: 'floor_plan', crop: { min: pt(-2, -2), max: pt(30, 30) }, props: { level: 'Level 1', scale: 96 } },
    ])
    const poly = [pt(0, 0), pt(16, 0), pt(16, 8), pt(10, 8), pt(10, 14), pt(0, 14)]
    const init = enlargedPlanCommands(m, {
      parentViewId: 'v-plan',
      viewId: 'v-enlarged',
      calloutId: 'co-l',
      name: 'Enlarged Wet Core',
      polygon: poly,
      scale: 48,
    })
    if (typeof init === 'string') throw new Error(init)
    m = runAll(m, init)

    const view = m.elements['v-plan'] as ViewElement
    const item = m.elements['co-l'] as DrawingItem
    const grips = annotationGrips(m, view, item, toPaper)
    expect(grips.filter((g) => g.kind === 'callout-vertex')).toHaveLength(6)
    expect(grips.filter((g) => g.kind === 'callout-head')).toHaveLength(1)

    // Drag vertex 1 from (16', 0) to (20', 0)
    const v1 = grips.find((g) => g.key === 'v1')!
    const cmd = gripCommand({ model: m, view, item, grip: v1, to: toPaper(pt(20, 0)), snap: null, toPaper, toStored })
    if (!cmd || typeof cmd === 'string') throw new Error('expected command')
    m = runAll(m, [cmd])
    const updatedCallout = m.elements['co-l'] as DrawingItem
    const updatedView = m.elements['v-enlarged'] as ViewElement
    expect(updatedCallout.callout?.boundary?.[1]?.x).toBeCloseTo(20 * FT, 0)
    expect(updatedView.props?.cropPolygon?.[1]?.x).toBeCloseTo(20 * FT, 0)
  })

  test('graphics snap index snaps to wall outer face corners, wall face segments, and grid intersections', () => {
    let m = emptyModel()
    m = runAll(m, [
      { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
      {
        type: 'add_architecture',
        levelId: 'L1',
        walls: [{ wallId: 'w1', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, heightMm: 3000, thicknessMm: 200 }],
        openings: [],
        rooms: [],
        casework: [],
      },
      { type: 'create_element', elementId: 'g-a', levelId: 'L1', kind: 'grid', label: 'A', placement: { kind: 'line', start: { x: 3000, y: -1000 }, end: { x: 3000, y: 5000 } } },
      { type: 'create_element', elementId: 'g-1', levelId: 'L1', kind: 'grid', label: '1', placement: { kind: 'line', start: { x: -1000, y: 2000 }, end: { x: 7000, y: 2000 } } },
      { type: 'create_view', viewId: 'v-plan', name: 'Level 1 Plan', viewType: 'floor_plan', crop: { min: { x: -1000, y: -1000 }, max: { x: 7000, y: 5000 } }, props: { level: 'Level 1', scale: 96 } },
    ])

    const view = m.elements['v-plan'] as ViewElement
    const index = buildGraphicsSnapIndex(m, view, toPaper)

    // 1. Near wall north face corner (0, +100 mm)
    const wallCornerNear = toPaper({ x: 40, y: 130 })
    const cornerHit = snapToGraphics(index, wallCornerNear, 3)
    expect(cornerHit).not.toBeNull()
    expect(cornerHit!.label).toBe('wall corner')
    expect(toStored(cornerHit!.at).y).toBeCloseTo(100, 0)

    // 2. Near grid intersection A × 1 at (3000, 2000)
    const gridNear = toPaper({ x: 3050, y: 1960 })
    const gridHit = snapToGraphics(index, gridNear, 3)
    expect(gridHit).not.toBeNull()
    expect(gridHit!.kind).toBe('intersection')
    expect(gridHit!.label).toBe('grid intersection')
    expect(toStored(gridHit!.at).x).toBeCloseTo(3000, 0)
    expect(toStored(gridHit!.at).y).toBeCloseTo(2000, 0)

    // 3. Near mid-wall outer face at (4500, +150) -> snaps onto wall face at y = +100
    const wallFaceNear = toPaper({ x: 4500, y: 160 })
    const faceHit = snapToGraphics(index, wallFaceNear, 3)
    expect(faceHit).not.toBeNull()
    expect(faceHit!.kind).toBe('edge')
    expect(faceHit!.label).toBe('wall face')
    expect(toStored(faceHit!.at).y).toBeCloseTo(100, 0)
  })
})

test.each([
  { viewType: 'floor_plan', snaps: true },
  { viewType: 'ceiling_plan', snaps: true },
  { viewType: 'section', snaps: false },
  { viewType: 'elevation', snaps: false },
] as const)('never offers the plan positions of walls, grids and columns in a section or elevation ($viewType)', ({ viewType, snaps }) => {
  const m = runAll(emptyModel(), [
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    {
      type: 'add_architecture',
      levelId: 'L1',
      walls: [{ wallId: 'w1', start: { x: 4000, y: 2000 }, end: { x: 4000, y: 4000 }, heightMm: 3000, thicknessMm: 200 }],
      openings: [{ openingId: 'd1', wallId: 'w1', kind: 'door', offsetMm: 500, widthMm: 900, heightMm: 2100 }],
      rooms: [],
      casework: [],
    },
    { type: 'create_element', elementId: 'g-a', levelId: 'L1', kind: 'grid', label: 'A', placement: { kind: 'line', start: { x: 1000, y: -1000 }, end: { x: 1000, y: 5000 } } },
    { type: 'create_element', elementId: 'c1', levelId: 'L1', kind: 'column', placement: { kind: 'point', position: { x: 6000, y: 1000 } }, size: { widthMm: 300, depthMm: 300, heightMm: 3000 } },
    {
      type: 'create_view', viewId: 'v', name: 'View', viewType, crop: { min: { x: -1000, y: -1000 }, max: { x: 7000, y: 5000 } },
      props: { scale: 100, level: 'Level 1', ...(snaps ? {} : { section: { start: { x: -1200, y: 0 }, end: { x: 7000, y: 0 }, direction: 1, depthMm: 6000 } }) },
    },
  ])
  const view = m.elements['v'] as ViewElement
  const index = buildGraphicsSnapIndex(m, view, toPaper)
  const near = (p: Vec2) => snapToGraphics(index, toPaper(p), 0.5)?.label ?? null
  // Read as a section, 4000 is a height, a meter above the top of this wall.
  expect(near({ x: 4000, y: 4000 })).toBe(snaps ? 'wall centerline end' : null)
  expect(near({ x: 1000, y: 3000 })).toBe(snaps ? 'grid A' : null)
  expect(near({ x: 6150, y: 1150 })).toBe(snaps ? 'column corner' : null)
  // A door is projected onto the cut, so a section and an elevation keep it.
  const door = anchorInView(m, view, { elementId: 'd1', anchor: 'mid' })
  expect(door && near(door)).toBe('door')
  // So are the points a dimension follows: the wall starts and ends 4000 + 1200 along the cut.
  const wallEnds = snapPoints(m, view, [], toPaper).filter((p) => p.ref.elementId === 'w1' && (p.ref.anchor === 'start' || p.ref.anchor === 'end')).map((p) => toStored(p.at).x)
  expect(wallEnds.map(Math.round)).toEqual(snaps ? [4000, 4000] : [5200, 5200])
  const level = m.elements['L1']
  if (level?.kind !== 'level') throw new Error('Missing level')
  const upper = { ...m, elements: { ...m.elements, L1: { ...level, elevationMm: 3150 } } }
  const start = snapPoints(upper, view, [], toPaper).find(p => p.ref.elementId === 'w1' && p.ref.anchor === 'start')
  expect(start && Math.round(toStored(start.at).y)).toBe(snaps ? 2000 : 3150)
})

test.each(['section', 'elevation'] as const)('a stored %s with no cut line draws none of the model, so it offers none of its points', (viewType) => {
  const m = runAll(emptyModel(), [
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    { type: 'create_element', elementId: 'w1', levelId: 'L1', kind: 'wall', placement: { kind: 'line', start: { x: 4000, y: 2000 }, end: { x: 4000, y: 4000 } }, size: { heightMm: 3000, thicknessMm: 200 } },
    { type: 'create_view', viewId: 'v', name: 'Plan', viewType: 'floor_plan', crop: { min: { x: 0, y: 0 }, max: { x: 7000, y: 5000 } }, props: { scale: 100, level: 'Level 1' } },
  ])
  const view = { ...(m.elements['v'] as ViewElement), viewType }
  expect(snapPoints(m, view, [], toPaper)).toEqual([])
  expect(buildGraphicsSnapIndex(m, view, toPaper)).toEqual({ points: [], segments: [] })
})

test('classifies a drag by the plan axes after snapping on a turned view', () => {
  const frame = turnedFrame({ x: 100, y: 100 }, { min: pt(-2, -2), max: pt(16, 16) }, 48, -30)
  const a = { at: modelToPaper(frame, { x: 0, y: 0 }), snap: null }
  const drag = (at: Vec2) => dimensionFromDrag(a, { at: a.at, snap: { at, ref: { elementId: 'grid', anchor: 'end' }, label: 'Grid end' } }, p => paperToModel(frame, p)).dim
  expect(drag({ x: a.at.x + 2500 / 48, y: a.at.y }).kind).toBe('aligned')
  expect(drag(modelToPaper(frame, { x: 2500, y: 0 }))).toMatchObject({ kind: 'linear', direction: 'horizontal' })
  expect(drag(modelToPaper(frame, { x: 0, y: 2500 }))).toMatchObject({ kind: 'linear', direction: 'vertical' })
})

test.each(['horizontal', 'vertical'] as const)('selects and drags a turned dimension along its printed normal (%s)', direction => {
  const crop = { min: pt(-2, -2), max: pt(16, 16) }
  const end = direction === 'horizontal' ? { x: 2500, y: 0 } : { x: 0, y: 2500 }
  const model = runAll(emptyModel(), [
    { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
    { type: 'create_view', viewId: 'plan', name: 'Plan', viewType: 'floor_plan', crop, props: { level: 'Level 1', scale: 48, orientation: 'working_angle', workingAngleDeg: 30 } },
    { type: 'add_drawing_item', itemId: 'dim', ownerId: 'plan', shape: 'dimension', points: [pt(0, 0), end], dim: { kind: 'linear', direction, offsetMm: 8 } },
  ])
  const { plan, dim } = model.elements
  if (plan?.kind !== 'view' || dim?.kind !== 'drawing_item') throw new Error('Missing plan dimension')
  const frame = turnedFrame({ x: 100, y: 100 }, crop, 48, -30)
  const project = (p: Vec2) => modelToPaper(frame, p)
  const prims: Primitive[] = []
  drawDimension({ model, view: plan, toPaper: project, scale: 48, prims }, dim)
  const line = prims.find(p => p.kind === 'line' && Math.abs(Math.hypot(p.a.x - p.b.x, p.a.y - p.b.y) * 48 - 2500) < 0.01)
  const grip = annotationGrips(model, plan, dim, project).find(g => g.kind === 'dim-offset')
  const box = annotationBox(model, plan, dim, project)
  if (line?.kind !== 'line' || !grip || !box) throw new Error('Missing line, offset handle or click target')
  expect(grip.at.x).toBeCloseTo((line.a.x + line.b.x) / 2)
  expect(grip.at.y).toBeCloseTo((line.a.y + line.b.y) / 2)
  for (const p of [line.a, line.b]) {
    expect(p.x).toBeGreaterThanOrEqual(box.x)
    expect(p.x).toBeLessThanOrEqual(box.x + box.w)
    expect(p.y).toBeGreaterThanOrEqual(box.y)
    expect(p.y).toBeLessThanOrEqual(box.y + box.h)
  }
  const normal = direction === 'horizontal' ? { x: -0.5, y: Math.sqrt(3) / 2 } : { x: -Math.sqrt(3) / 2, y: -0.5 }
  const to = { x: grip.at.x + 4 * normal.x, y: grip.at.y + 4 * normal.y }
  expect(movedDimension(model, plan, dim, project, grip.at, to)?.offsetMm).toBe(12)
  const cmd = gripCommand({ model, view: plan, item: dim, grip, to, snap: null, toPaper: project, toStored: p => paperToModel(frame, p) })
  expect(cmd).toMatchObject({ type: 'update_drawing_item', dim: { offsetMm: 12 } })
})

test('a wide label clears a short sloping dimension without rising past its high end', () => {
  const model = runAll(emptyModel(), [
    { type: 'create_view', viewId: 's', name: 'Detail', viewType: 'detail' },
    { type: 'add_drawing_item', itemId: 'dim', ownerId: 's', shape: 'dimension', points: [{ x: 40, y: 50 }, { x: 44, y: 43 }], dim: { kind: 'aligned', offsetMm: 0, textOverride: 'MINIMUM CLEAR' } },
  ])
  const { dim: item, s: view } = model.elements
  if (item?.kind !== 'drawing_item' || view?.kind !== 'view') throw new Error('Missing dimension')
  const prims: Primitive[] = []
  drawDimension({ model, view, scale: 1, toPaper: p => p, prims }, item)
  const label = prims.find(p => p.kind === 'text')
  expect(label?.at.y).toBeCloseTo(43 - 1.2)
})

test.each([
  { kind: 'radial', points: [{ x: 90, y: 50 }, { x: 40, y: 50 }], offsetMm: 0 },
  { kind: 'diameter', points: [{ x: 90, y: 50 }, { x: 40, y: 50 }], offsetMm: 0 },
  { kind: 'aligned', points: [{ x: 40, y: 50 }, { x: 48, y: 30 }], offsetMm: 0 },
  { kind: 'angular', points: [{ x: 90, y: 50 }, { x: 82, y: 44 }, { x: 82, y: 56 }], offsetMm: 12 },
  { kind: 'arc_length', points: [{ x: 90, y: 50 }, { x: 50, y: 20 }, { x: 50, y: 80 }], offsetMm: 0 },
] as const)('the selection target contains the printed $kind label', ({ kind, points, offsetMm }) => {
  const model = runAll(emptyModel(), [
    { type: 'create_view', viewId: 's', name: 'Detail', viewType: 'detail' },
    { type: 'add_drawing_item', itemId: 'dim', ownerId: 's', shape: 'dimension', points: [...points], dim: { kind, offsetMm, textOverride: 'MINIMUM CLEAR', style: { textSizeMm: 4 } } },
  ])
  const { dim: item, s: view } = model.elements
  if (item?.kind !== 'drawing_item' || view?.kind !== 'view') throw new Error('Missing dimension')
  const [label] = drawDimension({ model, view, scale: 1, toPaper: p => p, prims: [] }, item)
  const box = annotationBox(model, view, item, p => p)
  if (!label || !box) throw new Error('Missing dimension label or selection target')
  expect(box.x).toBeLessThanOrEqual(label.min.x)
  expect(box.y).toBeLessThanOrEqual(label.min.y)
  expect(box.x + box.w).toBeGreaterThanOrEqual(label.max.x - 1e-6)
  expect(box.y + box.h).toBeGreaterThanOrEqual(label.max.y - 1e-6)
})
