import {
  drawingToPaper,
  isPitchedOrLevel,
  openEndsNear,
  paperToDrawing,
  pickAt,
  runsNear,
  type BimElement,
  type ModelState,
  type RunPoint,
  type RunSegment,
  type RunSize,
  type Vec2,
  type ViewOnPaper,
  type ViewPickIndex,
  elementEntries,
  elementsOfKind,
} from '@permitzip/bim-kernel'
import { dragToModel } from './drawing-pick'

/**
 * Dragging routed duct and pipe on a plan, section or elevation drawing (by
 * itself or opened on a sheet). The drawing finds the piece and the model
 * point under the pointer; the session grabs it exactly as the 3D view does
 * (middle moves the piece, an open end stretches, an elbow moves its corner)
 * and previews and commits one `drag_run`, with the same elbow flips (Alt
 * stops at the elbow instead), undo and live sync.
 */
export interface RunDragBridge {
  /** Start on a run piece at a model point (mm above project zero); null when it isn't one (the drawing moves it instead). */
  begin(id: string, at: RunPoint): string | null
  /** The drag so far, as a model move; returns the hint (distance, limits, refusals). `strict` (Alt): stop at an elbow instead of flipping it. */
  preview(delta: RunPoint, strict: boolean): string | null
  /** The model as the drag would leave it; null when nothing would change yet. */
  previewModel(): ModelState | null
  /** Optional O(k) list of element ids changed in the active drag preview; null/absent falls back to scanning. */
  previewChangedIds?(): readonly string[] | null
  /** Release (save) or Esc (nothing changes). Returns the model's refusal, or null. */
  end(commit: boolean): string | null
  /** A typed length while dragging an open end: the piece becomes exactly that long. Returns the hint. */
  toLength(lengthMm: number): string | null
}

/** An open run end, by piece and port (a segment's `start` / `end`, or a fitting's port id). */
export interface OpenEnd {
  readonly elementId: string
  readonly port: string
}

/** The side of a straight run under the pointer, for a tap: the piece and the model point (mm above project zero). */
export interface RunSide {
  readonly segmentId: string
  readonly at: RunPoint
}

/**
 * The straight run under a paper point the Route tool can tap off (level, a
 * pitched pipe such as a sloped drain, or a round/pipe vertical riser), and the
 * point on it; null over anything else (an elbow, flat-sided riser, empty paper).
 */
export function runSideUnder(model: ModelState, vop: ViewOnPaper, ids: readonly string[], paper: Vec2): RunSide | null {
  for (const id of ids) {
    const el = model.elements[id]
    if (el?.kind !== 'run_segment') continue
    const planLen = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y)
    const vertical = planLen < 1 && Math.abs(el.end.z - el.start.z) >= 1
    if (vertical) {
      // Round and pipe vertical risers take level side branches (auto-tee).
      if (el.size.shape === 'rect' || el.size.shape === 'oval') continue
      const at = runPointUnder(model, vop, id, paper)
      if (at) return { segmentId: id, at }
      continue
    }
    if (planLen < 1) continue
    if (Math.abs(el.start.z - el.end.z) > 0.5 && !(el.domain === 'pipe' && isPitchedOrLevel(el))) continue
    const at = runPointUnder(model, vop, id, paper)
    if (at) return { segmentId: id, at }
  }
  return null
}

/** A point a drawing gives the route: mm above project zero; `z` only where the drawing shows height (a section). */
export interface DrawingModelPoint {
  readonly x: number
  readonly y: number
  readonly z?: number
}

/** Split and Route on a drawing: the session's own tools, given model points instead of screen pixels. */
export interface RouteSplitBridge {
  previewSplit(id: string, at: RunPoint): string
  split(id: string, at: RunPoint): string
  /** What a click would do with the Route tool; `vertical`: straight up or down from the last point (a riser); `side`: on a straight run's side (a tap off it). */
  previewRoute(p: DrawingModelPoint, vertical: boolean, end: OpenEnd | null, side: RunSide | null): string | null
  clickRoute(p: DrawingModelPoint, vertical: boolean, end: OpenEnd | null, side: RunSide | null): string | null
  finishRoute(): string | null
  /** Esc: drop the route being drawn; false when there was none. */
  cancelRoute(): boolean
  routeLastPoint(): RunPoint | null
  routePreviewModel(): ModelState | null
  /** Optional O(k) list of element ids changed in the active route preview; null/absent falls back to scanning. */
  routePreviewChangedIds?(): readonly string[] | null
  /** Where the route checks found something along the route being drawn (a rated wall): a red tick goes across the route there. */
  routeTicks?(): readonly RunPoint[]
}

