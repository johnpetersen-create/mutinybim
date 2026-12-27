import {
  DEFAULT_MARKER_COLOR,
  DEFAULT_MARKER_WIDTH_MM,
  MARKUP_WIDTH_PRESETS,
  hitTestMarkup,
  simplifyStroke,
  type DrawingItem,
  type MarkupSmartShape,
  type MarkupTool,
  type Vec2,
} from '@permitzip/bim-kernel'

/** Classic felt-tip ink colours for human sheet review markups (default red). */
export const MARKUP_COLOR_SWATCHES: ReadonlyArray<{ readonly color: string; readonly label: string }> = [
  { color: '#dc2626', label: 'Red (redline)' },
  { color: '#9333ea', label: 'Purple' },
  { color: '#2563eb', label: 'Blue' },
  { color: '#16a34a', label: 'Green' },
  { color: '#ea580c', label: 'Orange' },
  { color: '#eab308', label: 'Yellow' },
]

export interface MarkupBrushState {
  readonly tool: MarkupTool
  readonly color: string
  readonly widthMm: number
  readonly smartShapes: boolean
  readonly eraser: boolean
  readonly showMarkups: boolean
  readonly showResolved: boolean
}

export const DEFAULT_MARKUP_BRUSH: MarkupBrushState = {
  tool: 'marker',
  color: DEFAULT_MARKER_COLOR,
  widthMm: DEFAULT_MARKER_WIDTH_MM,
  smartShapes: false,
  eraser: false,
  showMarkups: true,
  showResolved: false,
}

/** Primary single-key shortcut for the sheet Marker tool. */
export const SHEET_MARKUP_SHORTCUT = 'M'

export interface MarkupShortcutResult {
  readonly nextTool: 'markup' | 'select'
  readonly brush: MarkupBrushState
}

/**
 * Pure keyboard shortcut handler for sheet review markups.
 * - `M` toggles Marker on/off (or switches back from Highlighter/Eraser to Marker).
 * - `H` toggles Highlighter on/off (or switches straight to Highlighter from Select/Marker/Eraser).
 * - While in Marker mode: `E` toggles Eraser, `S` toggles Smart snap, `1`–`6` picks ink colour.
 */
export function applyMarkupShortcut(key: string, inMarkupMode: boolean, brush: MarkupBrushState): MarkupShortcutResult | null {
  const lower = key.toLowerCase()
  if (lower === 'm') {
    if (inMarkupMode && !brush.eraser && brush.tool === 'marker') {
      return { nextTool: 'select', brush }
    }
    return { nextTool: 'markup', brush: { ...switchMarkupTool(brush, 'marker'), showMarkups: true } }
  }
  if (lower === 'h') {
    if (inMarkupMode && !brush.eraser && brush.tool === 'highlighter') {
      return { nextTool: 'select', brush }
    }
    return { nextTool: 'markup', brush: { ...switchMarkupTool(brush, 'highlighter'), showMarkups: true } }
  }
  if (!inMarkupMode) return null
  if (lower === 'e') {
    return { nextTool: 'markup', brush: { ...brush, eraser: !brush.eraser, showMarkups: true } }
  }
  if (lower === 's') {
    return { nextTool: 'markup', brush: { ...brush, smartShapes: !brush.smartShapes, eraser: false, showMarkups: true } }
  }
  if (lower.length === 1 && lower >= '1' && lower <= '9') {
    const swatch = MARKUP_COLOR_SWATCHES[Number(lower) - 1]
    if (!swatch) return null
    return { nextTool: 'markup', brush: { ...brush, color: swatch.color, eraser: false, showMarkups: true } }
  }
  return null
}

