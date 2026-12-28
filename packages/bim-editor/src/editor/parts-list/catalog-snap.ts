import type { ResolvedConnector } from '@permitzip/bim-kernel'

type Axis = 0 | 1 | 2
type Corner = readonly [number, number, number]
type Bounds = { min: Corner; max: Corner }
type Scene = { solids: readonly Bounds[]; ports: readonly ResolvedConnector[] }
type Target = { kind: 'port' | 'solid'; index: number }
type Snap = { by: number; guide?: { at: number; label: string } }

/**
 * Work in part coordinates. An alignment has a screen-space tolerance, so
 * changing scale doesn't make distant points attractive. All candidate
 * positions come from the original part, excluding the item being dragged.
 * A null target is a new shape or connection dropped from the toolbar.
 */
export function snapCatalogAxis(
  scene: Scene, target: Target | null, axis: Axis, side: -1 | 0 | 1,
  displacement: number, scale: number, spacing: number,
): Snap {
  if (!(spacing > 0)) return { by: +displacement.toFixed(3) }
  const subject = target?.kind === 'solid' ? scene.solids[target.index] : null
  const edge = (box: Bounds, end: -1 | 1) => (end < 0 ? box.min : box.max)[axis]
  const middle = (box: Bounds) => (box.min[axis] + box.max[axis]) / 2
  const port = target?.kind === 'port' ? scene.ports[target.index] : null
  if (port === undefined) throw new Error('This connection is no longer in the part.')
  const position = port ? port.position[axis] : 0
  const sources: readonly [number, ...number[]] = subject
    ? side ? [edge(subject, side)] : [middle(subject), edge(subject, -1), edge(subject, 1)]
    : [position]
  let tolerance = 6 / scale
  let result: Snap | null = null
  const consider = (at: number, label: string) => {
    for (const source of sources) {
      if (target && Math.abs(at - source) < 0.00001) continue
      const difference = Math.abs(at - source - displacement)
      if (difference >= tolerance) continue
      tolerance = difference
      result = { by: at - source, guide: { at, label } }
    }
  }
  scene.ports.forEach((port, i) => {
    if (target?.kind !== 'port' || i !== target.index) consider(port.position[axis], 'Connection')
  })
  scene.solids.forEach((box, i) => {
    if (target?.kind === 'solid' && i === target.index) return
    consider(middle(box), 'Center')
    consider(edge(box, -1), 'Edge')
    consider(edge(box, 1), 'Edge')
  })
  if (result) return result
  const base = sources[0]
  // Match the 3D grips. Resize to a multiple of the chosen interval,
  // even if the fixed face is at a fractional coordinate.
  const extent = subject && side ? subject.max[axis] - subject.min[axis] : 0
  const nearest = (value: number) => +(Math.round(value / spacing) * spacing).toFixed(6)
  const at = side && subject
    ? base + side * (Math.max(spacing, nearest(extent + side * displacement)) - extent)
    : nearest(base + displacement)
  return { by: at - base, guide: { at, label: 'Grid' } }
}
