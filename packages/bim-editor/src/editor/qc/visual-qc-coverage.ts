import { z } from 'zod'

/**
 * Read-only Visual QC coverage evaluator and `report.json` coverage builder.
 *
 * Pure, deterministic, zero side effects, zero model calls:
 * - Validates external QC run snapshots at the boundary with Zod (`z.looseObject`).
 * - Classifies every top-level editor region as `seen`, `partly_seen`, or `not_seen`
 *   with plain-language reasons (scroll extents, truncated AX/DOM subtrees,
 *   collapsed panels, late-appearing dialogs/menus, missing captures).
 * - Reports every requested check that could not run with an explicit reason
 *   instead of silently skipping it.
 * - Enforces fail-closed absence semantics: an absence check on any `partly_seen`
 *   or `not_seen` region returns `unknown`, never `pass`.
 */

export const VISUAL_QC_COVERAGE_STATUSES = ['seen', 'partly_seen', 'not_seen'] as const
export type VisualQcCoverageStatus = (typeof VISUAL_QC_COVERAGE_STATUSES)[number]

export const ABSENCE_CHECK_OUTCOMES = ['pass', 'fail', 'unknown'] as const
export type AbsenceCheckOutcome = (typeof ABSENCE_CHECK_OUTCOMES)[number]

export interface VisualQcCapture {
  readonly id: string
  readonly kind?: string
  readonly hasScreenshot?: boolean
  readonly theme?: string
  readonly viewportWidthPx?: number
  readonly viewportHeightPx?: number
  readonly capturedAtMs?: number
  readonly step?: number
  readonly regionIds?: readonly string[]
  readonly digestSha384?: string
}

export interface VisualQcScrollExtent {
  readonly label?: string
  readonly totalRows?: number
  readonly visibleRows?: number
  readonly seenRows?: number
  readonly scrollHeight?: number
  readonly clientHeight?: number
  readonly scrollWidth?: number
  readonly clientWidth?: number
}

export interface VisualQcTreeCoverage {
  readonly walked?: boolean
  readonly truncated?: boolean
  readonly unwalkedSubtreeCount?: number
  readonly nodeLimit?: number
  readonly walkedNodeCount?: number
}

export interface VisualQcRegionObservation {
  readonly id: string
  readonly label: string
  readonly kind: string
  readonly captured?: boolean
  readonly captureIds?: readonly string[]
  readonly capturedThemes?: readonly string[]
  readonly capturedWidthsPx?: readonly number[]
  readonly collapsed?: boolean
  readonly openedAfterCapture?: boolean
  readonly appearedAtMs?: number
  readonly appearedAtStep?: number
  readonly scroll?: VisualQcScrollExtent
  readonly scrollAreas?: readonly VisualQcScrollExtent[]
  readonly tree?: VisualQcTreeCoverage
  readonly truncated?: boolean
  readonly unwalkedSubtreeCount?: number
  readonly requiredThemes?: readonly string[]
  readonly requiredWidthsPx?: readonly number[]
}

export interface VisualQcRequestedCheck {
  readonly id: string
  readonly label?: string
  readonly kind?: string
  readonly requiresScreenshot?: boolean
  readonly viewportWidthPx?: number
  readonly theme?: string
  readonly regionIds?: readonly string[]
  readonly ran?: boolean
  readonly skipReason?: string
}

export interface VisualQcFinding {
  readonly id?: string
  readonly checkId: string
  readonly regionId?: string
  readonly severity: string
  readonly message: string
}

export interface VisualQcRunSnapshot {
  readonly schemaVersion?: number
  readonly url?: string
  readonly target?: string
  readonly capturedAt?: string
  readonly expectedThemes?: readonly string[]
  readonly expectedWidthsPx?: readonly number[]
  readonly captures: readonly VisualQcCapture[]
  readonly regions: readonly VisualQcRegionObservation[]
  readonly requestedChecks?: readonly VisualQcRequestedCheck[]
  readonly findings?: readonly VisualQcFinding[]
}

export interface VisualQcRegionCoverage {
  readonly id: string
  readonly label: string
  readonly kind: string
  readonly status: VisualQcCoverageStatus
  readonly reasons: readonly string[]
  readonly capturedThemes: readonly string[]
  readonly capturedWidthsPx: readonly number[]
}

export interface VisualQcSkippedCheck {
  readonly checkId: string
  readonly label: string
  readonly reason: string
  readonly viewportWidthPx?: number
  readonly theme?: string
  readonly regionIds?: readonly string[]
}

export interface VisualQcCoverageSummary {
  readonly totalRegions: number
  readonly seen: number
  readonly partlySeen: number
  readonly notSeen: number
  readonly skippedChecks: number
  readonly line: string
}

