import type { ResolvedPartModel } from '@permitzip/bim-kernel'
import { MM_PER_IN, type PlaneLine } from './draft'
import type { FlatView, UV } from './PartCanvas'

export const viewAxes = { plan: [0, 1], front: [1, 2], side: [0, 2] } as const
export type DisplayUnit = 'mm' | 'in'

export function measure(mm: number, unit: DisplayUnit) {
  return unit === 'mm' ? `${+mm.toFixed(2)} mm` : `${+(mm / MM_PER_IN).toFixed(3)}″`
}

/** Snap in view coordinates. Do not snap a moving face to its own former location. */
export function targetsFor(view: FlatView, planes: readonly PlaneLine[], resolved?: ResolvedPartModel | null, exclude?: string) {
  const [u, v] = viewAxes[view]
  const out = [...planes]
  for (const { id, min, max } of resolved?.featureBounds ?? []) {
    if (id === exclude) continue
    for (const coordinate of ['u', 'v'] as const) {
      const axis = coordinate === 'u' ? u : v
      out.push(
        { id, coordinate, value: min[axis], name: 'Edge' },
        { id, coordinate, value: max[axis], name: 'Edge' },
        { id, coordinate, value: (min[axis] + max[axis]) / 2, name: 'Center' },
      )
    }
  }
  return out
}

export function nearest(targets: readonly PlaneLine[], coordinate: keyof UV, value: number, tolerance: number, original?: number) {
  let result: PlaneLine | null = null
  for (const t of targets) {
    if (t.coordinate !== coordinate || (original != null && Math.abs(t.value - original) < 1e-5)) continue
    const distance = Math.abs(t.value - value)
    if (distance <= tolerance && (!result || distance < Math.abs(result.value - value))) result = t
  }
  return result
}

export function snapPoint(point: UV, targets: readonly PlaneLine[], step: number, tolerance: number) {
  const guides: PlaneLine[] = []
  const snap = (key: keyof UV) => {
    if (!step) return point[key]
    const target = nearest(targets, key, point[key], tolerance)
    if (target) {
      guides.push(target)
      return target.value
    }
    return +(Math.round(point[key] / step) * step).toFixed(6)
  }
  return { point: { u: snap('u'), v: snap('v') }, guides }
}
