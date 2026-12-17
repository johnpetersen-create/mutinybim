import { allPlanes, resolveDim, resolvePartModel, type Dim, type PartModel, type ReferencePlane, type ResolvedSketch, type Sketch, type SketchEntity } from '@permitzip/bim-kernel'
import {
  addParameter, addReferencePlane, editorModel, paramKey, sizedDefinition, updateFeature,
  updateReferencePlane, updateSketch, type Draft,
} from './draft'
import { followStarterAxes } from './quick-model'
import type { ResizeHandle } from './resize-handles'

const axes = ['x', 'y', 'z'] as const
type Link = {
  apply: (draft: Draft, name: string | null) => Draft
  measure: (resolve: (d: Dim) => number) => number
  shared?: boolean
}
type Row = Link & { axis: typeof axes[number]; label: string; mm: number; param?: string }

/** Match the stretch handles. Write ordinary model dimensions so the saved
 * type, size table, script and next drag all read the same driver. */
export function featureLink(draft: Draft, h: ResizeHandle): Link | null {
  return featureRows(draft, h.featureId).find(row => row.axis === axes[h.axis]) ?? null
}

export function featureRows(draft: Draft, selected: string | null): Row[] {
  const model = editorModel(draft.definition)
  if (!model) return []
  const feature = model.features.find(f => f.id === selected)
  const sketch = model.sketches.find(s => s.id === (feature?.sketch ?? selected))
  if (!sketch) return []
  const planes = allPlanes(model)
  const normal = planes.find(p => p.id === sketch.plane)?.axis
  if (!normal) return []
  const def = sizedDefinition(draft)
  const resolved = resolvePartModel(model, dim => resolveDim(def, {}, dim))
  const points = resolved.sketches.get(sketch.id)?.solution.points
  if (!points || resolved.issues.length) return []
  const rows: Row[] = []
  const add = (row: Row) => {
    if (!(row.mm > 0) || !Number.isFinite(row.mm)) return
    if (row.param && !def.typeParams.some(p => p.name === row.param && !p.formula && p.kind === 'length')) return
    rows.push({ ...row, apply: (d, name) => followStarterAxes(d, row.apply(d, name)) })
  }
  const u = normal === 'x' ? 'y' : 'x'
  const v = normal === 'z' ? 'y' : 'z'
  const profiles = sketch.entities.filter(e => e.kind === 'rectangle' || e.kind === 'circle')
  profiles.forEach((entity, index) => {
    const prefix = profiles.length > 1 ? (entity.kind === 'circle' ? 'Circle ' : 'Rectangle ') + (index + 1) + ' · ' : ''
    if (entity.kind === 'circle') {
      const radius = entity.radius
      if (typeof radius !== 'number' && 'formula' in radius) return
      let mm: number
      try { mm = resolveDim(def, {}, radius) * 2 } catch { return }
      add({ label: prefix + 'Diameter', axis: u, mm, param: typeof radius === 'number' ? undefined : radius.param,
        measure: resolve => resolve(radius) * 2,
        apply: (d, name) => updateSketch(d, sketch.id, s => ({ ...s, entities: s.entities.map(e =>
          e.id === entity.id && e.kind === 'circle' ? { ...e, radius: name ? { param: name, scale: 0.5 } : mm / 2 } : e) })) })
    } else if (entity.kind === 'rectangle') {
      if (sketch.constraints.some(c => c.kind !== 'on_plane' && !(c.kind === 'fix' && !entity.corners.includes(c.point)))) return
      for (const axis of [u, v] as const) {
        const label = axis === 'x' ? 'Length' : axis === 'y' ? 'Width' : 'Height'
        rectangleRow(model, sketch, entity, points, planes, axis, axis === u ? 'u' : 'v', prefix + label, add)
      }
    }
  })
  // Keep the starting face. Do not replace a variable start by a snapshot.
  if (feature?.kind === 'extrude' && typeof feature.start === 'number') {
    const { start, end } = feature
    if (typeof end === 'number' || 'param' in end) {
      const mm = resolveDim(def, {}, end) - start
      add({ axis: normal, label: normal === 'z' ? 'Height' : 'Depth', mm, param: typeof end === 'number' ? undefined : end.param,
        measure: resolve => resolve(end) - start,
        apply: (d, name) => updateFeature(d, feature.id, f => f.kind === 'extrude' ?
          { ...f, end: name ? { param: name, add: start } : start + mm } : f) })
    }
  }
  return rows
}