export interface VisualQcCoverage {
  readonly regions: readonly VisualQcRegionCoverage[]
  readonly skippedChecks: readonly VisualQcSkippedCheck[]
  readonly summary: VisualQcCoverageSummary
}

export interface AbsenceCheckRequest {
  readonly checkId: string
  readonly label?: string
  readonly regionIds?: readonly string[]
}

export interface AbsenceCheckResult {
  readonly checkId: string
  readonly label: string
  readonly outcome: AbsenceCheckOutcome
  readonly findingCount: number
  readonly reasons: readonly string[]
  readonly checkedRegionIds: readonly string[]
  readonly incompleteRegionIds: readonly string[]
}

export interface VisualQcReport {
  readonly schemaVersion: 1
  readonly url?: string
  readonly target?: string
  readonly capturedAt?: string
  readonly findings: readonly VisualQcFinding[]
  readonly coverage: VisualQcCoverage
  readonly absenceChecks?: readonly AbsenceCheckResult[]
}

export type ParseVisualQcSnapshotResult =
  | { readonly ok: true; readonly snapshot: VisualQcRunSnapshot }
  | { readonly ok: false; readonly error: string; readonly issues: readonly string[] }

const nonEmptyString = z.string().trim().min(1)
const nonNegativeInt = z.number().int().nonnegative()
const nonNegativeFinite = z.number().finite().nonnegative()
const positiveFinite = z.number().finite().positive()

export const visualQcCaptureSchema: z.ZodType<VisualQcCapture> = z.looseObject({
  id: nonEmptyString,
  kind: nonEmptyString.optional(),
  hasScreenshot: z.boolean().optional(),
  theme: nonEmptyString.optional(),
  viewportWidthPx: positiveFinite.optional(),
  viewportHeightPx: positiveFinite.optional(),
  capturedAtMs: nonNegativeFinite.optional(),
  step: nonNegativeInt.optional(),
  regionIds: z.array(nonEmptyString).optional(),
  digestSha384: nonEmptyString.optional(),
})

export const visualQcScrollExtentSchema: z.ZodType<VisualQcScrollExtent> = z.looseObject({
  label: nonEmptyString.optional(),
  totalRows: nonNegativeInt.optional(),
  visibleRows: nonNegativeInt.optional(),
  seenRows: nonNegativeInt.optional(),
  scrollHeight: nonNegativeFinite.optional(),
  clientHeight: nonNegativeFinite.optional(),
  scrollWidth: nonNegativeFinite.optional(),
  clientWidth: nonNegativeFinite.optional(),
})

export const visualQcTreeCoverageSchema: z.ZodType<VisualQcTreeCoverage> = z.looseObject({
  walked: z.boolean().optional(),
  truncated: z.boolean().optional(),
  unwalkedSubtreeCount: nonNegativeInt.optional(),
  nodeLimit: nonNegativeInt.optional(),
  walkedNodeCount: nonNegativeInt.optional(),
})

export const visualQcRegionObservationSchema: z.ZodType<VisualQcRegionObservation> = z.looseObject({
  id: nonEmptyString,
  label: nonEmptyString,
  kind: nonEmptyString,
  captured: z.boolean().optional(),
  captureIds: z.array(nonEmptyString).optional(),
  capturedThemes: z.array(nonEmptyString).optional(),
  capturedWidthsPx: z.array(positiveFinite).optional(),
  collapsed: z.boolean().optional(),
  openedAfterCapture: z.boolean().optional(),
  appearedAtMs: nonNegativeFinite.optional(),
  appearedAtStep: nonNegativeInt.optional(),
  scroll: visualQcScrollExtentSchema.optional(),
  scrollAreas: z.array(visualQcScrollExtentSchema).optional(),
  tree: visualQcTreeCoverageSchema.optional(),
  truncated: z.boolean().optional(),
  unwalkedSubtreeCount: nonNegativeInt.optional(),
  requiredThemes: z.array(nonEmptyString).optional(),
  requiredWidthsPx: z.array(positiveFinite).optional(),
})

export const visualQcRequestedCheckSchema: z.ZodType<VisualQcRequestedCheck> = z.looseObject({
  id: nonEmptyString,
  label: nonEmptyString.optional(),
  kind: nonEmptyString.optional(),
  requiresScreenshot: z.boolean().optional(),
  viewportWidthPx: positiveFinite.optional(),
  theme: nonEmptyString.optional(),
  regionIds: z.array(nonEmptyString).optional(),
  ran: z.boolean().optional(),
  skipReason: nonEmptyString.optional(),
})

