import { mapIndex, mapWindow } from '../src/editor/walk/map-window'

const bounds = { minX: -180000, minY: 2000, maxX: 230000, maxY: 96000 }
const at = { x: -32000, y: 24000 }

test('a large floor starts nearby and zooms all the way to its corners', () => {
  let view = mapWindow(at, bounds, bounds, 'nearby')
  expect(view.project(at)).toEqual({ x: 0, y: 0 })
  expect(view.scale * 22000).toBeCloseTo(180)
  const detail = mapWindow(at, bounds, bounds, view.closer!)
  expect(detail.scale).toBeGreaterThan(view.scale)
  for (let i = 0; i < 12 && view.wider !== null; i++) {
    const wider = mapWindow(at, bounds, bounds, view.wider)
    expect(wider.scale).toBeLessThan(view.scale)
    view = wider
  }
  expect(view.wider).toBeNull()
  for (const x of [bounds.minX, bounds.maxX]) {
    for (const y of [bounds.minY, bounds.maxY]) {
      const point = view.project({ x, y })
      expect(Math.hypot(point.x, point.y)).toBeCloseTo(90)
    }
  }
})

test('fit building on a campus uses the occupied slab, with the whole site still reachable', () => {
  const slab = [{ x: -50000, y: 15000 }, { x: -29000, y: 15000 }, { x: -29000, y: 30000 }, { x: -50000, y: 30000 }]
  const room = [at, { x: -30000, y: 24000 }, { x: -30000, y: 27000 }]
  const locate = mapIndex({ bounds, elevationMm: 0, name: 'Main', floors: [room, slab], rooms: [slab, room], walls: [] })
  const here = locate({ x: -31000, y: 24500 })
  expect(here.room).toBe(room)
  expect(locate({ x: -31900, y: 26000 }).room).toBe(slab)
  expect(locate({ x: 1000, y: 4000 }).building).toBe(bounds)
  const fit = mapWindow(at, here.building, bounds, 'building')
  expect(fit.project({ x: -39500, y: 22500 })).toEqual({ x: 0, y: 0 })
  expect(fit.wider).not.toBeNull()
  expect(fit.scale).toBeGreaterThan(mapWindow(at, here.building, bounds, 'floor').scale)
})

test('the tile cutoff preserves area ordering for a long corridor and a large slab', () => {
  const box = (w: number, h: number) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]
  const corridor = box(160000, 2000)
  const zone = box(90000, 60000)
  const hall = box(180000, 70000)
  const patch = box(3000, 3000)
  const locate = mapIndex({ bounds: { minX: 0, minY: 0, maxX: 180000, maxY: 70000 }, elevationMm: 0, name: 'Main', floors: [patch, hall], rooms: [zone, corridor], walls: [] })
  const here = locate({ x: 1000, y: 1000 })
  expect(here.room).toBe(corridor)
  expect(here.building).toEqual({ minX: 0, minY: 0, maxX: 180000, maxY: 70000 })
  expect(locate({ x: 1000, y: 3000 }).room).toBe(zone)
})

test('zoom limits remain finite without a floor or with a tiny footprint', () => {
  const fallback = mapWindow(at, undefined, undefined, 'nearby')
  expect(fallback.project(at)).toEqual({ x: 0, y: 0 })
  const tiny = { minX: at.x, maxX: at.x + 10, minY: at.y, maxY: at.y + 10 }
  const view = mapWindow(at, tiny, tiny, 'nearby')
  expect(view.closer).toBeNull()
  expect(view.wider).toBeNull()
  expect(Number.isFinite(view.scale)).toBe(true)
})

test('a wide zoom carried onto a smaller floor still fits the far corner', () => {
  const floor = { minX: 0, minY: 0, maxX: 12000, maxY: 9000 }
  const edge = { x: 0, y: 0 }
  const zoom = mapWindow(at, bounds, bounds, 'nearby').wider!
  const view = mapWindow(edge, floor, floor, zoom)
  expect(view.wider).toBeNull()
  const far = view.project({ x: floor.maxX, y: floor.maxY })
  expect(Math.hypot(far.x, far.y)).toBeCloseTo(90)
  expect(mapWindow(edge, floor, floor, view.closer!).project(edge)).toEqual({ x: 0, y: 0 })
})
