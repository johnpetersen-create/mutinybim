import { connectorEndTypeTable, resolveDim, type Dim, type PartConnector } from '@permitzip/bim-kernel'
import { addCircle, addConnector, addExtrude, addSketch, editorModel, MM_PER_IN, sizedDefinition, updateConnector, updateFeature, type Draft } from './draft'

export function starterCylinder(draft: Draft): Draft {
  const length = (name: string) => draft.definition.typeParams.some(p => p.name === name && p.kind === 'length')
  const sketch = addSketch(draft, 'base', 'Cylinder outline')
  const circle = addCircle(sketch.draft, sketch.id, { u: 0, v: 0 }, length('width') ? { param: 'width', scale: 0.5 } : 12 * MM_PER_IN)
  const body = addExtrude(circle, sketch.id, 'join', 0, length('height') ? { param: 'height' } : 24 * MM_PER_IN)
  return updateFeature(body.draft, body.id, f => ({ ...f, name: 'Cylinder' }))
}

export const services = [
  { systemKind: 'supply_air', label: 'Supply air', domain: 'duct' },
  { systemKind: 'return_air', label: 'Return air', domain: 'duct' },
  { systemKind: 'outside_air', label: 'Outside air', domain: 'duct' },
  { systemKind: 'power', label: 'Power', domain: 'electrical' },
  { systemKind: 'domestic_cold_water', label: 'Cold water', domain: 'pipe' },
  { systemKind: 'domestic_hot_water', label: 'Hot water', domain: 'pipe' },
  { systemKind: 'condensate', label: 'Condensate', domain: 'pipe' },
  { systemKind: 'natural_gas', label: 'Gas', domain: 'pipe' },
] as const

export const PORT_DRAG_TYPE = 'application/x-mutiny-connector'
export type QuickService = typeof services[number]
export type Vec3 = [number, number, number]
export type SurfaceHit = { point: Vec3; normal: Vec3 }

export function starterProfile(draft: Draft) {
  const model = editorModel(draft.definition)
  const feature = model?.features[0]
  if (!model || draft.definition.model?.features.length !== 1 || feature?.kind !== 'extrude' || feature.start !== 0) return null
  const sketch = model.sketches.find(s => s.id === feature.sketch)
  if (!sketch || sketch.plane !== 'base' || sketch.entities.length !== 1) return null
  if (sketch.name === 'Box outline on Base' && sketch.entities[0]?.kind === 'rectangle') return 'box'
  if (sketch.name === 'Cylinder outline' && sketch.entities[0]?.kind === 'circle') return 'cylinder'
  return null
}

type Drivers = [string | undefined, string | undefined, string | undefined]

/** The geometry, rather than a conventional parameter name, determines
 * which lengths a port follows after a dimension is relinked. */
export function starterAxes(draft: Draft): Drivers {
  const model = editorModel(draft.definition)
  const shape = starterProfile(draft)
  const feature = model?.features[0]
  if (!model || !shape || feature?.kind !== 'extrude') return [undefined, undefined, undefined]
  const name = (dim?: Dim, scale = 1) => dim && typeof dim !== 'number' && 'param' in dim &&
    !dim.add && (dim.scale ?? 1) === scale ? dim.param : undefined
  const z = name(feature.end)
  if (shape === 'cylinder') {
    const entity = model.sketches.find(s => s.id === feature.sketch)?.entities[0]
    const diameter = entity?.kind === 'circle' ? name(entity.radius, 0.5) : undefined
    return [diameter, diameter, z]
  }
  const plane = (id: string) => model.referencePlanes.find(p => p.id === id)?.offset
  const pair = (lo: string, hi: string) => {
    const param = name(plane(lo), -0.5)
    return param && param === name(plane(hi), 0.5) ? param : undefined
  }
  return [pair('back', 'front'), pair('right', 'left'), z]
}

/** Only migrate proportional port locations from the original starter
 * driver. Leave custom formulas, offsets and dimensions on other axes alone. */
export function followStarterAxes(before: Draft, after: Draft): Draft {
  if (!before.definition.connectors.length || !starterProfile(before)) return after
  const old = starterAxes(before)
  const next = starterAxes(after)
  const sized = sizedDefinition(before)
  const position = (dim: Dim, i: number): Dim => {
    if (!old[i] || old[i] === next[i] || typeof dim === 'number' || !('param' in dim) || dim.param !== old[i] || dim.add) return dim
    const param = next[i]
    return param ? { ...dim, param } : resolveDim(sized, {}, dim)
  }
  const connectors = after.definition.connectors.map(c => {
    const [x, y, z] = c.position
    return { ...c, position: [position(x, 0), position(y, 1), position(z, 2)] as PartConnector['position'] }
  })
  return { ...after, definition: { ...after.definition, connectors } }
}

