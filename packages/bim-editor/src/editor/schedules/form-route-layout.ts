import type { FormRoute, FormRouteMark, FormRouteSection, Vec2 } from '@permitzip/bim-kernel'

/** The drawing's own units, scaled to its card. A plan that runs up the page gets a taller view. */
export const VIEW = { width: 640, height: 300, tallest: 620 } as const
const MARGIN = { x: 70, y: 44 }
/** A run this short on the drawing is vertical there: it gets a riser symbol, not a line. */
const RISER_PX = 2
const MAX_HEIGHT_SCALE = 10

export interface DrawnEdge {
  readonly index: number
  readonly section: FormRouteSection
  readonly a: Vec2
  readonly b: Vec2
  readonly vertical: boolean
  /** Risers at one spot are drawn as rings one outside the other: 0 is the innermost. */
  readonly ring: number
}
export interface DrawnMark {
  readonly mark: FormRouteMark
  readonly at: Vec2
}
export interface DrawnRoute {
  readonly route: FormRoute
  readonly height: number
  readonly edges: readonly DrawnEdge[]
  readonly marks: readonly DrawnMark[]
  /** Profile: the outlet at its far end. Plan: null. */
  readonly target: FormRouteMark | null
  /** Along the pipe, over the edges drawn. */
  readonly distanceMm: number
  /** Profile: heights are drawn at this many times the scale of lengths; 1 when level. */
  readonly heightScale: number
}

/** A route in plan, or in profile along the path to one outlet (`to`, else the first that governs). */
export function layoutRoute(route: FormRoute, { profile, to }: { readonly profile: boolean; readonly to: string | null }): DrawnRoute | null {
  const outlets = route.marks.filter((m) => m.kind === 'outlet')
  const target = profile ? (outlets.find((m) => m.id === to) ?? outlets.find((m) => m.governs) ?? outlets[0] ?? null) : null
  if (profile && !target) return null
  const shown = new Set<number>()
  if (target) for (let i = target.section; i >= 0; i = route.sections[i]?.parent ?? -1) shown.add(i)
  else route.sections.forEach((_, i) => shown.add(i))

  const startMm = new Map<number, number>()
  let distanceMm = 0
  const raw: { index: number; section: FormRouteSection; a: Vec2; b: Vec2 }[] = []
  route.sections.forEach((section, index) => {
    if (!shown.has(index)) return
    startMm.set(index, distanceMm)
    const a = profile ? { x: distanceMm, y: section.from.z } : section.from
    distanceMm += section.lengthMm
    raw.push({ index, section, a, b: profile ? { x: distanceMm, y: section.to.z } : section.to })
  })
  const xs = raw.flatMap((e) => [e.a.x, e.b.x]), ys = raw.flatMap((e) => [e.a.y, e.b.y])
  const range = (values: readonly number[]) => values.reduce(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)] as const, [Infinity, -Infinity] as const)
  const [left, right] = range(xs), [low, high] = range(ys)
  const fitX = (VIEW.width - 2 * MARGIN.x) / Math.max(right - left, 1)
  const height = profile ? VIEW.height : Math.round(Math.min(VIEW.tallest, Math.max(VIEW.height, fitX * (high - low) + 2 * MARGIN.y)))
  const fitY = (height - 2 * MARGIN.y) / Math.max(high - low, 1)
  const sx = profile ? fitX : Math.min(fitX, fitY)
  const sy = profile ? Math.min(fitY, sx * MAX_HEIGHT_SCALE) : sx
  const px = (p: Vec2): Vec2 => ({ x: VIEW.width / 2 + sx * (p.x - (left + right) / 2), y: height / 2 - sy * (p.y - (low + high) / 2) })

  const rings = new Map<string, number>()
  const edges = raw.map(({ index, section, a, b }) => {
    const at = { a: px(a), b: px(b) }
    const vertical = Math.hypot(at.b.x - at.a.x, at.b.y - at.a.y) < RISER_PX && Math.abs(section.to.z - section.from.z) > section.lengthMm / 2
    const spot = `${Math.round(at.a.x / 8)}:${Math.round(at.a.y / 8)}`
    const ring = vertical ? (rings.get(spot) ?? 0) : 0
    if (vertical) rings.set(spot, ring + 1)
    return { index, section, ...at, vertical, ring }
  })
  const marks = route.marks.flatMap((mark) => {
    const start = startMm.get(mark.section)
    if (start === undefined || (profile && mark.kind === 'outlet' && mark !== target)) return []
    return [{ mark, at: px(profile ? { x: start + mark.alongMm, y: mark.at.z } : mark.at) }]
  })
  return { route, height, edges, marks, target, distanceMm, heightScale: high - low > 1 ? sy / sx : 1 }
}

/** A value at the quantity's own precision. One that would round to zero keeps its size. */
export function valueText(value: number, places: number): string {
  const fixed = value.toFixed(places)
  return value !== 0 && Number(fixed) === 0 ? value.toExponential(1) : fixed
}

export interface DrawnLabel {
  readonly key: string
  readonly text: string
  /** The edge or mark it names, for selection. */
  readonly id: string
  readonly strong: boolean
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly leader: Vec2 | null
}

