import { localBounds, resolveGeometry, type Dim, type PartTypeDefinition as Definition } from '@permitzip/bim-kernel'

export type Axis = 0 | 1 | 2
export const axes = [0, 1, 2] as const
const round = (n: number) => +n.toFixed(6)
const missingSolid = 'This solid is no longer in the part.'

export function measure(def: Definition, index: number, axis: Axis) {
  const original = def.geometry[index]
  const body = resolveGeometry(def)[index]
  if (!original || !body) throw new Error(missingSolid)
  const { min, max } = localBounds([body])
  const mm = round(max[axis] - min[axis])
  const radial = original.kind === 'cylinder' && original.axis !== 'xyz'[axis]
  const label = radial ? 'Diameter' : original.kind === 'cylinder' && axis !== 2 ? 'Length' : (['Length', 'Width', 'Height'] as const)[axis]
  let dim: Dim | undefined
  if (original.kind === 'box') dim = original.size[axis]
  else if (original.kind === 'cylinder') dim = radial ? original.radius : original.height
  else if (axis === 2) dim = original.height
  else if (body.kind === 'extrusion') {
    // A quarter turn may reverse the driven axis and write its zero-scale
    // edge as a number. Require the whole span to still share one driver.
    const coordinates = original.profile.map(p => p[axis])
    const edge = coordinates.find(d => typeof d !== 'number' && 'param' in d && Math.abs(d.scale ?? 1) === 1)
    if (edge && typeof edge !== 'number' && 'param' in edge) {
      const origin = edge.add ?? 0
      const scales = coordinates.map(d => {
        if (typeof d === 'number') return d === origin ? 0 : NaN
        if (!('param' in d) || d.param !== edge.param || (d.add ?? 0) !== origin) return NaN
        return (d.scale ?? 1) * (edge.scale ?? 1)
      })
      if (scales.includes(0) && scales.every(t => t >= 0 && t <= 1)) dim = { param: edge.param }
    }
  }
  const direct = dim != null && typeof dim !== 'number' && 'param' in dim && !dim.add && (dim.scale ?? 1) === (radial ? 0.5 : 1) ? dim.param : undefined
  const linked = direct ? def.typeParams.find(p => p.name === direct && p.kind === 'length' && !p.formula) : undefined
  return { mm, label, radial, linked, min, max, body }
}

// A handle bound to a named length changes that length for all its consumers.
// More complex expressions are adjusted by the resize tool as offsets.
export function driveDimension(def: Definition, index: number, axis: Axis, growthMm: number): Partial<Definition> | null {
  const { linked, mm } = measure(def, index, axis)
  if (!linked) return null
  const value = round(Math.min(linked.max ?? Infinity, Math.max(linked.min ?? 0.1, mm + growthMm)))
  const values = { ...def.typeValues, [linked.name]: value }
  if (linked.name === values.size_parameter && values.size_options_mm) {
    const choices = String(values.size_options_mm).split(',').map(Number)
    const nearest = choices.reduce((a, b) => Math.abs(a - value) <= Math.abs(b - value) ? a : b)
    values[linked.name] = nearest
    const end = String(values.connection_types_by_size ?? '').split(',')[choices.indexOf(nearest)]
    if (end) values.default_connection_type = end
  }
  return { typeValues: values }
}

// Link or freeze a measured span. Store a diameter as half its driver in
// the kernel. For arbitrary outlines keep each vertex at its fractional
// station along the measured span, including sloped edges and recesses.
export function bindDimension(def: Definition, index: number, axis: Axis, param: string | null): Partial<Definition> {
  const geometry = def.geometry.slice()
  const g = geometry[index]
  if (!g) throw new Error(missingSolid)
  const { mm, min, body, radial } = measure(def, index, axis)
  const value: Dim = param ? { param } : mm
  if (g.kind === 'box') {
    const size: [Dim, Dim, Dim] = [...g.size]
    size[axis] = value
    geometry[index] = { ...g, size }
  } else if (g.kind === 'cylinder') {
    geometry[index] = radial ? { ...g, radius: param ? { param, scale: 0.5 } : mm / 2 } : { ...g, height: value }
  } else if (axis === 2) {
    geometry[index] = { ...g, height: value }
  } else if (body.kind === 'extrusion' && mm > 0) {
    geometry[index] = { ...g, profile: g.profile.map((p, i) => {
      const corner = body.profile[i]
      if (!corner) throw new Error('This outline has a corner without a position.')
      const coordinate = corner[axis === 0 ? 'x' : 'y']
      const next: [Dim, Dim] = [...p]
      next[axis] = param ? { param, scale: Math.min(1, Math.max(0, round((coordinate-min[axis])/mm))), add: min[axis] } : coordinate
      return next
    }) }
  }
  return { geometry }
}
