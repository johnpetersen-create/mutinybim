import type { TriangleMesh } from '@permitzip/bim-geometry'
import type { ResolvedConnector, ResolvedPartModel } from '@permitzip/bim-kernel'
import { Triangle, Vector3 } from 'three'
import { snapPoint, viewAxes } from './canvas-snaps'
import type { PlaneLine } from './draft'
import type { FlatView, UV } from './PartCanvas'
import type { SurfaceHit, Vec3 } from './quick-model'
import type { ResizeHandle } from './resize-handles'

type Bounds = ResolvedPartModel['featureBounds'][number]
const xyz = [0, 1, 2] as const
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Slide in the view plane and along the current face. Never move a hidden
 * coordinate. In plan the curved wall is a circle, so follow its circumference. */
export function slidePort(port: ResolvedConnector, view: FlatView, delta: UV, targets: readonly PlaneLine[],
  snap: number, tolerance: number, bodies: readonly Bounds[], cylinder: boolean) {
  const [u, v] = viewAxes[view]
  const p = port.position
  const n = port.direction
  const { point: q, guides } = snapPoint({ u: p[u] + delta.u, v: p[v] + delta.v }, targets, snap, tolerance)
  // A horizontal drag must not round an existing vertical location (and vice versa).
  const du = Math.abs(delta.u) < tolerance / 5 ? 0 : q.u - p[u]
  const dv = Math.abs(delta.v) < tolerance / 5 ? 0 : q.v - p[v]
  const point: Vec3 = [...p]
  let normal: Vec3 = [...n]
  const face = bodies.find(b => xyz.every(i => p[i] >= b.min[i] - 0.1 && p[i] <= b.max[i] + 0.1))
  const norm2 = n[u] ** 2 + n[v] ** 2
  const along = norm2 < 1e-12 ? 0 : (du * n[u] + dv * n[v]) / norm2
  point[u] += du - along * n[u]
  point[v] += dv - along * n[v]
  if (face && Math.abs(n[u] * n[v]) < 1e-9) {
    for (const axis of [u, v]) point[axis] = clamp(point[axis], face.min[axis], face.max[axis])
  } else if (face) {
    // Uniformly shorten the slide at an edge so even a diagonal face keeps its normal.
    let fraction = 1
    for (const axis of [u, v]) {
      const shift = point[axis] - p[axis]
      if (Math.abs(shift) < 1e-6) continue
      const limit = shift > 0 ? face.max[axis] : face.min[axis]
      fraction = clamp((limit - p[axis]) / shift, 0, fraction)
    }
    for (const axis of [u, v]) point[axis] = p[axis] + (point[axis] - p[axis]) * fraction
  }
  if (cylinder) {
    if (Math.abs(n[2]) < 1e-6 && view === 'plan') {
      const r = Math.hypot(p[0], p[1])
      const x = p[0] + du, y = p[1] + dv
      const d = Math.hypot(x, y)
      if (d > 1e-6 && r > 0) {
        point[0] = x * r / d
        point[1] = y * r / d
        normal = [x / d, y / d, 0]
      }
    } else if (Math.abs(n[2]) < 1e-6) {
      point[0] = p[0]
      point[1] = p[1]
    } else if (face) {
      const r = (face.max[0] - face.min[0]) / 2
      if (view === 'plan') {
        const d = Math.hypot(point[0], point[1])
        if (d > r) { point[0] *= r / d; point[1] *= r / d }
      } else {
        const limit = Math.sqrt(Math.max(0, r ** 2 - p[u === 0 ? 1 : 0] ** 2))
        point[u] = clamp(point[u], -limit, limit)
      }
    }
  }
  const hit: SurfaceHit = { point, normal }
  return {
    hit,
    changed: xyz.some(i => Math.abs(point[i] - p[i]) > 1e-5),
    guides: guides.filter(g => Math.abs(point[g.coordinate === 'u' ? u : v] - g.value) < 0.001),
  }
}

/** Test only on release. Bounds alone can't reject a point in a cutout. */
export function touchesFace(mesh: TriangleMesh, hit: SurfaceHit) {
  const t = new Triangle()
  const cursor = new Vector3(...hit.point), direction = new Vector3(...hit.normal), tmp = new Vector3()
  const { indices, positions } = mesh
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2]
    if (a === undefined || b === undefined || c === undefined) break
    t.a.fromArray(positions, 3 * a)
    t.b.fromArray(positions, 3 * b)
    t.c.fromArray(positions, 3 * c)
    if (t.getNormal(tmp).dot(direction) > 0.999 && t.closestPointToPoint(cursor, tmp).distanceTo(cursor) <= 0.1) return true
  }
  return false
}

type Pixel = { x: number; y: number }

/** Where a crowded button may move: toward the view center (1) or away from it (-1), then down (1) or up (-1). */
const NUDGES = [[1, -1], [1, 1], [-1, -1], [-1, 1], [0, -1], [0, 1], [1, 0], [-1, 0]] as const

/** Stagger coincident projected ports and keep face grips reachable. A short
 * leader from displaced buttons points to the exact connection location. */
export function portPositions(ports: readonly ResolvedConnector[], handles: readonly ResizeHandle[],
  view: FlatView, center: UV, scale: number, size: { width: number; height: number }) {
  const [u, v] = viewAxes[view]
  const x = (value: number) => size.width / 2 + (value - center.u) * scale
  const y = (value: number) => size.height / 2 - (value - center.v) * scale
  const reserved: Array<Pixel & { width: number }> = []
  const h = handles[0]
  if (h) {
    const midX = x((h.min[u] + h.max[u]) / 2), midY = y((h.min[v] + h.max[v]) / 2)
    for (const side of ['min', 'max'] as const) {
      reserved.push({ x: x(h[side][u]), y: midY, width: 27 }, { x: midX, y: y(h[side][v]), width: 27 })
    }
    reserved.push({ x: midX, y: y(h.min[v]) + 34, width: 82 })
    const right = x(h.max[u])
    reserved.push({ x: Math.min(size.width - 74, right + 84), y: right + 152 > size.width ? midY - 38 : midY, width: 82 })
  }
  const clear = (a: Pixel) => reserved.every(b => Math.abs(a.x - b.x) >= b.width || Math.abs(a.y - b.y) >= 27)
  return ports.map(port => {
    const anchor = { x: x(port.position[u]), y: y(port.position[v]) }
    let spot = anchor
    if (!clear(anchor)) {
      for (let i = 0; i < 32; i++) {
        const r = 30 * (1 + Math.floor(i / 8))
        const nudge = NUDGES[i % NUDGES.length]
        if (!nudge) continue
        const inside = anchor.x > size.width / 2 ? -1 : 1
        const dx = inside * nudge[0], dy = nudge[1]
        const point = { x: anchor.x + dx * r, y: anchor.y + dy * r }
        if (point.x < 13 || point.y < 13 || point.x > size.width - 13 || point.y > size.height - 13 || !clear(point)) continue
        spot = point
        break
      }
    }
    reserved.push({ ...spot, width: 26 })
    return { port, anchor, spot }
  })
}