/** Switches between felt-tip Marker and broad Highlighter, mapping width to the matching preset tier. */
export function switchMarkupTool(brush: MarkupBrushState, nextTool: MarkupTool): MarkupBrushState {
  if (brush.tool === nextTool && !brush.eraser) return brush
  const currentPresets = MARKUP_WIDTH_PRESETS[brush.tool]
  const nextPresets = MARKUP_WIDTH_PRESETS[nextTool]
  let closestIdx = 1
  let bestDiff = Infinity
  currentPresets.forEach((p, i) => {
    const d = Math.abs(p.widthMm - brush.widthMm)
    if (d < bestDiff) {
      bestDiff = d
      closestIdx = i
    }
  })
  const nextPreset = nextPresets[closestIdx] ?? nextPresets[1]
  if (!nextPreset) throw new Error(`The ${nextTool} has no stroke widths to choose from.`)
  const nextWidth = nextPreset.widthMm
  // Highlighter defaults to vivid yellow if the person was on default red marker; marker switches back to red if they were on yellow highlighter.
  const nextColor =
    nextTool === 'highlighter' && brush.color === DEFAULT_MARKER_COLOR
      ? '#eab308'
      : nextTool === 'marker' && brush.tool === 'highlighter' && brush.color === '#eab308'
        ? DEFAULT_MARKER_COLOR
        : brush.color
  return { ...brush, tool: nextTool, widthMm: nextWidth, color: nextColor, eraser: false }
}

/** Perpendicular distance from point `p` to segment `a`→`b`. */
function pointToSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/**
 * Ramer-Douglas-Peucker simplification keeping stroke shape crisp within the
 * kernel's 500-point budget. Delegates to `@permitzip/bim-kernel`'s iterative
 * index-range `simplifyStroke` (zero `.slice()` / spread allocations).
 */
export function simplifyMarkupStroke(points: readonly Vec2[], toleranceMm = 0.55, maxPoints = 400): Vec2[] {
  return simplifyStroke(points, toleranceMm, maxPoints)
}

/**
 * Optional smart-shape cleanup for freehand marker strokes:
 * - Straight lines (snaps strictly horizontal or vertical within 8°)
 * - Closed circles (snaps to a clean 36-point loop)
 * - Closed rectangles / squares (snaps to a crisp 5-point axis-aligned box)
 * Leaves handwriting, arrows, leaders and irregular sketches untouched.
 */
export function recognizeSmartShape(points: readonly Vec2[]): { readonly points: Vec2[]; readonly smartShape?: MarkupSmartShape } {
  const first = points[0], last = points.at(-1)
  if (!first || !last || points.length < 3) return { points: [...points] }

  let pathLen = 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let prev: Vec2 | null = null
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
    if (prev) pathLen += Math.hypot(p.x - prev.x, p.y - prev.y)
    prev = p
  }
  const bw = maxX - minX
  const bh = maxY - minY
  const diag = Math.hypot(bw, bh)
  const chord = Math.hypot(last.x - first.x, last.y - first.y)

  // 1. Straight line (with orthogonal H/V snap within 8°)
  if (chord >= 10 && pathLen <= chord * 1.18) {
    let maxDev = 0
    for (let i = 1; i < points.length - 1; i++) {
      const p = points[i]
      if (!p) continue
      const d = pointToSegmentDistance(p, first, last)
      if (d > maxDev) maxDev = d
    }
    if (maxDev <= Math.max(2.5, chord * 0.05)) {
      const dx = last.x - first.x
      const dy = last.y - first.y
      const angleDeg = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI) % 180
      let end: Vec2 = last
      if (angleDeg <= 8 || angleDeg >= 172) {
        const y = Math.round(((first.y + last.y) / 2) * 100) / 100
        return { points: [{ x: first.x, y }, { x: last.x, y }], smartShape: 'line' }
      }
      if (Math.abs(angleDeg - 90) <= 8) {
        const x = Math.round(((first.x + last.x) / 2) * 100) / 100
        return { points: [{ x, y: first.y }, { x, y: last.y }], smartShape: 'line' }
      }
      return { points: [first, end], smartShape: 'line' }
    }
  }

  // 2. Closed shapes (circle or rectangle)
  const closedGap = Math.max(10, diag * 0.24)
  if (diag >= 14 && bw >= 6 && bh >= 6 && chord <= closedGap && pathLen >= diag * 2.1 && pathLen <= diag * 5.2) {
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2

    // 2a. Circle check
    const aspect = bw / bh
    if (aspect >= 0.76 && aspect <= 1.32) {
      const radii = points.map((p) => Math.hypot(p.x - cx, p.y - cy))
      const meanR = radii.reduce((a, b) => a + b, 0) / radii.length
      if (meanR >= 5) {
        const variance = radii.reduce((acc, r) => acc + (r - meanR) * (r - meanR), 0) / radii.length
        const cv = Math.sqrt(variance) / meanR
        // Verify angular sweep covers at least ~270° so arcs aren't misread as circles.
        const bins = new Set<number>()
        for (const p of points) {
          const a = Math.atan2(p.y - cy, p.x - cx)
          bins.add(Math.floor(((a + Math.PI) / (2 * Math.PI)) * 12) % 12)
        }
        if (cv <= 0.145 && bins.size >= 9) {
          const segments = 36
          const ring: Vec2[] = []
          for (let i = 0; i <= segments; i++) {
            const theta = (i / segments) * Math.PI * 2
            ring.push({
              x: Math.round((cx + Math.cos(theta) * meanR) * 100) / 100,
              y: Math.round((cy + Math.sin(theta) * meanR) * 100) / 100,
            })
          }
          return { points: ring, smartShape: 'circle' }
        }
      }
    }

    // 2b. Rectangle / square check: points hug the 4 bounding box edges
    const edgeTol = Math.max(3.0, diag * 0.065)
    let nearLeft = 0
    let nearRight = 0
    let nearTop = 0
    let nearBottom = 0
    let totalEdgeErr = 0
    for (const p of points) {
      const dl = Math.abs(p.x - minX)
      const dr = Math.abs(p.x - maxX)
      const dt = Math.abs(p.y - minY)
      const db = Math.abs(p.y - maxY)
      const d = Math.min(dl, dr, dt, db)
      totalEdgeErr += d
      if (dl <= edgeTol) nearLeft++
      if (dr <= edgeTol) nearRight++
      if (dt <= edgeTol) nearTop++
      if (db <= edgeTol) nearBottom++
    }
    const meanEdgeErr = totalEdgeErr / points.length
    if (meanEdgeErr <= edgeTol * 0.72 && nearLeft >= 2 && nearRight >= 2 && nearTop >= 2 && nearBottom >= 2) {
      const r = (n: number) => Math.round(n * 100) / 100
      return {
        points: [
          { x: r(minX), y: r(minY) },
          { x: r(maxX), y: r(minY) },
          { x: r(maxX), y: r(maxY) },
          { x: r(minX), y: r(maxY) },
          { x: r(minX), y: r(minY) },
        ],
        smartShape: 'rect',
      }
    }
  }

  return { points: [...points] }
}