export const visualQcFindingSchema: z.ZodType<VisualQcFinding> = z.looseObject({
  id: nonEmptyString.optional(),
  checkId: nonEmptyString,
  regionId: nonEmptyString.optional(),
  severity: nonEmptyString,
  message: z.string(),
})

export const visualQcRunSnapshotSchema: z.ZodType<VisualQcRunSnapshot> = z.looseObject({
  schemaVersion: nonNegativeInt.optional(),
  url: nonEmptyString.optional(),
  target: nonEmptyString.optional(),
  capturedAt: nonEmptyString.optional(),
  expectedThemes: z.array(nonEmptyString).optional(),
  expectedWidthsPx: z.array(positiveFinite).optional(),
  captures: z.array(visualQcCaptureSchema),
  regions: z.array(visualQcRegionObservationSchema),
  requestedChecks: z.array(visualQcRequestedCheckSchema).optional(),
  findings: z.array(visualQcFindingSchema).optional(),
})

export const visualQcRegionCoverageSchema: z.ZodType<VisualQcRegionCoverage> = z.looseObject({
  id: nonEmptyString,
  label: nonEmptyString,
  kind: nonEmptyString,
  status: z.enum(VISUAL_QC_COVERAGE_STATUSES),
  reasons: z.array(z.string()),
  capturedThemes: z.array(z.string()),
  capturedWidthsPx: z.array(z.number()),
})

export const visualQcSkippedCheckSchema: z.ZodType<VisualQcSkippedCheck> = z.looseObject({
  checkId: nonEmptyString,
  label: nonEmptyString,
  reason: z.string(),
  viewportWidthPx: positiveFinite.optional(),
  theme: nonEmptyString.optional(),
  regionIds: z.array(nonEmptyString).optional(),
})

export const visualQcCoverageSummarySchema: z.ZodType<VisualQcCoverageSummary> = z.looseObject({
  totalRegions: nonNegativeInt,
  seen: nonNegativeInt,
  partlySeen: nonNegativeInt,
  notSeen: nonNegativeInt,
  skippedChecks: nonNegativeInt,
  line: z.string(),
})

export const visualQcCoverageSchema: z.ZodType<VisualQcCoverage> = z.looseObject({
  regions: z.array(visualQcRegionCoverageSchema),
  skippedChecks: z.array(visualQcSkippedCheckSchema),
  summary: visualQcCoverageSummarySchema,
})

export const absenceCheckResultSchema: z.ZodType<AbsenceCheckResult> = z.looseObject({
  checkId: nonEmptyString,
  label: nonEmptyString,
  outcome: z.enum(ABSENCE_CHECK_OUTCOMES),
  findingCount: nonNegativeInt,
  reasons: z.array(z.string()),
  checkedRegionIds: z.array(z.string()),
  incompleteRegionIds: z.array(z.string()),
})

export const visualQcReportSchema: z.ZodType<VisualQcReport> = z.looseObject({
  schemaVersion: z.literal(1),
  url: nonEmptyString.optional(),
  target: nonEmptyString.optional(),
  capturedAt: nonEmptyString.optional(),
  findings: z.array(visualQcFindingSchema),
  coverage: visualQcCoverageSchema,
  absenceChecks: z.array(absenceCheckResultSchema).optional(),
})

/** Sub-pixel rounding tolerance when comparing `scrollHeight`/`clientHeight` and widths. */
const SCROLL_OVERFLOW_TOLERANCE_PX = 2

/**
 * Validate an external Visual QC snapshot at the boundary.
 * Rejects malformed shapes and duplicate region IDs cleanly without silently
 * fabricating empty defaults.
 */
export function parseVisualQcSnapshot(
  input: unknown,
  sourceLabel = 'Visual QC snapshot',
): ParseVisualQcSnapshotResult {
  const parsed = visualQcRunSnapshotSchema.safeParse(input)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '<root>'
      return `${path}: ${issue.message}`
    })
    return {
      ok: false,
      error: `Invalid ${sourceLabel}: ${issues.join('; ')}`,
      issues,
    }
  }

  const seenRegionIds = new Set<string>()
  const duplicateRegionIds: string[] = []
  for (const region of parsed.data.regions) {
    if (seenRegionIds.has(region.id)) {
      duplicateRegionIds.push(region.id)
    } else {
      seenRegionIds.add(region.id)
    }
  }
  if (duplicateRegionIds.length > 0) {
    const uniqueDupes = [...new Set<string>(duplicateRegionIds)]
    const issue = `regions: duplicate region id(s): ${uniqueDupes.join(', ')}`
    return {
      ok: false,
      error: `Invalid ${sourceLabel}: ${issue}`,
      issues: [issue],
    }
  }

  return { ok: true, snapshot: parsed.data }
}

