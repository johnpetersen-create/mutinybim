import { boxOf, outlineAreaMm2, selfIntersects, type PartPrimitive, type Vec2 } from '@permitzip/bim-kernel'

export const profileTemplates = {
  Wedge: [[0, 0], [1, 0], [0, 1]],
  'L shape': [[0, 0], [1, 0], [1, 0.34], [0.34, 0.34], [0.34, 1], [0, 1]],
  Channel: [[0, 0], [1, 0], [1, 1], [0.8, 1], [0.8, 0.2], [0.2, 0.2], [0.2, 1], [0, 1]],
  Hexagon: [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]],
} as const
export type Template = keyof typeof profileTemplates
export const round = (n: number) => +n.toFixed(5)

export function presetPoints(name: Template, center: Vec2, width: number, height: number): Vec2[] {
  const span = name === 'Hexagon' ? Math.min(width, height / Math.sqrt(0.75)) : width
  const rise = name === 'Hexagon' ? span * Math.sqrt(0.75) : height
  return profileTemplates[name].map(([u, v]) => ({
    x: round(center.x + (u - 0.5) * span),
    y: round(center.y + (v - 0.5) * rise),
  }))
}

export function outlineError(points: readonly Vec2[]): string | null {
  if (points.length < 3) return 'Draw at least three corners.'
  if (points.length > 64) return 'Use up to 64 corners.'
  if (points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return 'Choose a smaller size.'
  if (selfIntersects(points)) return 'Edges cross. Drag a corner to separate them.'
  if (outlineAreaMm2(points) < 1e-6) return 'Draw a wider outline.'
  // Strict crossing tests omit touches and doubled-back edges. Catch any
  // corner lying on a non-incident segment before it reaches triangulation.
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length]
    if (!b) continue
    const dx = b.x - a.x, dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    if (length < 1e-6) return 'Two corners coincide. Drag one away.'
    for (const p of points) {
      if (p === a || p === b) continue
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (length * length)
      if (t >= 0 && t <= 1 && Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) < 1e-6 * length) {
        return 'A corner touches another edge. Move the corner clear.'
      }
    }
  }
  return null
}

export function resizeOutline(points: readonly Vec2[], axis: 'x' | 'y', mm: number): Vec2[] {
  const box = boxOf(points)
  const min = axis === 'x' ? box.minX : box.minY
  const max = axis === 'x' ? box.maxX : box.maxY
  const center = (min + max) / 2
  return points.map(p => ({ ...p, [axis]: round(center + (p[axis] - center) * mm / (max - min)) }))
}

// The catalog and its orthographic dimension editor use the same primitive.
export function extrusion(points: readonly Vec2[], z: number, height: number, param?: string): PartPrimitive {
  return { kind: 'extrusion', profile: points.map(p => [p.x, p.y]), z, height: param ? { param } : height }
}
