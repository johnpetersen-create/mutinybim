/** @jest-environment node */
import { catalogTarget, placementHint } from '../src/editor/parts-list/placement-target'
import { placeSurfaceNow } from '../src/editor/place-planned-live'

const level1 = { id: 'level-1', name: 'First floor', viewType: 'floor_plan' } as const
const level2 = { id: 'level-2', name: 'Second floor lights', viewType: 'ceiling_plan' } as const
const schedule = { id: 'schedule', name: 'Panel schedule', viewType: 'schedule' } as const
const removed = { ...level1, id: 'removed', deleted: true }
const view = (id: string) => ({ kind: 'view', id } as const)
const frame = (viewId: string, x: number) => ({ viewId, size: { x, y: 200 } })
const sheet = {
  open: { kind: 'sheet', id: 'sheet' },
  active: placeSurfaceNow({ openKind: 'sheet', view: null, showDrawing: true, sheetLabel: 'A-101' }),
  tabs: [view(level1.id), view(level2.id), view(schedule.id)],
  recentPlanIds: [level1.id, level2.id],
  views: [level1, level2, schedule, removed],
  frames: [frame(level2.id, 400)],
} as const

it('keeps placement on active 3D, live and printed plans, and an active viewport without a camera reset', () => {
  const active = placeSurfaceNow({ openKind: 'model', modelMode: '3d', view: null, showDrawing: false, sheetLabel: null })
  expect(catalogTarget({ ...sheet, open: { kind: 'model', mode: '3d' }, active })).toEqual({ item: null, label: '3D model' })
  for (const showDrawing of [false, true]) {
    const live = placeSurfaceNow({ openKind: 'view', view: level2, showDrawing, sheetLabel: null })
    expect(catalogTarget({ ...sheet, open: view(level2.id), active: live })).toEqual({ item: null, label: level2.name })
  }
  const viewport = placeSurfaceNow({ openKind: 'sheet', view: null, showDrawing: true, sheetLabel: 'A-101', sheetView: level2 })
  expect(catalogTarget({ ...sheet, active: viewport })).toEqual({ item: null, label: 'Second floor lights on A-101' })
})

it('prefers visit order over tab order and never resurrects closed or removed tabs', () => {
  expect(catalogTarget(sheet)).toEqual({ item: view(level1.id), label: level1.name })
  expect(catalogTarget({ ...sheet, recentPlanIds: [] }).item).toEqual(view(level2.id))
  expect(catalogTarget({ ...sheet, tabs: [view(level2.id), view(removed.id)], recentPlanIds: [removed.id, level1.id] }).item).toEqual(view(level2.id))
})

it('opens the largest compatible plan on a sheet even when the largest viewport is a schedule', () => {
  const frames = [frame(schedule.id, 600), frame(removed.id, 500), frame(level2.id, 60), frame(level1.id, 300)]
  expect(catalogTarget({ ...sheet, tabs: [], frames })).toEqual({ item: view(level1.id), label: level1.name })
})

it('bypasses an obscured model on Project Hub and falls back to the free camera only without a suitable plan', () => {
  const covered = { ...sheet, open: { kind: 'hub', section: 'versions' }, active: { canPlace: true, label: '3D model' } } as const
  expect(catalogTarget(covered).item).toEqual(view(level1.id))
  expect(catalogTarget({ ...covered, tabs: [] })).toEqual({ item: { kind: 'model', mode: 'plan' }, label: 'Top-down plan' })
  expect(catalogTarget({ ...sheet, tabs: [], frames: [frame(schedule.id, 800)] }).item).toEqual({ kind: 'model', mode: 'plan' })
})

test('placement identifies the family even when the selected size is just a number', () => {
  const hint = (typeName: string) => placementHint({ familyName: 'Supply cabinet', typeName })
  expect(hint('600')).toContain('Supply cabinet · 600')
  expect(hint('Standard')).toContain('place Supply cabinet.')
  expect(hint('Supply cabinet')).toBe(hint('Standard'))
})

test('an unavailable WebGL viewer uses a printable plan even without a recent tab', () => {
  const input = { ...sheet, drawingOnly: true, frames: [], tabs: [], active: { canPlace: true, label: 'Model' } }
  expect(catalogTarget({ ...input, open: { kind: 'model', mode: '3d' } }).item).toEqual(view(level1.id))
  expect(catalogTarget({ ...input, open: view(level2.id) }).item).toEqual(view(level2.id))
  expect(catalogTarget({ ...input, frames: [frame(level2.id, 200)], active: sheet.active }).item).toEqual(view(level2.id))
})