function isScreenshotCapture(capture: VisualQcCapture): boolean {
  if (capture.hasScreenshot === false) return false
  if (capture.hasScreenshot === true) return true
  return capture.kind === undefined || capture.kind === 'screenshot'
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
  return out
}

function dedupeNumbers(values: readonly number[]): readonly number[] {
  const seen = new Set<number>()
  const out: number[] = []
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
  return out
}

function matchingScreenshotCapturesForRegion(
  region: VisualQcRegionObservation,
  screenshotCaptures: readonly VisualQcCapture[],
  captureById: ReadonlyMap<string, VisualQcCapture>,
): readonly VisualQcCapture[] {
  if (region.captured === false) return []

  const explicitIds = new Set<string>(region.captureIds ?? [])
  const matched: VisualQcCapture[] = []
  const matchedIds = new Set<string>()

  for (const captureId of explicitIds) {
    const capture = captureById.get(captureId)
    if (capture && isScreenshotCapture(capture) && !matchedIds.has(capture.id)) {
      matchedIds.add(capture.id)
      matched.push(capture)
    }
  }

  for (const capture of screenshotCaptures) {
    if (capture.regionIds?.includes(region.id) && !matchedIds.has(capture.id)) {
      matchedIds.add(capture.id)
      matched.push(capture)
    }
  }

  // If the region explicitly attests `captured: true` without narrowing to specific
  // capture IDs, associate viewport-wide screenshot captures (those without a
  // narrower `regionIds` list) so theme and viewport width metadata carry through.
  if (matched.length === 0 && region.captured === true && explicitIds.size === 0) {
    for (const capture of screenshotCaptures) {
      if (capture.regionIds === undefined && !matchedIds.has(capture.id)) {
        matchedIds.add(capture.id)
        matched.push(capture)
      }
    }
  }

  return matched
}

function isOpenedAfterCapture(
  region: VisualQcRegionObservation,
  screenshotCaptures: readonly VisualQcCapture[],
  regionCaptures: readonly VisualQcCapture[],
): boolean {
  if (region.openedAfterCapture === true) return true

  const relevantCaptures = regionCaptures.length > 0 ? regionCaptures : screenshotCaptures
  if (relevantCaptures.length === 0) return false

  if (region.appearedAtMs !== undefined) {
    const timedCaptures = relevantCaptures.filter((c) => c.capturedAtMs !== undefined)
    if (
      timedCaptures.length > 0 &&
      timedCaptures.every((c) => (c.capturedAtMs ?? Number.POSITIVE_INFINITY) < (region.appearedAtMs ?? 0))
    ) {
      return true
    }
  }

  if (region.appearedAtStep !== undefined) {
    const steppedCaptures = relevantCaptures.filter((c) => c.step !== undefined)
    if (
      steppedCaptures.length > 0 &&
      steppedCaptures.every((c) => (c.step ?? Number.POSITIVE_INFINITY) < (region.appearedAtStep ?? 0))
    ) {
      return true
    }
  }

  return false
}

function formatCollapsedReason(kind: string): string {
  const normalized = kind.trim().toLowerCase()
  if (normalized === 'panel' || normalized === 'other' || normalized === '') {
    return 'collapsed panel'
  }
  return `collapsed ${normalized}`
}

function formatOpenedAfterCaptureReason(kind: string): string {
  const normalized = kind.trim().toLowerCase()
  if (normalized === 'dialog') return 'dialog opened after capture'
  if (normalized === 'menu') return 'menu opened after capture'
  if (normalized === 'overlay') return 'overlay opened after capture'
  if (normalized === '' || normalized === 'other') return 'opened after capture'
  return `${normalized} opened after capture`
}