/** Hit-tests a paper-mm click/drag point against a sheet markup stroke (O(1) AABB reject via kernel). */
export function hitTestMarkupStroke(item: DrawingItem, atMm: Vec2, baseReachMm: number): boolean {
  if (item.deleted || item.shape !== 'markup' || item.points.length === 0) return false
  // Kernel `hitTestMarkup` computes reach = max(extraReachMm, widthMm * 0.75 + extraReachMm).
  // Preserve `max(baseReachMm, widthMm * 0.75 + 2)` semantics while benefiting from kernel's cached AABB.
  const halfStroke = (item.markup?.widthMm ?? DEFAULT_MARKER_WIDTH_MM) * 0.75
  const extra = Math.max(2, baseReachMm - halfStroke)
  return hitTestMarkup(item, atMm, extra)
}

/** Max points per active SVG path chunk: keeps every pointermove & rAF DOM update strictly O(1). */
export const LIVE_STROKE_CHUNK_SIZE = 32

const r2 = (v: number): number => Math.round(v * 100) / 100

/** Minimum paper-mm distance squared between consecutive freehand stroke samples. */
export const MIN_MARKUP_SAMPLE_MM_SQ = 0.45 * 0.45

export interface LiveStrokeChunkUpdate {
  /** Zero-based index of the chunk `<path>` to update (if >= existing DOM paths, create a new `<path>`). */
  readonly chunkIndex: number
  /** SVG path `d` attribute for that chunk (at most `LIVE_STROKE_CHUNK_SIZE` quadratic segments). */
  readonly d: string
}

/**
 * O(1)-amortized incremental freehand stroke builder for live ink preview.
 *
 * Instead of copying `points[]` and re-joining an O(P) SVG `points` string on
 * every pointermove (which is O(P^2) over a stroke), this mutates `points` in
 * place and splits the smooth quadratic Bézier path into fixed-size chunks
 * (`LIVE_STROKE_CHUNK_SIZE`). Each pointermove / rAF flush touches at most one
 * or two bounded chunks regardless of total stroke length.
 */
