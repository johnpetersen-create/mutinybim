import { allPlanes, resolveDim, resolvePartModel, type Dim, type ReferencePlane } from '@permitzip/bim-kernel'
import { editorModel, setTypeValue, sizedDefinition, updateFeature, updateReferencePlane, updateSketch, type Draft } from './draft'

type Axis = 0 | 1 | 2
type Vector = [number, number, number]
type End = 'min' | 'max' | 'both'
const axisIds = ['length', 'width', 'height'] as const
const axisIndex = (v: readonly number[]): Axis => v[0] ? 0 : v[1] ? 1 : 2
const round = (value: number) => +value.toFixed(5)

export interface ResizeHandle {
  readonly id: typeof axisIds[number] | 'depth' | 'diameter'
  readonly label: string
  readonly featureId: string
  readonly axis: Axis
  /** A diameter can also be edited from a side view along the first axis. */
  readonly radialAxis?: Axis
  readonly mm: number
  readonly min: readonly [number, number, number]
  readonly max: readonly [number, number, number]
  readonly moving: End
  readonly param?: string
  readonly minMm: number
  readonly maxMm: number
  /** Always evaluated from the draft at the start of the gesture. */
  resize(mm: number): Draft
}

export function resizeValue(handle: ResizeHandle, requestedMm: number, snapMm = 0): number {
  if (!Number.isFinite(requestedMm)) return handle.mm
  const mm = snapMm > 0 ? Math.round(requestedMm / snapMm) * snapMm : requestedMm
  return Math.min(handle.maxMm, Math.max(handle.minMm, round(mm)))
}

type Driver = {
  change: (mm: number) => Draft
  moving: End
  param?: string
  minMm?: number
  maxMm?: number
}

/**
 * One shared editing contract for the orthographic and orbit views. The
 * solved sketch determines what is measured. An edit writes through to the
 * dimension or the parameter driving it. A formula or competing constraints
 * never get silently replaced by a fixed measurement.
 */
