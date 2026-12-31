// SPDX-License-Identifier: Apache-2.0
import {
  displayContextOf,
  displayResolver,
  elementsOfKind,
  isLiveElement,
  spaceOutlines,
  type ModelState,
  type Vec2,
  type ViewElement,
} from '@permitzip/bim-kernel'
import {
  DEFAULT_LINT_CONFIG,
  LintEngine,
  evaluateRiskReport,
  openQuestionsOf,
  type Finding,
  type RiskBucket,
  type RiskReport,
} from '@permitzip/bim-lint'
import { requireAddOns } from '../../contracts/building-model/add-ons'

/**
 * Pure computation for the interactive plan overlay of design risk buckets (#2282).
 *
 * Reuses `@permitzip/bim-lint`'s `evaluateRiskReport` and `openQuestionsOf` directly
 * (zero duplicate bucketing or scoring). Never renders on printed sheets or PDFs.
 */

export const RISK_OVERLAY_TIERS = ['low', 'medium', 'high'] as const
export type RiskOverlayTier = (typeof RISK_OVERLAY_TIERS)[number]

export interface RiskOverlayRoom {
  readonly key: string
  readonly roomId: string
  readonly label: string
  readonly bucket: RiskBucket
  readonly outlines: readonly (readonly Vec2[])[]
  readonly centroid: Vec2
  readonly tier: RiskOverlayTier
  readonly densityValue: number | null
}

export interface RiskPlanOverlayData {
  readonly levelId: string
  readonly levelName: string
  readonly report: RiskReport
  readonly rooms: readonly RiskOverlayRoom[]
  readonly levelOnlyBucket: RiskBucket | null
  readonly maxDensity: number
  readonly totalFindings: number
}

export interface ComputeRiskPlanOverlayOptions {
  /** Optional pre-computed coordination findings (for tests or shared coordination cache). */
  readonly findings?: readonly Finding[]
  /** Optional active view so hidden groups on the view are excluded from shading and legend. */
  readonly view?: ViewElement | null
}

function polygonCentroid(points: readonly Vec2[]): Vec2 {
  if (points.length === 0) return { x: 0, y: 0 }
  let sx = 0
  let sy = 0
  for (const p of points) {
    sx += p.x
    sy += p.y
  }
  return { x: sx / points.length, y: sy / points.length }
}

function outlinesOfRoomOrSpace(model: ModelState, id: string): readonly (readonly Vec2[])[] {
  const el = model.elements[id]
  if (!isLiveElement(el)) return []
  if (el.kind === 'room') return el.outline.length >= 3 ? [el.outline] : []
  if (el.kind === 'space') return spaceOutlines(model.elements, el).filter((o) => o.length >= 3)
  return []
}

function roomLabel(bucket: RiskBucket): string {
  const num = bucket.roomNumber?.trim()
  const name = bucket.roomName?.trim()
  if (num && name) return `${num} ${name}`
  return name || num || bucket.roomId || bucket.key
}

/**
 * Classifies a bucket into low / medium / high shading tiers using density
 * (findings per 1,000 sf or 100 m²) relative to the densest room on the level,
 * matching G-940's 1/3 and 2/3 thresholds. Falls back to raw count when no room
 * on the level has a measurable area. Never produces a composite risk score.
 */
export function riskOverlayTierOf(densityValue: number | null, maxDensity: number, total: number, maxTotal: number): RiskOverlayTier {
  if (maxDensity > 0 && densityValue !== null && densityValue > 0) {
    const ratio = densityValue / maxDensity
    if (ratio > 2 / 3) return 'high'
    if (ratio > 1 / 3) return 'medium'
    return 'low'
  }
  if (maxTotal > 0) {
    const ratio = total / maxTotal
    if (ratio > 2 / 3) return 'high'
    if (ratio > 1 / 3) return 'medium'
  }
  return 'low'
}