/** Levels in `model` whose floor elevation matches a plan view's floor (O(levels), typically 1). */
function planLevelsOf(model: ModelState, vop: ViewOnPaper): Array<{ readonly id: string; readonly elevationMm: number }> {
  if (vop.mapping.kind !== 'plan') return []
  const out: Array<{ readonly id: string; readonly elevationMm: number }> = []
  for (const lvl of elementsOfKind(model.elements, 'level')) {
    if (Math.abs(lvl.elevationMm - vop.mapping.floorMm) < 1) out.push({ id: lvl.id, elevationMm: lvl.elevationMm })
  }
  return out
}

/** Collect fittings directly linked to a nearby run segment (end links + hosted branch takeoffs). */
function collectLinkedFittingIds(seg: RunSegment, target: Set<string>): void {
  if (seg.links.start) target.add(seg.links.start.elementId)
  if (seg.links.end) target.add(seg.links.end.elementId)
  for (const bid of seg.branches) target.add(bid)
}

/**
 * The open run end nearest a paper point, within `toleranceMm` of drawing
 * distance; null when none is. Uses `@permitzip/bim-kernel`'s 4 m spatial cell
 * grid (`openEndsNear` / `runsNear`) and `ViewPickIndex` when available so
 * pointer hover inspects only local spatial cells (`O(local_cells)`).
 */
export function openEndNear(
  model: ModelState,
  vop: ViewOnPaper,
  paper: Vec2,
  toleranceMm: number,
  index?: ViewPickIndex | null,
): (OpenEnd & { readonly at: RunPoint }) | null {
  const p = paperToDrawing(vop, paper)
  const found: { best: (OpenEnd & { at: RunPoint; d: number }) | null } = { best: null }

  const consider = (elementId: string, port: string, at: RunPoint, levelFloorMm: number) => {
    if (!shownBy(vop, at, levelFloorMm)) return
    const d = vop.mapping.toDrawing(at)
    const dist = Math.hypot(d.u - p.x, d.v - p.y)
    if (dist <= toleranceMm && (!found.best || dist < found.best.d)) {
      found.best = { elementId, port, at, d: dist }
    }
  }

  const seenFittings = new Set<string>()
  const inspectFitting = (id: string) => {
    if (seenFittings.has(id)) return
    seenFittings.add(id)
    const el = model.elements[id]
    if (el?.kind !== 'run_fitting') return
    const f = floorOf(model, el.levelId)
    for (const q of el.ports) {
      if (q.link) continue
      consider(el.id, q.id, { x: q.position.x, y: q.position.y, z: q.position.z + f }, f)
    }
  }

  if (vop.mapping.kind === 'plan') {
    const levels = planLevelsOf(model, vop)
    for (const lvl of levels) {
      // O(local_cells) open segment ends via the 4 m kernel spatial index.
      for (const e of openEndsNear(model.elements, lvl.id, p, toleranceMm)) {
        consider(e.elementId, e.port, { x: e.position.x, y: e.position.y, z: e.position.z + lvl.elevationMm }, lvl.elevationMm)
      }
      // Check fittings linked to nearby runs in the same local cells (e.g. open tee/wye/elbow ports).
      const fittingIds = new Set<string>()
      for (const seg of runsNear(model.elements, lvl.id, p, toleranceMm + 600)) {
        collectLinkedFittingIds(seg, fittingIds)
      }
      for (const fid of fittingIds) inspectFitting(fid)
    }
    if (index) {
      for (const id of pickAt(index, p, toleranceMm)) inspectFitting(id)
    }
    return found.best ? { elementId: found.best.elementId, port: found.best.port, at: found.best.at } : null
  }

  // Sections & elevations: query the 2D ViewPickIndex spatial cells when available.
  if (index) {
    for (const id of pickAt(index, p, toleranceMm)) {
      const el = model.elements[id]
      if (!el) continue
      if (el.kind === 'run_segment') {
        const f = floorOf(model, el.levelId)
        if (!el.links.start) consider(el.id, 'start', { x: el.start.x, y: el.start.y, z: el.start.z + f }, f)
        if (!el.links.end) consider(el.id, 'end', { x: el.end.x, y: el.end.y, z: el.end.z + f }, f)
      } else if (el.kind === 'run_fitting') {
        inspectFitting(el.id)
      }
    }
    return found.best ? { elementId: found.best.elementId, port: found.best.port, at: found.best.at } : null
  }

  // Fallback for section calls without a ViewPickIndex.
  for (const el of elementsOfKind(model.elements, 'run_segment', 'run_fitting')) {
    const f = floorOf(model, el.levelId)
    if (el.kind === 'run_segment') {
      if (!el.links.start) consider(el.id, 'start', { x: el.start.x, y: el.start.y, z: el.start.z + f }, f)
      if (!el.links.end) consider(el.id, 'end', { x: el.end.x, y: el.end.y, z: el.end.z + f }, f)
    } else {
      inspectFitting(el.id)
    }
  }
  return found.best ? { elementId: found.best.elementId, port: found.best.port, at: found.best.at } : null
}