export function resizeHandles(draft: Draft, selectedFeatureId?: string | null): ResizeHandle[] {
  const model = editorModel(draft.definition)
  if (!model) return []
  const feature = model.features.find(f => f.id === selectedFeatureId || f.sketch === selectedFeatureId)
    ?? model.features.find(f => f.operation === 'join')
  if (feature?.kind !== 'extrude') return []
  const featureId = feature.id
  const def = sizedDefinition(draft)
  const solved = resolvePartModel(model, d => resolveDim(def, {}, d))
  const op = solved.program.steps.find(step => step.id === feature.id)?.op
  const sketch = solved.sketches.get(feature.sketch)
  if (op?.kind !== 'extrude' || !sketch || solved.issues.length > 0) return []

  const u = axisIndex(op.frame.uAxis)
  const v = axisIndex(op.frame.vAxis)
  const normal = axisIndex(op.frame.normal)
  const sign = op.frame.normal[normal]
  const start = op.frame.origin[normal] + sign * op.start
  const end = op.frame.origin[normal] + sign * op.end
  const min: Vector = [Infinity, Infinity, Infinity]
  const max: Vector = [-Infinity, -Infinity, -Infinity]
  min[normal] = Math.min(start, end)
  max[normal] = Math.max(start, end)
  for (const loop of op.loops) for (const [x, y] of loop) {
    min[u] = Math.min(min[u], x)
    max[u] = Math.max(max[u], x)
    min[v] = Math.min(min[v], y)
    max[v] = Math.max(max[v], y)
  }

  const handles: ResizeHandle[] = []
  function add(id: ResizeHandle['id'], axis: Axis, driver: Driver | null, radialAxis?: Axis) {
    const mm = max[axis] - min[axis]
    if (!driver || !(mm > 0) || !Number.isFinite(mm)) return
    const minMm = Math.max(Math.min(1, mm), driver.minMm ?? 0)
    const maxMm = driver.maxMm ?? Infinity
    if (minMm >= maxMm) return
    const handle: ResizeHandle = {
      id, axis, radialAxis, mm, min, max, minMm, maxMm, moving: driver.moving,
      featureId, param: driver.param,
      label: id.charAt(0).toUpperCase() + id.slice(1),
      resize(requested) {
        const next = resizeValue(handle, requested)
        return Math.abs(next - mm) < 1e-5 ? draft : driver.change(next)
      },
    }
    handles.push(handle)
  }

  // The distance between two linear bindings is itself linear. Invert it
  // to edit the displayed size row and respect its parameter bounds.
  function linked(low: Dim, high: Dim, multiplier = 1): Driver | null {
    if ((typeof low !== 'number' && 'formula' in low) || (typeof high !== 'number' && 'formula' in high)) return null
    const a = typeof low === 'number' ? null : low
    const b = typeof high === 'number' ? null : high
    const param = b?.param ?? a?.param
    if (!param || (a && b && a.param !== b.param)) return null
    const p = def.typeParams.find(t => t.name === param)
    if (!p || p.kind !== 'length' || p.formula) return null
    const slope = multiplier * ((b ? b.scale ?? 1 : 0) - (a ? a.scale ?? 1 : 0))
    if (Math.abs(slope) < 1e-9) return null
    const offset = multiplier * ((typeof high === 'number' ? high : high.add ?? 0) - (typeof low === 'number' ? low : low.add ?? 0))
    const boundA = (p.min ?? -Infinity) * slope + offset
    const boundB = (p.max ?? Infinity) * slope + offset
    return {
      param,
      minMm: Math.min(boundA, boundB),
      maxMm: Math.max(boundA, boundB),
      moving: a && b ? 'both' : a ? 'min' : 'max',
      change: mm => setTypeValue(draft, draft.typeName, param, round((mm - offset) / slope)),
    }
  }

  const { entities, constraints } = sketch.sketch
  const profile = entities.filter(e => !(e.kind === 'line' && e.construction))
  const entity = profile.length === 1 ? profile[0] : null
  if (entity?.kind === 'circle') {
    const radius = entity.radius
    const drive = typeof radius === 'number'
      ? { change: (mm: number) => updateSketch(draft, feature.sketch, s => ({ ...s, entities: s.entities.map(e =>
        e.id === entity.id && e.kind === 'circle' ? { ...e, radius: mm / 2 } : e) })) }
      : linked(0, radius, 2)
    if (drive) add('diameter', u, { ...drive, moving: 'both' }, v)
  } else if (profile.length === 4 && profile.every(e => e.kind === 'line')) {
    // Script-built rectangles have a fixed point at each corner. The
    // parameter, not the point constraint, is the editable quantity.
    const corners = new Set(profile.flatMap(e => e.kind === 'line' ? [e.a, e.b] : []))
    const fixed = constraints.filter(c => c.kind === 'fix' && corners.has(c.point))
    if (corners.size === 4 && fixed.length === 4 && fixed.length === constraints.length) {
      for (const axis of [u, v]) {
        const key = axis === u ? 'u' : 'v'
        const low: Dim[] = [], high: Dim[] = []
        for (const c of fixed) {
          if (c.kind !== 'fix') continue
          const dim = c[key]
          const value = sketch.solution.points.get(c.point)?.[key]
          if (dim === undefined || value === undefined) continue
          if (Math.abs(value - min[axis]) < 0.001) low.push(dim)
          else if (Math.abs(value - max[axis]) < 0.001) high.push(dim)
        }
        const [start] = low, [end] = high
        if (start !== undefined && end !== undefined &&
          [low, high].every(pair => pair.length === 2 && JSON.stringify(pair[0]) === JSON.stringify(pair[1]))) {
          add(axisIds[axis], axis, linked(start, end))
        }
      }
    }
  } else if (entity?.kind === 'rectangle' || entity?.kind === 'polyline') {
    const members = new Set(entity.kind === 'rectangle' ? entity.corners : entity.points)
    const planes = allPlanes(model)
    for (const axis of [u, v]) {
      const coordinate = axis === u ? 'u' : 'v'
      const pins = new Map<'min' | 'max', ReferencePlane>()
      let unsupported = false
      for (const c of constraints) {
        if (c.kind !== 'on_plane') { unsupported = true; break }
        if (!members.has(c.point)) continue
        const plane = planes.find(p => p.id === c.plane)
        if (plane?.axis !== (['x', 'y', 'z'] as const)[axis]) continue
        const value = sketch.solution.points.get(c.point)?.[coordinate]
        if (value === undefined) continue
        const side = Math.abs(value - min[axis]) < 0.001 ? 'min' : Math.abs(value - max[axis]) < 0.001 ? 'max' : null
        if (!side || pins.has(side)) { unsupported = true; break }
        pins.set(side, plane)
      }
      if (unsupported) continue
      const low = pins.get('min')
      const high = pins.get('max')
      if (low !== undefined && high !== undefined) {
        if (typeof low.offset === 'number' && typeof high.offset === 'number') {
          const free = model.referencePlanes.some(p => p.id === high.id) ? high : low
          if (model.referencePlanes.some(p => p.id === free.id)) {
            add(axisIds[axis], axis, {
              moving: free === high ? 'max' : 'min',
              change: mm => updateReferencePlane(draft, free.id, { offset: round(free === high ? min[axis] + mm : max[axis] - mm) }),
            })
          }
        } else {
          add(axisIds[axis], axis, linked(low.offset, high.offset))
        }
        continue
      }
      // Preserve the pinned side. A freehand profile uses its lower edge
      // as its datum. Scale only the points that belong to this outline.
      const anchor = high === undefined ? min[axis] : max[axis]
      add(axisIds[axis], axis, {
        moving: high === undefined ? 'max' : 'min',
        change: mm => updateSketch(draft, feature.sketch, s => ({ ...s, points: s.points.map(p => {
          const old = sketch.solution.points.get(p.id)
          if (!old || !members.has(p.id)) return p
          return { ...p, [coordinate]: round(anchor + (old[coordinate] - anchor) * mm / (max[axis] - min[axis])) }
        }) })),
      })
    }
  }

  const depth: Driver | null = typeof feature.end === 'number'
    ? {
      moving: 'max',
      change: mm => updateFeature(draft, feature.id, f => f.kind === 'extrude' ? { ...f, end: round(op.start + mm) } : f),
    }
    : linked(feature.start, feature.end)
  if (depth && sign < 0 && depth.moving !== 'both') depth.moving = depth.moving === 'max' ? 'min' : 'max'
  add(normal === 2 ? 'height' : 'depth', normal, depth)
  return handles
}