export function formatRiskSourceLabel(source: string): string {
  if (source === 'clashes') return 'Clashes'
  if (source === 'questions:open') return 'Open questions'
  if (source.startsWith('ruleset:')) return `Lint (${source.slice('ruleset:'.length)})`
  return source
}

/**
 * Runs the shared `evaluateRiskReport` bucketing for `levelId` and resolves the
 * active level's room/space footprints for interactive SVG shading.
 */
export function computeRiskPlanOverlay(
  model: ModelState,
  levelId: string,
  options: ComputeRiskPlanOverlayOptions = {},
): RiskPlanOverlayData {
  const levelEl = elementsOfKind(model.elements, 'level').find((l) => l.id === levelId)
  const levelName = levelEl?.name ?? levelId

  let findings: readonly Finding[]
  if (options.findings !== undefined) {
    findings = options.findings
  } else {
    const run = () => {
      const engine = new LintEngine()
      engine.build(model, [])
      return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: 'coordination' } })
    }
    try {
      findings = requireAddOns().host.withPinnedPacks(model, run)
    } catch {
      findings = run()
    }
  }

  const resolver = options.view ? displayResolver(model, displayContextOf(options.view)) : null
  const isVisibleElement = (id: string): boolean => {
    if (!resolver) return true
    const el = model.elements[id]
    if (!isLiveElement(el)) return false
    return resolver(el).visible
  }

  // If a view hides certain groups (for example Showcase G-940's rooms on the main campus plan),
  // exclude findings and questions belonging only to hidden elements so the active plan's legend
  // and density tiers reflect what the reader sees on this plan.
  const visibleFindings = resolver
    ? findings.filter((f) => f.elementIds.length === 0 || f.elementIds.some(isVisibleElement))
    : findings
  const openQuestions = openQuestionsOf(model)
  const visibleQuestions = resolver
    ? openQuestions.filter((q) => {
        if (!isVisibleElement(q.id)) return false
        return q.anchor.elementIds.length === 0 || q.anchor.elementIds.some(isVisibleElement)
      })
    : openQuestions

  const report = evaluateRiskReport(
    model,
    [{ source: 'clashes', findings: visibleFindings }],
    visibleQuestions,
    { levels: [levelId], bucket: 'room', maxBuckets: 200 },
  )

  const roomCandidates: { readonly bucket: RiskBucket; readonly roomId: string; readonly outlines: readonly (readonly Vec2[])[] }[] = []
  let levelOnlyBucket: RiskBucket | null = null

  for (const bucket of report.buckets) {
    if (bucket.total <= 0) continue
    if (!bucket.roomId) {
      if (bucket.levelId === levelId) levelOnlyBucket = bucket
      continue
    }
    if (!isVisibleElement(bucket.roomId)) continue
    const outlines = outlinesOfRoomOrSpace(model, bucket.roomId)
    if (outlines.length === 0) continue
    roomCandidates.push({ bucket, roomId: bucket.roomId, outlines })
  }

  const maxDensity = roomCandidates.reduce((m, c) => Math.max(m, c.bucket.density?.total ?? 0), 0)
  const maxTotal = roomCandidates.reduce((m, c) => Math.max(m, c.bucket.total), 0)

  const rooms: RiskOverlayRoom[] = roomCandidates.map(({ bucket, roomId, outlines }) => {
    const densityValue = bucket.density?.total ?? null
    const firstOutline = outlines[0] ?? []
    return {
      key: bucket.key,
      roomId,
      label: roomLabel(bucket),
      bucket,
      outlines,
      centroid: polygonCentroid(firstOutline),
      tier: riskOverlayTierOf(densityValue, maxDensity, bucket.total, maxTotal),
      densityValue,
    }
  })

  const totalFindings = rooms.reduce((sum, r) => sum + r.bucket.total, 0) + (levelOnlyBucket?.total ?? 0)

  return {
    levelId,
    levelName,
    report,
    rooms,
    levelOnlyBucket,
    maxDensity,
    totalFindings,
  }
}