/** Is a model point in what the view looks at (a plan: its own level's height band; a section: between the cut and its far clip)? */
function shownBy(vop: ViewOnPaper, p: RunPoint, levelFloorMm: number): boolean {
  const m = vop.mapping
  if (m.kind === 'section') {
    const beyond = -m.toDrawing(p).depth
    return beyond >= -1 && beyond <= (m.depthRangeMm ?? Infinity) + 1
  }
  return m.kind === 'plan' && Math.abs(levelFloorMm - m.floorMm) < 1
}

/** Explicit CAD OSNAP classification rendered as distinct 2D SVG glyphs. */
export type OsnapKind = 'endpoint' | 'midpoint' | 'intersection' | 'perpendicular' | 'center' | 'tap' | 'grid'

export interface SnapHit {
  /** CAD OSNAP classification for rendering crisp 2D glyphs and compact badges. */
  readonly kind: OsnapKind
  /** The snapped paper point (kept as alias of `paperPoint` for backward compatibility). */
  readonly paper: Vec2
  /** The snapped paper point (mm on paper). */
  readonly paperPoint: Vec2
  /** The snapped model point (mm above project zero). */
  readonly modelPoint: RunPoint
  /** Human-readable snap description ("endpoint", "midpoint", "perpendicular", "tap", "elbow", "part"...). */
  readonly label: string
  /** Optional alignment/perpendicular tracking guide start point in paper mm. */
  readonly trackingFrom?: Vec2
  /** Element id snapped to, when applicable. */
  readonly elementId?: string
}

export interface SnapOnPaperOptions {
  /** Spatial view pick index for O(1) lookup of nearby parts, fittings, walls, and section runs. */
  readonly index?: ViewPickIndex | null
  /** Anchor point in model space (e.g. active route's last point or drag start) for perpendicular & alignment tracking OSNAPs. */
  readonly fromPoint?: RunPoint | null
  /** Optional model grid step (mm); falls back to a `grid` snap only when no geometric OSNAP hits. */
  readonly gridMm?: number | null
}

const OSNAP_PRIORITY: Readonly<Record<OsnapKind, number>> = {
  endpoint: 0,
  intersection: 1,
  midpoint: 2,
  center: 3,
  perpendicular: 4,
  tap: 5,
  grid: 6,
}

/** Max local segments checked pairwise for centerline intersections (keeps pairwise check strictly O(1)). */
const MAX_INTERSECTION_CANDIDATES = 16

/**
 * Returns `{ trackingFrom }` (in paper mm) when `target` is orthogonally
 * aligned (horizontal or vertical in the drawing frame) with `fromPoint`.
 */