function collectScrollReasons(region: VisualQcRegionObservation): readonly string[] {
  const areas: VisualQcScrollExtent[] = []
  if (region.scroll) areas.push(region.scroll)
  if (region.scrollAreas) areas.push(...region.scrollAreas)

  const reasons: string[] = []
  for (const area of areas) {
    const prefix = area.label ? `${area.label}: ` : ''
    let recordedVertical = false

    const rawSeenRows = area.seenRows ?? area.visibleRows
    if (area.totalRows !== undefined && rawSeenRows !== undefined) {
      const effectiveSeen = Math.min(rawSeenRows, area.totalRows)
      if (area.totalRows > effectiveSeen) {
        reasons.push(`${prefix}${area.totalRows} rows, ${effectiveSeen} seen`)
        recordedVertical = true
      }
    }

    if (
      !recordedVertical &&
      area.scrollHeight !== undefined &&
      area.clientHeight !== undefined &&
      area.scrollHeight > area.clientHeight + SCROLL_OVERFLOW_TOLERANCE_PX
    ) {
      reasons.push(
        `${prefix}${Math.round(area.scrollHeight)} px tall, ${Math.round(area.clientHeight)} px visible`,
      )
    }

    if (
      area.scrollWidth !== undefined &&
      area.clientWidth !== undefined &&
      area.scrollWidth > area.clientWidth + SCROLL_OVERFLOW_TOLERANCE_PX
    ) {
      reasons.push(
        `${prefix}${Math.round(area.scrollWidth)} px wide, ${Math.round(area.clientWidth)} px visible`,
      )
    }
  }

  return reasons
}

function isSubtreeTruncated(region: VisualQcRegionObservation): boolean {
  if (region.truncated === true) return true
  if ((region.unwalkedSubtreeCount ?? 0) > 0) return true
  if (region.tree?.truncated === true) return true
  if (region.tree?.walked === false) return true
  if ((region.tree?.unwalkedSubtreeCount ?? 0) > 0) return true
  return false
}

function formatSummaryLine(
  totalRegions: number,
  seen: number,
  partlySeen: number,
  notSeen: number,
  skippedChecks: number,
): string {
  const regionWord = totalRegions === 1 ? 'region' : 'regions'
  let line = `${seen} of ${totalRegions} top-level ${regionWord} fully checked`

  const partialParts: string[] = []
  if (partlySeen > 0) partialParts.push(`${partlySeen} partly seen`)
  if (notSeen > 0) partialParts.push(`${notSeen} not seen`)
  if (partialParts.length > 0) {
    line += ` (${partialParts.join(', ')})`
  }

  if (skippedChecks > 0) {
    const checkWord = skippedChecks === 1 ? 'check' : 'checks'
    line += `; ${skippedChecks} ${checkWord} not run`
  }

  return line
}

function evaluateSkippedChecks(
  snapshot: VisualQcRunSnapshot,
  screenshotCaptures: readonly VisualQcCapture[],
  regionMap: ReadonlyMap<string, VisualQcRegionObservation>,
  regionCoverageMap: ReadonlyMap<string, VisualQcRegionCoverage>,
): readonly VisualQcSkippedCheck[] {
  const skipped: VisualQcSkippedCheck[] = []

  for (const check of snapshot.requestedChecks ?? []) {
    const label = check.label ?? check.id

    if (check.ran === false) {
      const rawReason = check.skipReason?.trim()
      const reason =
        rawReason && rawReason.toLowerCase().includes('not checked')
          ? rawReason
          : `${label} not checked: ${rawReason ?? 'check did not run'}`
      skipped.push({
        checkId: check.id,
        label,
        reason,
        ...(check.viewportWidthPx !== undefined ? { viewportWidthPx: check.viewportWidthPx } : {}),
        ...(check.theme !== undefined ? { theme: check.theme } : {}),
        ...(check.regionIds !== undefined ? { regionIds: [...check.regionIds] } : {}),
      })
      continue
    }

    const needsScreenshot =
      check.requiresScreenshot === true ||
      (check.requiresScreenshot !== false &&
        (check.viewportWidthPx !== undefined || check.theme !== undefined))

    if (!needsScreenshot) continue

    const matchingCaptures = screenshotCaptures.filter((capture) => {
      if (check.viewportWidthPx !== undefined && capture.viewportWidthPx !== check.viewportWidthPx) {
        return false
      }
      if (check.theme !== undefined && capture.theme !== check.theme) {
        return false
      }
      if (check.regionIds !== undefined && check.regionIds.length > 0) {
        for (const targetRegionId of check.regionIds) {
          const obs = regionMap.get(targetRegionId)
          if (obs?.captured === false || obs?.collapsed === true || obs?.openedAfterCapture === true) {
            return false
          }
          if (capture.regionIds !== undefined && !capture.regionIds.includes(targetRegionId)) {
            return false
          }
        }
      }
      return true
    })

    if (matchingCaptures.length > 0) continue

    let reason: string
    if (check.theme !== undefined && check.viewportWidthPx !== undefined) {
      reason = `${label} not checked: no ${check.theme} screenshot at ${check.viewportWidthPx} px`
    } else if (check.viewportWidthPx !== undefined) {
      reason = `${label} not checked: no screenshot at ${check.viewportWidthPx} px`
    } else if (check.theme !== undefined) {
      reason = `${label} not checked: no screenshot in ${check.theme} theme`
    } else if (check.regionIds !== undefined && check.regionIds.length > 0) {
      const missingRegions = check.regionIds.filter((id) => {
        const cov = regionCoverageMap.get(id)
        return cov === undefined || cov.status === 'not_seen'
      })
      const targetText = missingRegions.length > 0 ? missingRegions.join(', ') : check.regionIds.join(', ')
      reason = `${label} not checked: no screenshot for ${targetText}`
    } else {
      reason = `${label} not checked: no screenshot captured`
    }

    skipped.push({
      checkId: check.id,
      label,
      reason,
      ...(check.viewportWidthPx !== undefined ? { viewportWidthPx: check.viewportWidthPx } : {}),
      ...(check.theme !== undefined ? { theme: check.theme } : {}),
      ...(check.regionIds !== undefined ? { regionIds: [...check.regionIds] } : {}),
    })
  }

  return skipped
}

