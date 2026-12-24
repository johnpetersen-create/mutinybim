import { asRoof, ROOF_KIND, roofHolesCommand, type RoofRecord } from '@permitzip/bim-pack-architecture'
import { pointInOutline, recordsOfKinds, round, type BimElement, type Command, type Vec2 } from '@permitzip/bim-kernel'

/**
 * Openings through a roof. Their sides are plumb and their size is level, the
 * way a curb is measured, whatever the roof's slope.
 */

export type RoofAim = { readonly ok: true; readonly roofId: string } | { readonly ok: false; readonly reason: string }

/** The roof drawn on this level under a plan point (a hovered one first), or why there is nothing to cut. */
export function aimRoof(elements: Readonly<Record<string, BimElement>>, levelId: string, hovered: readonly string[], p: Vec2 | null): RoofAim {
  const under = (el: BimElement | undefined): RoofRecord | null => {
    const roof = el ? asRoof(el) : null
    return roof && p && roof.levelId === levelId && pointInOutline(p, roof.outline) ? roof : null
  }
  for (const id of hovered) {
    const roof = under(elements[id])
    if (roof) return { ok: true, roofId: roof.id }
  }
  for (const el of recordsOfKinds(elements, [ROOF_KIND])) {
    const roof = under(el)
    if (roof) return { ok: true, roofId: roof.id }
  }
  return { ok: false, reason: 'Point at a roof drawn on this level. A roof is cut in the plan of its own level' }
}

/** The edit that cuts `ring` out of a roof, keeping the openings it has. */
export function cutRoof(elements: Readonly<Record<string, BimElement>>, roofId: string, ring: readonly Vec2[]): Command | null {
  const el = elements[roofId]
  const roof = el ? asRoof(el) : null
  return roof ? (roofHolesCommand(roof, [...(roof.holes ?? []), ring]) as Command) : null
}

const minus = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y })
const long = (v: Vec2): number => Math.hypot(v.x, v.y)

/** A rectangular opening's level width (along its first side) and depth, turned any way; null for any other shape. */
export function openingSize(ring: readonly Vec2[]): { readonly widthMm: number; readonly depthMm: number } | null {
  const [a, b, c, d] = ring
  if (ring.length !== 4 || !a || !b || !c || !d) return null
  const [w, h] = [minus(b, a), minus(c, b)]
  const [widthMm, depthMm] = [long(w), long(h)]
  if (widthMm < 1 || depthMm < 1) return null
  const closes = long(minus(minus(d, a), h)) < 0.5
  const square = Math.abs(w.x * h.x + w.y * h.y) / (widthMm * depthMm) < 1e-3
  return closes && square ? { widthMm, depthMm } : null
}

/** A rectangular opening at a new level size about the same middle, turned the same way. */
export function resizeOpening(ring: readonly Vec2[], size: { readonly widthMm: number; readonly depthMm: number }): Vec2[] | null {
  const was = openingSize(ring)
  const [a, b, c] = ring
  if (!was || !a || !b || !c) return null
  const [w, h] = [minus(b, a), minus(c, b)]
  const middle = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }
  const [kw, kh] = [size.widthMm / was.widthMm / 2, size.depthMm / was.depthMm / 2]
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i = 0, j = 0]) => ({ x: round(middle.x + w.x * kw * i + h.x * kh * j), y: round(middle.y + w.y * kw * i + h.y * kh * j) }))
}