export function alignmentTrackingFrom(vop: ViewOnPaper, fromPoint: RunPoint, target: RunPoint): { readonly trackingFrom?: Vec2 } {
  const df = vop.mapping.toDrawing(fromPoint)
  const dt = vop.mapping.toDrawing(target)
  const du = Math.abs(dt.u - df.u)
  const dv = Math.abs(dt.v - df.v)
  if (Math.hypot(du, dv) < 1) return {}
  if (du <= 2 || dv <= 2) {
    return { trackingFrom: drawingToPaper(vop, { x: df.u, y: df.v }) }
  }
  return {}
}

/** 2D intersection of two finite segments `(a0 -> a1)` and `(b0 -> b1)` in drawing coordinates. */
function segmentIntersection2D(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2, slackMm: number): { readonly pt: Vec2; readonly tA: number; readonly tB: number } | null {
  const dax = a1.x - a0.x
  const day = a1.y - a0.y
  const dbx = b1.x - b0.x
  const dby = b1.y - b0.y
  const den = dax * dby - day * dbx
  if (Math.abs(den) < 1e-6) return null
  const lenA = Math.hypot(dax, day)
  const lenB = Math.hypot(dbx, dby)
  if (lenA < 1 || lenB < 1) return null
  const dx = b0.x - a0.x
  const dy = b0.y - a0.y
  const tA = (dx * dby - dy * dbx) / den
  const tB = (dx * day - dy * dax) / den
  const padA = slackMm / lenA
  const padB = slackMm / lenB
  if (tA < -padA || tA > 1 + padA || tB < -padB || tB > 1 + padB) return null
  return { pt: { x: a0.x + dax * tA, y: a0.y + day * tA }, tA, tB }
}

/**
 * Spatial `O(local_cells)` 2D OSNAP on a drawing: finds the highest-priority
 * CAD snap (`endpoint`, `intersection`, `midpoint`, `center`, `perpendicular`,
 * `tap`, or optional `grid`) within `toleranceMm` (drawing mm) of `paper`,
 * skipping `exclude`. Uses `@permitzip/bim-kernel`'s `runsNear` spatial grid
 * and `ViewPickIndex` (`pickAt`) instead of scanning the full model.
 */