/**
 * Compute deterministic Visual QC coverage from a read-only run snapshot.
 * Validates the input at the boundary with Zod and throws on malformed input.
 */
export function computeVisualQcCoverage(input: VisualQcRunSnapshot): VisualQcCoverage {
  const parsed = parseVisualQcSnapshot(input)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const snapshot = parsed.snapshot

  const screenshotCaptures = snapshot.captures.filter(isScreenshotCapture)
  const captureById = new Map<string, VisualQcCapture>()
  for (const capture of snapshot.captures) {
    captureById.set(capture.id, capture)
  }

  const regionMap = new Map<string, VisualQcRegionObservation>()
  const regionCoverageMap = new Map<string, VisualQcRegionCoverage>()
  const regionCoverages: VisualQcRegionCoverage[] = []

  for (const region of snapshot.regions) {
    regionMap.set(region.id, region)

    const matchedCaptures = matchingScreenshotCapturesForRegion(
      region,
      screenshotCaptures,
      captureById,
    )

    const capturedThemes = dedupeStrings([
      ...(region.capturedThemes ?? []),
      ...matchedCaptures.flatMap((c) => (c.theme !== undefined ? [c.theme] : [])),
    ])

    const capturedWidthsPx = dedupeNumbers([
      ...(region.capturedWidthsPx ?? []),
      ...matchedCaptures.flatMap((c) => (c.viewportWidthPx !== undefined ? [c.viewportWidthPx] : [])),
    ])

    const lateOverlay = isOpenedAfterCapture(region, screenshotCaptures, matchedCaptures)
    const hasCapture =
      !lateOverlay &&
      region.collapsed !== true &&
      (region.captured === true || matchedCaptures.length > 0)

    const notSeenReasons: string[] = []
    if (region.collapsed === true) {
      notSeenReasons.push(formatCollapsedReason(region.kind))
    }
    if (lateOverlay) {
      notSeenReasons.push(formatOpenedAfterCaptureReason(region.kind))
    }
    if (notSeenReasons.length === 0 && !hasCapture) {
      notSeenReasons.push('not captured')
    }

    if (notSeenReasons.length > 0) {
      const entry: VisualQcRegionCoverage = {
        id: region.id,
        label: region.label,
        kind: region.kind,
        status: 'not_seen',
        reasons: dedupeStrings(notSeenReasons),
        capturedThemes: [],
        capturedWidthsPx: [],
      }
      regionCoverages.push(entry)
      regionCoverageMap.set(region.id, entry)
      continue
    }

    const partlySeenReasons: string[] = []
    partlySeenReasons.push(...collectScrollReasons(region))

    if (isSubtreeTruncated(region)) {
      partlySeenReasons.push('subtree not walked')
    }

    const requiredThemes = region.requiredThemes ?? snapshot.expectedThemes ?? []
    for (const theme of requiredThemes) {
      if (!capturedThemes.includes(theme)) {
        partlySeenReasons.push(`not captured in ${theme} theme`)
      }
    }

    const requiredWidths = region.requiredWidthsPx ?? snapshot.expectedWidthsPx ?? []
    for (const width of requiredWidths) {
      if (!capturedWidthsPx.includes(width)) {
        partlySeenReasons.push(`no screenshot at ${width} px`)
      }
    }

    const uniquePartlyReasons = dedupeStrings(partlySeenReasons)
    const status: VisualQcCoverageStatus = uniquePartlyReasons.length > 0 ? 'partly_seen' : 'seen'
    const entry: VisualQcRegionCoverage = {
      id: region.id,
      label: region.label,
      kind: region.kind,
      status,
      reasons: uniquePartlyReasons,
      capturedThemes,
      capturedWidthsPx,
    }
    regionCoverages.push(entry)
    regionCoverageMap.set(region.id, entry)
  }

  const skippedChecks = evaluateSkippedChecks(
    snapshot,
    screenshotCaptures,
    regionMap,
    regionCoverageMap,
  )

  let seen = 0
  let partlySeen = 0
  let notSeen = 0
  for (const region of regionCoverages) {
    if (region.status === 'seen') seen += 1
    else if (region.status === 'partly_seen') partlySeen += 1
    else notSeen += 1
  }

  const totalRegions = regionCoverages.length
  const summary: VisualQcCoverageSummary = {
    totalRegions,
    seen,
    partlySeen,
    notSeen,
    skippedChecks: skippedChecks.length,
    line: formatSummaryLine(totalRegions, seen, partlySeen, notSeen, skippedChecks.length),
  }

  return {
    regions: regionCoverages,
    skippedChecks,
    summary,
  }
}