export class LiveStrokePathBuilder {
  readonly points: Vec2[] = []
  private chunkStart = 0
  private chunkIndex = 0
  private lastFlushedLen = 0
  /** Already-formatted `M... Q...` prefix for the current active chunk up to `activeCurveEnd`. */
  private activePrefix = ''
  /** Highest point index `i` whose quadratic curve `Q p[i] mid(p[i],p[i+1])` is already in `activePrefix`. */
  private activeCurveEnd = 0
  private readonly minStepSq: number
  private readonly chunkSize: number

  constructor(start?: Vec2, opts?: { readonly minStepMm?: number; readonly chunkSize?: number }) {
    const step = opts?.minStepMm ?? 0.45
    this.minStepSq = step * step
    this.chunkSize = Math.max(8, opts?.chunkSize ?? LIVE_STROKE_CHUNK_SIZE)
    if (start) this.points.push(start)
  }

  /** Append one paper-mm sample in O(1). Returns true if accepted (moved past threshold). */
  append(at: Vec2): boolean {
    const prev = this.points[this.points.length - 1]
    if (prev) {
      const dx = at.x - prev.x
      const dy = at.y - prev.y
      if (dx * dx + dy * dy < this.minStepSq) return false
    }
    this.points.push(at)
    return true
  }

  /**
   * Build the minimal set of SVG `<path d="...">` updates since the last flush.
   * Each chunk starts and ends on exact quadratic midpoints so sealed chunks join
   * with C1 tangent continuity and zero seam. Every sample is formatted once (true O(1)).
   */
  flush(): LiveStrokeChunkUpdate[] {
    const n = this.points.length
    if (n < 2 || n === this.lastFlushedLen) return []
    const updates: LiveStrokeChunkUpdate[] = []
    // Seal any full chunks first, advancing chunkStart while keeping overlap for C1 continuity.
    while (n - this.chunkStart > this.chunkSize) {
      const endExclusive = this.chunkStart + this.chunkSize
      this.advanceActivePrefix(endExclusive)
      updates.push({ chunkIndex: this.chunkIndex, d: this.activePrefix })
      this.chunkStart = endExclusive - 2
      this.chunkIndex += 1
      this.activePrefix = ''
      this.activeCurveEnd = this.chunkStart
    }
    const d = this.activeChunkPath(n)
    updates.push({ chunkIndex: this.chunkIndex, d })
    this.lastFlushedLen = n
    return updates
  }

  private advanceActivePrefix(endExclusive: number): void {
    const pts = this.points
    if (this.activePrefix.length === 0) {
      if (this.chunkStart === 0) {
        const p0 = pts[0]
        if (!p0) return
        this.activePrefix = `M${r2(p0.x)} ${r2(p0.y)}`
      } else {
        // Begin at the exact midpoint where the prior sealed chunk ended.
        const p0 = pts[this.chunkStart]
        const p1 = pts[this.chunkStart + 1]
        if (!p0 || !p1) return
        this.activePrefix = `M${r2((p0.x + p1.x) * 0.5)} ${r2((p0.y + p1.y) * 0.5)}`
      }
      this.activeCurveEnd = this.chunkStart
    }
    const lastCurveIdx = endExclusive - 2
    for (let i = this.activeCurveEnd + 1; i <= lastCurveIdx; i++) {
      const cur = pts[i]
      const next = pts[i + 1]
      if (!cur || !next) return
      this.activePrefix += ` Q${r2(cur.x)} ${r2(cur.y)} ${r2((cur.x + next.x) * 0.5)} ${r2((cur.y + next.y) * 0.5)}`
    }
    if (lastCurveIdx > this.activeCurveEnd) this.activeCurveEnd = lastCurveIdx
  }

  private activeChunkPath(endExclusive: number): string {
    const pts = this.points
    const last = pts[endExclusive - 1]
    if (!last) throw new Error('A live stroke path needs every point it covers.')
    if (this.chunkStart === 0 && endExclusive === 2) {
      const p0 = pts[0]
      if (!p0) throw new Error('A live stroke path needs its first point.')
      return `M${r2(p0.x)} ${r2(p0.y)} L${r2(last.x)} ${r2(last.y)}`
    }
    this.advanceActivePrefix(endExclusive)
    return `${this.activePrefix} L${r2(last.x)} ${r2(last.y)}`
  }
}