/** Only offer an end the active project can write. Match the catalog's equipment connections. */
export function defaultEnd(domain: string): Pick<PartConnector, 'endType'> {
  const id = domain === 'duct' ? 'mechanical.flanged' : domain === 'pipe' ? 'plumbing_gas.threaded' : null
  return id && connectorEndTypeTable().forDomain(domain).some(r => r.id === id) ? { endType: id } : {}
}

/** Keep a port on the same relative spot when a starter changes size.
 * Other solids have no guaranteed size mapping, so preserve the exact hit. */
function surfaceFrame(draft: Draft, { point, normal }: SurfaceHit) {
  const shape = starterProfile(draft)
  const [xDriver, yDriver, zDriver] = starterAxes(draft)
  const values = sizedDefinition(draft).typeValues
  const diameter = xDriver && values[xDriver]
  // The viewer intersects a faceted display mesh. Restore the true radius
  // and radial normal before binding the coordinates to the diameter.
  if (shape === 'cylinder' && Math.abs(normal[2]) < 1e-6 && typeof diameter === 'number') {
    const r = Math.hypot(point[0], point[1])
    if (r > 0) {
      normal = [point[0] / r, point[1] / r, 0]
      point = [normal[0] * diameter / 2, normal[1] * diameter / 2, point[2]]
    }
  }
  const axis = (param: string | undefined, mm: number): Dim => {
    if (!param) return +mm.toFixed(3)
    const length = values[param]
    if (!shape || typeof length !== 'number' || length <= 0 || Math.abs(mm) < 0.001) return +mm.toFixed(3)
    return { param, scale: +(mm / length).toFixed(6) }
  }
  const position: PartConnector['position'] = [axis(xDriver, point[0]), axis(yDriver, point[1]), axis(zDriver, point[2])]
  const [x, y] = normal
  const horizontal = Math.hypot(x, y)
  const widthAxis: Vec3 = horizontal > 1e-6 ? [-y / horizontal, x / horizontal, 0] : [0, 1, 0]
  return { position, direction: normal, widthAxis }
}

export function connectAt(draft: Draft, service: QuickService, hit: SurfaceHit) {
  const { position, direction, widthAxis } = surfaceFrame(draft, hit)
  const { domain } = service
  return addConnector(draft, {
    ...service, ...defaultEnd(domain), position, direction,
    flowDirection: domain === 'electrical' ? 'in' : 'bidirectional',
    ...(domain === 'duct' ? { shape: 'rect', width: 12 * MM_PER_IN, height: 8 * MM_PER_IN, widthAxis }
      : domain === 'pipe' ? { shape: 'round', diameter: MM_PER_IN }
      : { shape: 'none', voltage: 208, poles: 3 }),
  })
}

/** Moving an existing connector changes its frame, never its identity or
 * service data. A starter retains proportional anchors. For other solids,
 * move an existing driven coordinate by its offset from the original size. */
export function moveConnectorAt(draft: Draft, id: string, hit: SurfaceHit): Draft {
  const port = draft.definition.connectors.find(c => c.id === id)
  if (!port || !hit.point.every(Number.isFinite) || !hit.normal.every(Number.isFinite) || !Math.hypot(...hit.normal)) return draft
  const frame = surfaceFrame(draft, hit)
  const sized = sizedDefinition(draft)
  const drivers = starterAxes(draft)
  let invalid = false
  function shift(old: Dim, next: Dim, axis: number): Dim {
    const target = resolveDim(sized, {}, next)
    const delta = +(target - resolveDim(sized, {}, old)).toFixed(4)
    if (Math.abs(delta) < 0.001) return old
    if (typeof old === 'number' || ('param' in old && old.param === drivers[axis] && !old.add)) return next
    if ('param' in old) return { ...old, add: +((old.add ?? 0) + delta).toFixed(4) }
    const expression = { formula: '(' + old.formula + ')' + (delta < 0 ? ' - ' : ' + ') + Math.abs(delta) }
    // Do not replace a formula if the new offset exceeds expression limits.
    if (expression.formula.length > 400) invalid = true
    else {
      try { resolveDim(sized, {}, expression) } catch { invalid = true }
    }
    return expression
  }
  const [x, y, z] = port.position
  const position: PartConnector['position'] = [
    shift(x, frame.position[0], 0), shift(y, frame.position[1], 1), shift(z, frame.position[2], 2),
  ]
  if (invalid) return draft
  const before = Math.hypot(...port.direction)
  const after = Math.hypot(...frame.direction)
  const same = before > 0 && ([0, 1, 2] as const).every(i => Math.abs(port.direction[i] / before - frame.direction[i] / after) < 1e-6)
  if (same && position.every((value, i) => value === port.position[i])) return draft
  return updateConnector(draft, id, {
    position, direction: same ? port.direction : frame.direction,
    ...(port.shape === 'rect' && (!same || !port.widthAxis) ? { widthAxis: frame.widthAxis } : {}),
  })
}