/**
 * Evaluate an absence claim (e.g. "no unnamed controls", "no clipped text")
 * with fail-closed semantics:
 * - Any matching finding produces `fail` (preserving incomplete-region caveats).
 * - Zero findings with ANY `partly_seen`, `not_seen`, or missing target region
 *   (or a skipped check / empty observation set) MUST return `unknown`, never `pass`.
 * - Only `seen` target regions with zero findings and a non-skipped check return `pass`.
 */
export function evaluateAbsenceCheck(
  coverage: VisualQcCoverage,
  findings: readonly VisualQcFinding[],
  request: AbsenceCheckRequest,
): AbsenceCheckResult {
  const label = request.label ?? request.checkId
  const regionById = new Map<string, VisualQcRegionCoverage>()
  for (const region of coverage.regions) {
    regionById.set(region.id, region)
  }

  const targetIds =
    request.regionIds !== undefined && request.regionIds.length > 0
      ? dedupeStrings(request.regionIds)
      : coverage.regions.map((r) => r.id)

  const checkedRegionIds: string[] = []
  const incompleteRegionIds: string[] = []
  const incompleteReasons: string[] = []

  if (targetIds.length === 0) {
    incompleteReasons.push('no regions were observed')
  }

  for (const regionId of targetIds) {
    const region = regionById.get(regionId)
    if (!region) {
      incompleteRegionIds.push(regionId)
      incompleteReasons.push(`region "${regionId}" was not observed`)
      continue
    }
    if (region.status === 'seen') {
      checkedRegionIds.push(region.id)
    } else {
      incompleteRegionIds.push(region.id)
      const detail = region.reasons.length > 0 ? ` (${region.reasons.join('; ')})` : ''
      incompleteReasons.push(`${region.label} is ${region.status}${detail}`)
    }
  }

  const targetSet = new Set<string>(targetIds)
  const matchingFindings = findings.filter((finding) => {
    if (finding.checkId !== request.checkId) return false
    if (request.regionIds === undefined || request.regionIds.length === 0) return true
    return finding.regionId === undefined || targetSet.has(finding.regionId)
  })

  const matchingSkipped = coverage.skippedChecks.filter((s) => s.checkId === request.checkId)

  if (matchingFindings.length > 0) {
    return {
      checkId: request.checkId,
      label,
      outcome: 'fail',
      findingCount: matchingFindings.length,
      reasons: dedupeStrings([
        ...matchingFindings.map((f) => f.message),
        ...incompleteReasons,
      ]),
      checkedRegionIds,
      incompleteRegionIds,
    }
  }

  if (matchingSkipped.length > 0) {
    return {
      checkId: request.checkId,
      label,
      outcome: 'unknown',
      findingCount: 0,
      reasons: dedupeStrings([
        ...matchingSkipped.map((s) => s.reason),
        ...incompleteReasons,
      ]),
      checkedRegionIds,
      incompleteRegionIds,
    }
  }

  if (targetIds.length === 0 || incompleteRegionIds.length > 0) {
    return {
      checkId: request.checkId,
      label,
      outcome: 'unknown',
      findingCount: 0,
      reasons: dedupeStrings(incompleteReasons),
      checkedRegionIds,
      incompleteRegionIds,
    }
  }

  return {
    checkId: request.checkId,
    label,
    outcome: 'pass',
    findingCount: 0,
    reasons: [],
    checkedRegionIds,
    incompleteRegionIds: [],
  }
}

export interface BuildVisualQcReportOptions {
  readonly absenceChecks?: readonly AbsenceCheckRequest[]
}

/**
 * Build a complete `report.json` payload placing `coverage` directly beside
 * `findings`, plus evaluated fail-closed `absenceChecks` when requested.
 */