export function snapOnPaper(
  model: ModelState,
  vop: ViewOnPaper,
  paper: Vec2,
  toleranceMm: number,
  exclude: ReadonlySet<string>,
  options?: SnapOnPaperOptions,
): SnapHit | null {
  const p = paperToDrawing(vop, paper)
  const index = options?.index ?? null
  const fromPoint = options?.fromPoint ?? null
  const fromDrawing = fromPoint ? vop.mapping.toDrawing(fromPoint) : null
  const fromPaper = fromDrawing ? drawingToPaper(vop, { x: fromDrawing.u, y: fromDrawing.v }) : undefined

  interface Candidate {
    readonly kind: OsnapKind
    readonly priority: number
    readonly d: number
    readonly at: RunPoint
    readonly drawing: Vec2
    readonly label: string
    readonly trackingFrom?: Vec2
    readonly elementId?: string
  }

  const found: { best: Candidate | null } = { best: null }
  const consider = (
    kind: OsnapKind,
    at: RunPoint,
    label: string,
    levelFloorMm: number,
    elementId?: string,
    explicitTrackingFrom?: Vec2,
  ) => {
    if (!shownBy(vop, at, levelFloorMm)) return
    const dPt = vop.mapping.toDrawing(at)
    const dist = Math.hypot(dPt.u - p.x, dPt.v - p.y)
    if (dist > toleranceMm) return
    const priority = OSNAP_PRIORITY[kind]
    if (found.best && (priority > found.best.priority || (priority === found.best.priority && dist >= found.best.d))) return
    const tracking = explicitTrackingFrom ?? (fromPoint ? alignmentTrackingFrom(vop, fromPoint, at).trackingFrom : undefined)
    found.best = {
      kind,
      priority,
      d: dist,
      at,
      drawing: { x: dPt.u, y: dPt.v },
      label,
      ...(tracking ? { trackingFrom: tracking } : {}),
      ...(elementId ? { elementId } : {}),
    }
  }

  // 1. Collect strictly local candidate elements via spatial indices.
  const nearbySegments: RunSegment[] = []
  const seenSeg = new Set<string>()
  const extraIds = new Set<string>()

  const addSegment = (seg: RunSegment) => {
    if (exclude.has(seg.id) || seenSeg.has(seg.id)) return
    seenSeg.add(seg.id)
    nearbySegments.push(seg)
    collectLinkedFittingIds(seg, extraIds)
  }

  if (vop.mapping.kind === 'plan') {
    for (const lvl of planLevelsOf(model, vop)) {
      for (const seg of runsNear(model.elements, lvl.id, p, toleranceMm)) {
        addSegment(seg)
      }
    }
  }
  if (index) {
    for (const id of pickAt(index, p, toleranceMm)) {
      if (exclude.has(id)) continue
      const el = model.elements[id]
      if (!el) continue
      if (el.kind === 'run_segment') addSegment(el)
      else extraIds.add(id)
    }
  }

  // 2. Evaluate endpoints, midpoints, perpendicular foot, and side taps on local straight segments.
  const projectedSegs: Array<{
    readonly seg: RunSegment
    readonly floor: number
    readonly a: RunPoint
    readonly b: RunPoint
    readonly da: Vec2
    readonly db: Vec2
    readonly len2: number
  }> = []

  for (const seg of nearbySegments) {
    const f = floorOf(model, seg.levelId)
    const a: RunPoint = { x: seg.start.x, y: seg.start.y, z: seg.start.z + f }
    const b: RunPoint = { x: seg.end.x, y: seg.end.y, z: seg.end.z + f }
    consider('endpoint', a, 'endpoint', f, seg.id)
    consider('endpoint', b, 'endpoint', f, seg.id)

    const daRaw = vop.mapping.toDrawing(a)
    const dbRaw = vop.mapping.toDrawing(b)
    const da: Vec2 = { x: daRaw.u, y: daRaw.v }
    const db: Vec2 = { x: dbRaw.u, y: dbRaw.v }
    const ux = db.x - da.x
    const uy = db.y - da.y
    const len2 = ux * ux + uy * uy
    if (len2 < 1) continue

    projectedSegs.push({ seg, floor: f, a, b, da, db, len2 })

    // Midpoint (t = 0.5)
    const mid: RunPoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 }
    consider('midpoint', mid, 'midpoint', f, seg.id)

    // Perpendicular drop from `fromPoint` onto the segment centerline
    if (fromDrawing && fromPaper) {
      const tPerp = ((fromDrawing.u - da.x) * ux + (fromDrawing.v - da.y) * uy) / len2
      if (tPerp >= 0 && tPerp <= 1) {
        const footU = da.x + ux * tPerp
        const footV = da.y + uy * tPerp
        const perpOffset = Math.hypot(fromDrawing.u - footU, fromDrawing.v - footV)
        if (perpOffset > 1) {
          const perpAt: RunPoint = {
            x: a.x + (b.x - a.x) * tPerp,
            y: a.y + (b.y - a.y) * tPerp,
            z: a.z + (b.z - a.z) * tPerp,
          }
          consider('perpendicular', perpAt, 'perpendicular', f, seg.id, fromPaper)
        }
      }
    }

    // Side tap along interior of straight segment
    const tTap = ((p.x - da.x) * ux + (p.y - da.y) * uy) / len2
    if (tTap > 0.02 && tTap < 0.98) {
      const tapAt: RunPoint = {
        x: a.x + (b.x - a.x) * tTap,
        y: a.y + (b.y - a.y) * tTap,
        z: a.z + (b.z - a.z) * tTap,
      }
      consider('tap', tapAt, 'tap', f, seg.id)
    }
  }

  // 3. Pairwise centerline intersections across local segments (strictly capped to O(1)).
  const cap = Math.min(projectedSegs.length, MAX_INTERSECTION_CANDIDATES)
  for (let i = 0; i < cap; i++) {
    const s1 = projectedSegs[i]
    if (!s1) break
    for (let j = i + 1; j < cap; j++) {
      const s2 = projectedSegs[j]
      if (!s2) break
      const hit = segmentIntersection2D(s1.da, s1.db, s2.da, s2.db, toleranceMm)
      if (!hit) continue
      const tA = Math.min(1, Math.max(0, hit.tA))
      const at: RunPoint = {
        x: s1.a.x + (s1.b.x - s1.a.x) * tA,
        y: s1.a.y + (s1.b.y - s1.a.y) * tA,
        z: s1.a.z + (s1.b.z - s1.a.z) * tA,
      }
      consider('intersection', at, 'intersection', s1.floor, s1.seg.id)
    }
  }

  // 4. Local fittings, parts, and walls from linked runs + ViewPickIndex.
  for (const id of extraIds) {
    if (exclude.has(id)) continue
    const el = model.elements[id]
    if (!el) continue
    if (el.kind === 'run_fitting') {
      const f = floorOf(model, el.levelId)
      consider('center', { x: el.position.x, y: el.position.y, z: el.position.z + f }, el.fittingType === 'elbow' ? 'elbow' : 'fitting', f, el.id)
    } else if (el.kind === 'part') {
      const f = floorOf(model, el.levelId)
      consider('center', { x: el.position.x, y: el.position.y, z: el.offsetMm + f }, 'part', f, el.id)
    } else if (el.kind === 'wall') {
      const f = floorOf(model, el.partition?.level ?? '')
      consider('endpoint', { x: el.start.x, y: el.start.y, z: f }, 'wall end', f, el.id)
      consider('endpoint', { x: el.end.x, y: el.end.y, z: f }, 'wall end', f, el.id)
      consider('midpoint', { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2, z: f }, 'wall midpoint', f, el.id)
    }
  }

  if (found.best) {
    const hit = found.best
    const paperPoint = drawingToPaper(vop, hit.drawing)
    return {
      kind: hit.kind,
      paper: paperPoint,
      paperPoint,
      modelPoint: hit.at,
      label: hit.label,
      ...(hit.trackingFrom ? { trackingFrom: hit.trackingFrom } : {}),
      ...(hit.elementId ? { elementId: hit.elementId } : {}),
    }
  }

  // 5. Optional drafting grid fallback when no geometric OSNAP hit.
  const gridMm = options?.gridMm ?? null
  if (gridMm && gridMm > 0 && vop.mapping.kind === 'plan') {
    const gx = Math.round(p.x / gridMm) * gridMm
    const gy = Math.round(p.y / gridMm) * gridMm
    const mPt = vop.mapping.toModel({ x: gx, y: gy }, fromPoint ? vop.mapping.depthOf(fromPoint) : undefined)
    if (mPt) {
      const paperPoint = drawingToPaper(vop, { x: gx, y: gy })
      const tracking = fromPoint ? alignmentTrackingFrom(vop, fromPoint, mPt).trackingFrom : undefined
      return {
        kind: 'grid',
        paper: paperPoint,
        paperPoint,
        modelPoint: mPt,
        label: 'grid',
        ...(tracking ? { trackingFrom: tracking } : {}),
      }
    }
  }

  return null
}