const CELL = 4
const LABEL_H = 18
const LONGEST = 16
const ends = (name: string, head: number) => `${name.slice(0, head)}…${name.slice(head + 1 - LONGEST)}`
/** Six letters from `at`, between the first four and the last four. */
const middle = (name: string, at: number) => {
  const from = Math.min(at, name.length - 10)
  return `${name.slice(0, 4)}…${name.slice(from, from + 6)}…${name.slice(-4)}`
}

/**
 * Each name as a drawing writes it. A long one loses its middle. Long names
 * that would then read alike are cut where they differ, and written out in
 * full when no one cut tells them all apart, so no two names share a text.
 */
export function shortNames(names: Iterable<string>): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  const alike = new Map<string, string[]>()
  for (const name of new Set(names)) {
    const text = name.length > LONGEST ? ends(name, LONGEST - 7) : name
    out.set(name, text)
    alike.set(text, [...(alike.get(text) ?? []), name])
  }
  const used = new Set(alike.keys())
  for (const group of alike.values()) {
    if (group.length < 2) continue
    const long = group.filter((name) => name.length > LONGEST)
    const longest = Math.max(...long.map((name) => name.length))
    const cuts = [10, 11, 12].map((head) => (name: string) => ends(name, head))
    for (let at = 4; at <= longest - 10; at++) cuts.push((name) => middle(name, at))
    const cut = cuts.find((c) => {
      const texts = new Set(long.map(c))
      return texts.size === long.length && [...texts].every((text) => !used.has(text))
    })
    for (const name of long) {
      const text = cut ? cut(name) : name
      out.set(name, text)
      used.add(text)
    }
  }
  return out
}

/**
 * Names, then values, each in the nearest free space beside its symbol or
 * pipe. One with no room is left out: its item still says everything when it is
 * picked or focused. Space is kept on a coarse grid, so a large route costs no
 * more per label than a small one.
 */
export function placeLabels(drawn: DrawnRoute, quantity: string): readonly DrawnLabel[] {
  const cols = Math.ceil(VIEW.width / CELL), rows = Math.ceil(drawn.height / CELL)
  const taken = new Uint8Array(cols * rows)
  const over = (x: number, y: number, w: number, h: number, visit: (i: number) => boolean) => {
    const c1 = Math.min(cols - 1, Math.floor((x + w / 2) / CELL)), r1 = Math.min(rows - 1, Math.floor((y + h / 2) / CELL))
    for (let r = Math.max(0, Math.floor((y - h / 2) / CELL)); r <= r1; r++) for (let c = Math.max(0, Math.floor((x - w / 2) / CELL)); c <= c1; c++) if (visit(r * cols + c)) return true
    return false
  }
  const take = (x: number, y: number, w: number, h: number) => over(x, y, w, h, (i) => { taken[i] = 1; return false })
  for (const { a, b, vertical, ring } of drawn.edges) {
    if (vertical) take(a.x, a.y, 30 + 10 * ring, 30 + 10 * ring)
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / CELL)
    for (let i = 0; i <= steps; i++) take(a.x + ((b.x - a.x) * i) / Math.max(steps, 1), a.y + ((b.y - a.y) * i) / Math.max(steps, 1), 8, 8)
  }
  for (const { at } of drawn.marks) take(at.x, at.y, 20, 20)

  const out: DrawnLabel[] = []
  const place = (key: string, id: string, text: string, at: Vec2, strong: boolean) => {
    const w = 7.4 * text.length + 10
    for (const [dx, dy] of [[0, -27], [0, 27], [w / 2 + 19, 0], [-w / 2 - 19, 0], [w / 2 + 12, -20], [-w / 2 - 12, 20], [-w / 2 - 12, -20], [w / 2 + 12, 20], [0, -46], [0, 46]] as const) {
      const x = at.x + dx, y = at.y + dy
      if (x - w / 2 < 2 || x + w / 2 > VIEW.width - 2 || y - LABEL_H / 2 < 2 || y + LABEL_H / 2 > drawn.height - 2 || over(x, y, w, LABEL_H, (i) => taken[i] === 1)) continue
      take(x, y, w, LABEL_H)
      out.push({ key, id, text, strong, x, y, w, h: LABEL_H, leader: Math.abs(dy) > 30 || (dx !== 0 && dy !== 0) ? at : null })
      return
    }
  }
  // Over the whole route, so a name reads the same in plan and profile.
  const short = shortNames(drawn.route.marks.map((m) => m.label))
  const order = { outlet: 0, entry: 1, device: 2, junction: 3 }
  for (const [i, { mark, at }] of [...drawn.marks.entries()].sort(([, p], [, q]) => Number(q.mark.governs) - Number(p.mark.governs) || order[p.mark.kind] - order[q.mark.kind]))
    place(`mark-${i}`, mark.id, short.get(mark.label) ?? mark.label, at, mark.governs)
  const q = drawn.route.quantities.find((x) => x.id === quantity)
  for (const { index, section, a, b } of drawn.edges)
    place(`value-${index}`, section.id, valueText(section.values[quantity] ?? 0, q?.places ?? 2), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, false)
  return out
}