export function buildVisualQcReport(
  input: VisualQcRunSnapshot,
  options?: BuildVisualQcReportOptions,
): VisualQcReport {
  const parsed = parseVisualQcSnapshot(input)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const snapshot = parsed.snapshot
  const coverage = computeVisualQcCoverage(snapshot)
  const findings = snapshot.findings ?? []

  const absenceRequests: AbsenceCheckRequest[] = []
  const seenCheckIds = new Set<string>()

  for (const check of snapshot.requestedChecks ?? []) {
    if (check.kind === 'absence' && !seenCheckIds.has(check.id)) {
      seenCheckIds.add(check.id)
      absenceRequests.push({
        checkId: check.id,
        ...(check.label !== undefined ? { label: check.label } : {}),
        ...(check.regionIds !== undefined ? { regionIds: check.regionIds } : {}),
      })
    }
  }

  for (const check of options?.absenceChecks ?? []) {
    if (!seenCheckIds.has(check.checkId)) {
      seenCheckIds.add(check.checkId)
      absenceRequests.push(check)
    }
  }

  const absenceChecks =
    absenceRequests.length > 0
      ? absenceRequests.map((req) => evaluateAbsenceCheck(coverage, findings, req))
      : undefined

  return {
    schemaVersion: 1,
    ...(snapshot.url !== undefined ? { url: snapshot.url } : {}),
    ...(snapshot.target !== undefined ? { target: snapshot.target } : {}),
    ...(snapshot.capturedAt !== undefined ? { capturedAt: snapshot.capturedAt } : {}),
    findings,
    coverage,
    ...(absenceChecks !== undefined ? { absenceChecks } : {}),
  }
}

/**
 * Returns true when the report contains any visual QC findings or a failed absence check.
 */
export function hasVisualQcFindings(report: VisualQcReport): boolean {
  if (report.findings.length > 0) return true
  return report.absenceChecks?.some((check) => check.outcome === 'fail') ?? false
}

/**
 * Returns true when coverage is incomplete or any absence verdict is `unknown`
 * (used by strict `--fail-on-unknown` gates).
 */
export function hasUnknownCoverage(report: VisualQcReport): boolean {
  if (report.absenceChecks?.some((check) => check.outcome === 'unknown')) return true
  const { totalRegions, partlySeen, notSeen, skippedChecks } = report.coverage.summary
  return totalRegions === 0 || partlySeen > 0 || notSeen > 0 || skippedChecks > 0
}

function isVisualQcReport(value: VisualQcReport | VisualQcCoverage): value is VisualQcReport {
  return 'coverage' in value
}

/**
 * Render a crisp plain-text summary of Visual QC coverage for CLI output,
 * CI logs, or sheet notes.
 */
export function formatVisualQcCoverageSummary(reportOrCoverage: VisualQcReport | VisualQcCoverage): string {
  const coverage = isVisualQcReport(reportOrCoverage) ? reportOrCoverage.coverage : reportOrCoverage
  const findings = isVisualQcReport(reportOrCoverage) ? reportOrCoverage.findings : undefined
  const absenceChecks = isVisualQcReport(reportOrCoverage) ? reportOrCoverage.absenceChecks : undefined

  const lines: string[] = []
  lines.push(`Visual QC coverage: ${coverage.summary.line}`)

  if (coverage.regions.length > 0) {
    lines.push('Regions:')
    for (const region of coverage.regions) {
      const tag = `[${region.status}]`.padEnd(13)
      const reasonSuffix = region.reasons.length > 0 ? ` — ${region.reasons.join('; ')}` : ''
      lines.push(`  ${tag} ${region.label} (${region.kind})${reasonSuffix}`)
    }
  } else {
    lines.push('Regions: none observed')
  }

  if (coverage.skippedChecks.length > 0) {
    lines.push('Checks not run:')
    for (const skipped of coverage.skippedChecks) {
      lines.push(`  - ${skipped.reason}`)
    }
  }

  if (findings && findings.length > 0) {
    lines.push(`Findings (${findings.length}):`)
    for (const finding of findings) {
      const regionSuffix = finding.regionId ? ` [${finding.regionId}]` : ''
      lines.push(`  - [${finding.severity}] ${finding.checkId}${regionSuffix}: ${finding.message}`)
    }
  }

  if (absenceChecks && absenceChecks.length > 0) {
    lines.push('Absence checks:')
    for (const check of absenceChecks) {
      const tag = `[${check.outcome}]`.padEnd(9)
      const detail = check.reasons.length > 0 ? ` — ${check.reasons.join('; ')}` : ''
      lines.push(`  ${tag} ${check.label}${detail}`)
    }
  }

  return lines.join('\n')
}