export function isRunPiece(el: BimElement | undefined): el is Extract<BimElement, { kind: 'run_segment' | 'run_fitting' }> {
  return el?.kind === 'run_segment' || el?.kind === 'run_fitting'
}

function floorOf(model: ModelState, levelId: string): number {
  const level = model.elements[levelId]
  return level?.kind === 'level' ? level.elevationMm : 0
}

/** A run piece's ends above project zero (the drawing frame's z). */
function absEnds(model: ModelState, el: Extract<BimElement, { kind: 'run_segment' }>): [RunPoint, RunPoint] {
  const f = floorOf(model, el.levelId)
  return [
    { x: el.start.x, y: el.start.y, z: el.start.z + f },
    { x: el.end.x, y: el.end.y, z: el.end.z + f },
  ]
}

/**
 * The model point on a run piece under a paper point: the nearest point along
 * a straight piece as the drawing shows it (a riser seen from above grabs its
 * middle, so it moves whole), or an elbow's centre.
 */
export function runPointUnder(model: ModelState, vop: ViewOnPaper, id: string, paper: Vec2): RunPoint | null {
  const el = model.elements[id]
  if (el?.kind === 'run_fitting') {
    const f = floorOf(model, el.levelId)
    return { x: el.position.x, y: el.position.y, z: el.position.z + f }
  }
  if (el?.kind !== 'run_segment') return null
  const [a, b] = absEnds(model, el)
  const p = paperToDrawing(vop, paper)
  const da = vop.mapping.toDrawing(a)
  const db = vop.mapping.toDrawing(b)
  const ux = db.u - da.u
  const uy = db.v - da.v
  const len2 = ux * ux + uy * uy
  const t = len2 < 1 ? 0.5 : Math.min(1, Math.max(0, ((p.x - da.u) * ux + (p.y - da.v) * uy) / len2))
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }
}