function rectangleRow(model: PartModel, sketch: Sketch, entity: Extract<SketchEntity, { kind: 'rectangle' }>,
  points: ResolvedSketch['solution']['points'], planes: ReferencePlane[], axis: typeof axes[number],
  coordinate: 'u' | 'v', dimension: string, add: (row: Row) => void) {
  const values = entity.corners.map(id => points.get(id)?.[coordinate] ?? NaN)
  const low = Math.min(...values), high = Math.max(...values)
  const corner = (value: number) => entity.corners.find(id => Math.abs((points.get(id)?.[coordinate] ?? Infinity) - value) < 0.001)
  const left = corner(low), right = corner(high)
  if (!left || !right) return
  const pins = sketch.constraints.flatMap(c => {
    if (c.kind !== 'on_plane' || !entity.corners.includes(c.point)) return []
    const plane = planes.find(p => p.id === c.plane)
    return plane?.axis === axis ? [{ plane, value: points.get(c.point)?.[coordinate] }] : []
  })
  const pin = (value: number) => pins.find(p => Math.abs((p.value ?? Infinity) - value) < 0.001)?.plane
  const a = pin(low), b = pin(high)
  if (model.referencePlanes.length + 2 - pins.length > 100) return
  // A lone edge already locked to a moving plane needs two independent
  // drivers. Leave that constraint to the plane editor rather than erase it.
  if (pins.length === 1 && typeof pins[0]?.plane.offset !== 'number') return
  const shared = model.sketches.some(s => s !== sketch && pins.some(p => s.plane === p.plane.id ||
    s.constraints.some(c => c.kind === 'on_plane' && c.plane === p.plane.id)))
  const fixed = (p?: ReferencePlane) => p && typeof p.offset === 'number'
  const mid = (low + high) / 2
  if (a && b && a.id === b.id) return
  const dimA = a?.offset, dimB = b?.offset
  if ((dimA && typeof dimA !== 'number' && 'formula' in dimA) || (dimB && typeof dimB !== 'number' && 'formula' in dimB)) return
  const p1 = typeof dimA === 'object' && 'param' in dimA ? dimA.param : undefined
  const p2 = typeof dimB === 'object' && 'param' in dimB ? dimB.param : undefined
  if (p1 && p2 && p1 !== p2) return
  add({ label: dimension, axis, mm: high - low, param: p1 || p2, shared,
    measure: resolve => resolve(dimB ?? high) - resolve(dimA ?? low),
    apply(d, name) {
      // Reuse locks. A new reference plane is needed only for a free edge.
      function place(p: ReferencePlane | undefined, point: string, offset: Dim, label: string) {
        if (p) {
          d = updateReferencePlane(d, p.id, { offset })
        } else {
          const added = addReferencePlane(d, (sketch.name + ' · ' + dimension + ' ' + label).slice(0,80), axis, offset)
          d = updateSketch(added.draft, sketch.id, s => ({ ...s, constraints: [...s.constraints, { kind: 'on_plane', plane: added.id, point }] }))
        }
      }
      if (!name) {
        place(a, left, low, 'start')
        place(b, right, high, 'end')
      } else if (fixed(b) && (!fixed(a) || !model.referencePlanes.some(p => p.id === b?.id))) {
        place(a, left, { param: name, scale: -1, add: high }, 'start')
      } else if (fixed(a) && (!fixed(b) || !model.referencePlanes.some(p => p.id === a?.id))) {
        place(b, right, { param: name, add: low }, 'end')
      } else {
        place(a, left, { param: name, scale: -0.5, add: mid }, 'start')
        place(b, right, { param: name, scale: 0.5, add: mid }, 'end')
      }
      return d
    },
  })
}

export function createDriver(d: Draft, h: { mm: number }, label: string, link: Link) {
  const name = paramKey(label)
  if (!name) return 'Start the name with a letter.'
  if (d.definition.typeParams.length >= 80) return 'This part already has 80 type parameters.'
  if ([...d.definition.typeParams, ...d.definition.instanceParams].some(p => p.name === name)) return 'That name is already in use.'
  // A new link should not flatten the other sizes to the one on screen.
  const model = d.definition.model
  if (!model) return 'This part has no sketch model.'
  try {
    const measure = (row: Draft['definition']) => link.measure(dim => resolveDim(row, {}, dim))
    const initial = measure(d.definition)
    const values = model.types.map(row => measure({ ...d.definition, typeName: row.name, typeValues: { ...d.definition.typeValues, ...row.values } }))
    if ([initial, ...values].some(v => !Number.isFinite(v) || v <= 0)) return 'Every size needs a positive dimension.'
    const next = addParameter(d, { kind: 'length', name, label: label.trim(), min: Math.min(1, initial, ...values), unit: 'mm' }, initial)
    const types = model.types.map((row, i) => ({ ...row, values: { ...row.values, [name]: values[i] ?? h.mm } }))
    return link.apply({ ...next, definition: { ...next.definition, model: { ...model, types } } }, name)
  } catch {
    return 'Check the dimension in each size before creating a parameter.'
  }
}
