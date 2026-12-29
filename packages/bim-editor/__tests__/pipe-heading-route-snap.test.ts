import { ROUTING_PIPE_HEADINGS_FEATURE, legalRunAngles, snapRouteWaypoint, type ModelState } from '@permitzip/bim-kernel'
import { resolveRoutePoint } from '../src/editor/route-axis'
import { effectiveRouteSystem, routeSystemAngles } from '../src/editor/route-system-angles'
import type { RouteSpec } from '../src/editor/model-session'

const spec: RouteSpec = {
  domain: 'pipe', levelId: 'L1', elevationMm: 2000, riseStyle: 'vertical',
  size: { shape: 'pipe', nominalMm: 25.4, material: 'copper' },
  system: { id: 'ordinary', kind: 'domestic_cold_water' },
}
const model = { elements: {
  ordinary: { id: 'ordinary', kind: 'mep_system', systemKind: 'domestic_cold_water' },
  skew: { id: 'skew', kind: 'mep_system', systemKind: 'domestic_cold_water', design: { pipe: { planHeadings: 'any' } } },
  reset: { id: 'reset', kind: 'mep_system', systemKind: 'domestic_cold_water', design: { pipe: { planHeadings: null } } },
} } as unknown as Pick<ModelState, 'elements'>
const features = [ROUTING_PIPE_HEADINGS_FEATURE]
const raw = { x: 4000, y: 4000 * Math.tan(10 * Math.PI / 180) }

it('uses source, then target, then selected system and refuses unsupported peer policy', () => {
  expect(effectiveRouteSystem(model, spec, 'skew', 'ordinary').id).toBe('skew')
  expect(routeSystemAngles(model, spec, features, 'skew', 'ordinary').arbitraryHeadings).toBe(true)
  expect(routeSystemAngles(model, spec, features, 'ordinary', 'skew').arbitraryHeadings).not.toBe(true)
  expect(routeSystemAngles(model, spec, features, undefined, 'skew').arbitraryHeadings).toBe(true)
  expect(routeSystemAngles(model, { ...spec, system: { ...spec.system, id: 'skew' } }, features).arbitraryHeadings).toBe(true)
  expect(routeSystemAngles(model, spec, features, 'reset').arbitraryHeadings).not.toBe(true)
  expect(routeSystemAngles(model, spec, [], 'skew').arbitraryHeadings).not.toBe(true)
})

it('allows a ten degree first leg only on the opted-in system in free snap, with discrete turn limits', () => {
  const free = routeSystemAngles(model, spec, features, 'skew')
  const ordinary = routeSystemAngles(model, spec, features)
  const resolve = (legalAngles: typeof free) => resolveRoutePoint({
    prev: { x: 0, y: 0, elevationMm: 2000 }, raw, vertical: null, lock: 'free',
    shift: false, pipe: true, legalAngles, gridMm: 0,
  })
  expect(Math.abs((resolve(free)?.point.y ?? Infinity) - raw.y)).toBeLessThan(1)
  expect(resolve(ordinary)?.point.y).not.toBeCloseTo(raw.y, 5)
  expect(free.allowsAnyAngle).toBe(false)
  expect(free.turnAnglesDeg).toEqual(ordinary.turnAnglesDeg)
})

it('keeps fitting turns relative to the ten-degree first leg when Alt is released', () => {
  const legalAngles = routeSystemAngles(model, spec, features, 'skew')
  const bearing = (deg: number) => ({ x: Math.cos(deg * Math.PI / 180), y: Math.sin(deg * Math.PI / 180) })
  const first = resolveRoutePoint({ prev: { x: 0, y: 0, elevationMm: 2000 }, raw, vertical: null,
    lock: 'free', shift: false, pipe: true, legalAngles, gridMm: 0 })!
  const incomingDir = first.point
  const origin = { ...first.point, elevationMm: 2000 }
  for (const [mode, aim, expected] of [['45', 99, 100], ['45', 55, 55], ['90', -80, 280], ['45', 17, 10], ['free', 107, 100]] as const) {
    const dir = bearing(aim)
    const next = resolveRoutePoint({ prev: origin, raw: { x: origin.x + dir.x * 4000, y: origin.y + dir.y * 4000 },
      vertical: null, lock: mode === 'free' ? 'free' : 'auto', shift: false, pipe: true, legalAngles,
      angleSnap: mode, gridMm: 0, incomingDir, autoLRoute: 'off' })!
    const result = ((Math.atan2(next.point.y - origin.y, next.point.x - origin.x) * 180 / Math.PI) + 360) % 360
    expect(result).toBeCloseTo(expected, 2)
  }
  const ordinary = routeSystemAngles(model, spec, features)
  const next = resolveRoutePoint({ prev: { x: 0, y: 0, elevationMm: 2000 }, raw: { x: -500, y: 4000 }, vertical: null,
    lock: 'auto', angleSnap: '45', shift: false, pipe: true, legalAngles: ordinary, gridMm: 0,
    incomingDir: { x: 1, y: 0 }, autoLRoute: 'off' })!
  expect(next.point.x).toBe(0)
  expect(next.point.y).toBe(4000)
})


it('does not invent a 90-degree elbow for a rotated run with only 45-degree fittings', () => {
  const dir = (deg: number, length = 1) => ({ x: length * Math.cos(deg * Math.PI / 180), y: length * Math.sin(deg * Math.PI / 180) })
  const legal = legalRunAngles({ domain: 'pipe', planHeadings: 'any', discreteTurnAngles: [45], workFrameDeg: 17 })
  const input = { from: { x: 0, y: 0 }, raw: dir(100, 4000), incomingDir: dir(10), legal, gridMm: 0 }
  expect(snapRouteWaypoint({ ...input, mode: 'free' }).headingDeg).toBe(55)
  expect(snapRouteWaypoint({ ...input, mode: '45', autoLRoute: 'off_axis' })).toMatchObject({ headingDeg: 55, autoBent: false })
  expect(snapRouteWaypoint({ ...input, mode: '90' }).headingDeg).toBe(10)
  expect(snapRouteWaypoint({ ...input, mode: '45', mustLeaveAlongIncoming: true })).toMatchObject({ headingDeg: 10, autoBent: false })
})