/**
 * The model move for a run drag on paper. Plans move in plan; Shift on a plan
 * turns the drag's up/down into a height change (up on paper is up), since a
 * plan has no vertical to drag along. Sections keep to along-the-cut or
 * up-and-down, whichever the drag is more of (a riser stays plumb, a level run
 * level); Shift lets a section drag go both ways.
 */
export function runDragDelta(vop: ViewOnPaper, from: Vec2, to: Vec2, shift: boolean): RunPoint | null {
  if (vop.mapping.kind === 'plan' && shift) return { x: 0, y: 0, z: Math.round((from.y - to.y) * vop.frame.scale) }
  return dragToModel(vop, from, to, vop.mapping.kind === 'section' && shift)
}

function across(size: RunSize, vertical: boolean, section: boolean): number {
  const w = size.shape === 'rect' || size.shape === 'oval' ? size.width : size.shape === 'round' ? size.diameter : size.shape === 'pipe' ? size.nominalMm : size.tradeSizeMm
  const h = size.shape === 'rect' || size.shape === 'oval' ? size.height : w
  // A plan sees a level piece's width; a section sees its height, and a riser's width either way.
  return section && !vertical ? h : w
}

export interface RunPreviewStroke {
  readonly id: string
  readonly a: Vec2
  readonly b: Vec2
  /** Paper mm. */
  readonly width: number
}

/**
 * The pieces a run drag or route preview changes, drawn on paper: one stroke
 * per changed straight piece, a dot per changed fitting. When `changedIds` is
 * supplied, iterates ONLY those ids (`O(k)`) instead of scanning the entire
 * `after.elements` record (`O(N)`).
 */
export function runPreviewOnPaper(
  before: ModelState,
  after: ModelState,
  vop: ViewOnPaper,
  limit: number,
  changedIds?: readonly string[] | null,
): RunPreviewStroke[] {
  if (before === after || limit <= 0) return []
  const out: RunPreviewStroke[] = []
  const section = vop.mapping.kind === 'section'
  const onPaper = (p: RunPoint) => {
    const d = vop.mapping.toDrawing(p)
    return drawingToPaper(vop, { x: d.u, y: d.v })
  }
  const emit = (id: string, el: BimElement | undefined) => {
    if (!el || before.elements[id] === el) return
    if (el.kind === 'run_segment') {
      const [a, b] = absEnds(after, el)
      const vertical = Math.hypot(b.x - a.x, b.y - a.y) < 1
      out.push({ id, a: onPaper(a), b: onPaper(b), width: across(el.size, vertical, section) / vop.frame.scale })
    } else if (el.kind === 'run_fitting') {
      const f = floorOf(after, el.levelId)
      const c = onPaper({ x: el.position.x, y: el.position.y, z: el.position.z + f })
      const size = el.ports[0]?.size
      if (size) out.push({ id, a: c, b: c, width: across(size, false, section) / vop.frame.scale })
    }
  }
  if (changedIds != null) {
    for (const id of changedIds) {
      if (out.length >= limit) break
      emit(id, after.elements[id])
    }
    return out
  }
  for (const [id, el] of elementEntries(after.elements)) {
    if (out.length >= limit) break
    emit(id, el)
  }
  return out
}
