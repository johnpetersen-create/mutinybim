import { z } from 'zod'
import {
  parseVisualQcSnapshot,
  visualQcRegionObservationSchema,
  type VisualQcCapture,
  type VisualQcFinding,
  type VisualQcRegionObservation,
  type VisualQcRequestedCheck,
  type VisualQcRunSnapshot,
  type VisualQcScrollExtent,
  type VisualQcTreeCoverage,
} from './visual-qc-coverage'

/**
 * Read-only Showcase & Editor Visual QC coverage snapshot collector.
 *
 * Pure and side-effect free:
 * - Never clicks, scrolls, focuses, or mutates the DOM or model state.
 * - Extracts top-level MutinyBIM editor regions (`ribbon`, `sheet`, `explorer`,
 *   `inspector`, plus any open `dialog`/`menu` overlays), their scroll extents
 *   (`scrollHeight`/`clientHeight`, `scrollWidth`/`clientWidth`, visible vs total
 *   rows), collapsed state, and bounded DOM/AX tree walk truncation flags.
 * - Merges multi-pass viewport x theme observations (default `1440x900` and
 *   `1024x768` in `light` and `dark`) into a Zod-validated `VisualQcRunSnapshot`
 *   input for `buildVisualQcReport`.
 */

export interface ShowcaseViewportSpec {
  readonly widthPx: number
  readonly heightPx: number
}

export const SHOWCASE_DEFAULT_VIEWPORTS: readonly ShowcaseViewportSpec[] = [
  { widthPx: 1440, heightPx: 900 },
  { widthPx: 1024, heightPx: 768 },
] as const

export const SHOWCASE_DEFAULT_THEMES = ['light', 'dark'] as const

export interface ShowcaseTopLevelRegionSpec {
  readonly id: 'ribbon' | 'sheet' | 'explorer' | 'inspector'
  readonly label: string
  readonly kind: 'ribbon' | 'sheet' | 'panel'
  readonly selectors: readonly string[]
}

export const SHOWCASE_TOP_LEVEL_REGION_SPECS: readonly ShowcaseTopLevelRegionSpec[] = [
  {
    id: 'ribbon',
    label: 'Ribbon',
    kind: 'ribbon',
    selectors: [
      '[data-testid="tool-tray"]',
      '[data-testid="ribbon-commands"]',
      '[data-testid="ribbon"]',
      'nav[aria-label="Tool groups"]',
    ],
  },
  {
    id: 'sheet',
    label: 'Sheet canvas',
    kind: 'sheet',
    selectors: [
      '[data-testid="sheet-canvas"]',
      '[data-testid="detail-canvas"]',
      '[data-testid="drawing-canvas-area"]',
      '[data-testid="building-model-canvas"]',
    ],
  },
  {
    id: 'explorer',
    label: 'Browser panel',
    kind: 'panel',
    selectors: [
      'aside[data-testid="building-model-rail"]',
      'aside[aria-label="Browser"]',
      'aside[data-testid="side-rail-surface"]',
      'aside[data-testid="side-rail-browser"]',
    ],
  },
  {
    id: 'inspector',
    label: 'Properties panel',
    kind: 'panel',
    selectors: [
      'aside[data-testid="drawing-properties-rail"]',
      'aside[data-testid="side-rail-properties"]',
      'aside[aria-label="Properties"]',
    ],
  },
] as const

export interface ShowcasePassObservation {
  readonly captureId: string
  readonly theme: string
  readonly viewportWidthPx: number
  readonly viewportHeightPx: number
  readonly hasScreenshot?: boolean
  readonly capturedAtMs?: number
  readonly step?: number
  readonly url?: string
  readonly regions: readonly VisualQcRegionObservation[]
}

const nonEmptyString = z.string().trim().min(1)
const nonNegativeInt = z.number().int().nonnegative()
const nonNegativeFinite = z.number().finite().nonnegative()
const positiveFinite = z.number().finite().positive()

export const showcasePassObservationSchema: z.ZodType<ShowcasePassObservation> = z.looseObject({
  captureId: nonEmptyString,
  theme: nonEmptyString,
  viewportWidthPx: positiveFinite,
  viewportHeightPx: positiveFinite,
  hasScreenshot: z.boolean().optional(),
  capturedAtMs: nonNegativeFinite.optional(),
  step: nonNegativeInt.optional(),
  url: nonEmptyString.optional(),
  regions: z.array(visualQcRegionObservationSchema),
})

export interface CollectEditorCoveragePassOptions {
  readonly captureId: string
  readonly theme: string
  readonly viewportWidthPx: number
  readonly viewportHeightPx: number
  readonly hasScreenshot?: boolean
  readonly capturedAtMs?: number
  readonly step?: number
  readonly url?: string
  readonly axNodeLimit?: number
  readonly axTruncatedByRegionId?: Readonly<Record<string, boolean>>
  readonly unwalkedSubtreeCountByRegionId?: Readonly<Record<string, number>>
}

const DEFAULT_AX_NODE_LIMIT = 2000
const SCROLL_OVERFLOW_TOLERANCE_PX = 2
const COLLAPSED_RAIL_MAX_WIDTH_PX = 40
const ROW_SELECTOR = '[role="row"], [role="treeitem"], [role="listitem"], [role="option"], tbody tr'

function isElementHidden(el: Element): boolean {
  if (el.classList.contains('hidden')) return true
  if (el.getAttribute('aria-hidden') === 'true') return true
  if (el instanceof HTMLElement && el.hidden) return true
  const view = el.ownerDocument.defaultView
  if (view && typeof view.getComputedStyle === 'function') {
    const style = view.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return true
  }
  return false
}

function isRegionCollapsed(el: Element, kind: string): boolean {
  if (el.getAttribute('data-collapsed') === 'true') return true
  if (el.getAttribute('aria-expanded') === 'false') return true
  if (isElementHidden(el)) return true
  if (kind === 'panel') {
    const rect = el.getBoundingClientRect()
    // When rendered in a real layout (non-zero bounding box or inline style width),
    // a collapsed side-rail strip is 36 px wide.
    if (rect.width > 0 && rect.width <= COLLAPSED_RAIL_MAX_WIDTH_PX) {
      return true
    }
    if (el instanceof HTMLElement && el.style.width) {
      const parsedWidth = Number.parseFloat(el.style.width)
      if (Number.isFinite(parsedWidth) && parsedWidth <= COLLAPSED_RAIL_MAX_WIDTH_PX) {
        return true
      }
    }
  }
  return false
}

function pickRegionElement(doc: Document, spec: ShowcaseTopLevelRegionSpec): Element | null {
  const candidates: Element[] = []
  for (const selector of spec.selectors) {
    const matches = doc.querySelectorAll(selector)
    for (const el of matches) {
      if (!candidates.includes(el)) {
        candidates.push(el)
      }
    }
  }
  if (candidates.length === 0) return null

  // Prefer the visible, uncollapsed candidate when both model and sheet views
  // keep a hidden peer mounted in the DOM.
  for (const candidate of candidates) {
    if (!isRegionCollapsed(candidate, spec.kind)) {
      return candidate
    }
  }
  return candidates[0] ?? null
}

function countVisibleRows(container: Element, rows: readonly Element[]): number {
  if (rows.length === 0) return 0
  const containerRect = container.getBoundingClientRect()
  const hasRealLayout = containerRect.height > 0

  if (hasRealLayout) {
    let visible = 0
    for (const row of rows) {
      const r = row.getBoundingClientRect()
      if (r.height <= 0 && r.width <= 0) continue
      const intersectsVertically = r.bottom > containerRect.top && r.top < containerRect.bottom
      const intersectsHorizontally = r.right > containerRect.left && r.left < containerRect.right
      if (intersectsVertically && intersectsHorizontally) {
        visible += 1
      }
    }
    if (visible > 0 || rows.every((row) => row.getBoundingClientRect().height > 0)) {
      return visible
    }
  }

  // Fallback for synthetic/jsdom measurements where layout rects are 0 but
  // scrollHeight and clientHeight are explicitly populated.
  const scrollHeight = container.scrollHeight
  const clientHeight = container.clientHeight
  if (scrollHeight > clientHeight + SCROLL_OVERFLOW_TOLERANCE_PX && clientHeight > 0) {
    return Math.max(1, Math.min(rows.length, Math.round((rows.length * clientHeight) / scrollHeight)))
  }
  return rows.length
}

function measureScrollExtent(el: Element): VisualQcScrollExtent | undefined {
  const scrollHeight = el.scrollHeight
  const clientHeight = el.clientHeight
  const scrollWidth = el.scrollWidth
  const clientWidth = el.clientWidth

  const hasVerticalOverflow =
    clientHeight > 0 && scrollHeight > clientHeight + SCROLL_OVERFLOW_TOLERANCE_PX
  const hasHorizontalOverflow =
    clientWidth > 0 && scrollWidth > clientWidth + SCROLL_OVERFLOW_TOLERANCE_PX

  const rows = Array.from(el.querySelectorAll(ROW_SELECTOR))
  const totalRows = rows.length
  const visibleRows = totalRows > 0 ? countVisibleRows(el, rows) : undefined

  if (!hasVerticalOverflow && !hasHorizontalOverflow && totalRows === 0) {
    return undefined
  }

  const label = el.getAttribute('aria-label')?.trim() || el.getAttribute('data-testid')?.trim() || undefined

  return {
    ...(label ? { label } : {}),
    ...(totalRows > 0 ? { totalRows, visibleRows: visibleRows ?? totalRows } : {}),
    ...(scrollHeight > 0 || clientHeight > 0 ? { scrollHeight, clientHeight } : {}),
    ...(scrollWidth > 0 || clientWidth > 0 ? { scrollWidth, clientWidth } : {}),
  }
}

function collectRegionScrollAreas(root: Element): readonly VisualQcScrollExtent[] {
  const containers: Element[] = [root]
  const descendants = root.querySelectorAll('*')
  for (const el of descendants) {
    if (isElementHidden(el)) continue
    const vOverflow = el.clientHeight > 0 && el.scrollHeight > el.clientHeight + SCROLL_OVERFLOW_TOLERANCE_PX
    const hOverflow = el.clientWidth > 0 && el.scrollWidth > el.clientWidth + SCROLL_OVERFLOW_TOLERANCE_PX
    if (vOverflow || hOverflow) {
      containers.push(el)
    }
  }

  const overflowing: VisualQcScrollExtent[] = []
  let rootFallback: VisualQcScrollExtent | undefined
  for (const container of containers) {
    const measured = measureScrollExtent(container)
    if (!measured) continue
    const hasOverflow =
      (measured.totalRows !== undefined &&
        measured.visibleRows !== undefined &&
        measured.totalRows > measured.visibleRows) ||
      (measured.scrollHeight !== undefined &&
        measured.clientHeight !== undefined &&
        measured.scrollHeight > measured.clientHeight + SCROLL_OVERFLOW_TOLERANCE_PX) ||
      (measured.scrollWidth !== undefined &&
        measured.clientWidth !== undefined &&
        measured.scrollWidth > measured.clientWidth + SCROLL_OVERFLOW_TOLERANCE_PX)
    if (hasOverflow) {
      overflowing.push(measured)
    } else if (container === root) {
      rootFallback = measured
    }
  }
  return overflowing.length > 0 ? overflowing : rootFallback ? [rootFallback] : []
}

function walkRegionSubtree(
  root: Element,
  nodeLimit: number,
  overrideTruncated?: boolean,
  overrideUnwalkedCount?: number,
): VisualQcTreeCoverage {
  let walkedNodeCount = 0
  let unwalkedSubtreeCount = 0
  let truncated = false

  const stack: Element[] = [root]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current) continue
    if (walkedNodeCount >= nodeLimit) {
      truncated = true
      unwalkedSubtreeCount += 1 + stack.length
      break
    }
    walkedNodeCount += 1
    const children = current.children
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i]
      if (child && !isElementHidden(child)) {
        stack.push(child)
      }
    }
  }

  const finalTruncated = overrideTruncated === true || truncated || (overrideUnwalkedCount ?? 0) > 0
  const finalUnwalked = Math.max(unwalkedSubtreeCount, overrideUnwalkedCount ?? 0)

  return {
    walked: true,
    truncated: finalTruncated,
    nodeLimit,
    walkedNodeCount,
    unwalkedSubtreeCount: finalUnwalked,
  }
}

function slugifyOverlayId(kind: string, label: string, index: number): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug ? `${kind}-${slug}` : `${kind}-${index + 1}`
}

function collectVisibleOverlays(
  doc: Document,
  options: CollectEditorCoveragePassOptions,
  nodeLimit: number,
  seenIds: Set<string>,
): readonly VisualQcRegionObservation[] {
  const overlays: VisualQcRegionObservation[] = []
  const nodes = doc.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]')
  let index = 0

  for (const el of nodes) {
    if (isElementHidden(el)) continue
    const role = el.getAttribute('role') ?? 'dialog'
    const kind = role === 'menu' ? 'menu' : 'dialog'
    const label =
      el.getAttribute('aria-label')?.trim() ||
      el.getAttribute('data-testid')?.trim() ||
      (kind === 'menu' ? `Open menu ${index + 1}` : `Open dialog ${index + 1}`)

    let id = slugifyOverlayId(kind, label, index)
    if (seenIds.has(id)) {
      id = `${id}-${index + 1}`
    }
    seenIds.add(id)
    index += 1

    const scrollAreas = collectRegionScrollAreas(el)
    const tree = walkRegionSubtree(
      el,
      nodeLimit,
      options.axTruncatedByRegionId?.[id],
      options.unwalkedSubtreeCountByRegionId?.[id],
    )

    overlays.push({
      id,
      label,
      kind,
      captured: options.hasScreenshot !== false,
      captureIds: options.hasScreenshot !== false ? [options.captureId] : [],
      capturedThemes: options.hasScreenshot !== false ? [options.theme] : [],
      capturedWidthsPx: options.hasScreenshot !== false ? [options.viewportWidthPx] : [],
      ...(scrollAreas.length === 1 && scrollAreas[0] !== undefined
        ? { scroll: scrollAreas[0] }
        : scrollAreas.length > 1
          ? { scrollAreas }
          : {}),
      tree,
    })
  }

  return overlays
}

/**
 * Read-only DOM coverage pass collector for a MutinyBIM Showcase/Editor document.
 * Extracts top-level regions (`ribbon`, `sheet`, `explorer`, `inspector`, plus
 * any visible `dialog`/`menu` overlays), their collapsed state, scroll extents,
 * and bounded DOM/AX subtree walk telemetry without modifying anything on screen.
 */
export function collectEditorCoveragePassFromDocument(
  doc: Document,
  options: CollectEditorCoveragePassOptions,
): ShowcasePassObservation {
  const nodeLimit = options.axNodeLimit ?? DEFAULT_AX_NODE_LIMIT
  const hasScreenshot = options.hasScreenshot !== false
  const regions: VisualQcRegionObservation[] = []
  const seenIds = new Set<string>()

  for (const spec of SHOWCASE_TOP_LEVEL_REGION_SPECS) {
    seenIds.add(spec.id)
    const el = pickRegionElement(doc, spec)

    if (!el) {
      regions.push({
        id: spec.id,
        label: spec.label,
        kind: spec.kind,
        captured: false,
      })
      continue
    }

    const collapsed = isRegionCollapsed(el, spec.kind)
    if (collapsed) {
      regions.push({
        id: spec.id,
        label: spec.label,
        kind: spec.kind,
        captured: false,
        collapsed: true,
      })
      continue
    }

    const scrollAreas = collectRegionScrollAreas(el)
    const tree = walkRegionSubtree(
      el,
      nodeLimit,
      options.axTruncatedByRegionId?.[spec.id],
      options.unwalkedSubtreeCountByRegionId?.[spec.id],
    )

    regions.push({
      id: spec.id,
      label: spec.label,
      kind: spec.kind,
      captured: hasScreenshot,
      ...(hasScreenshot ? { captureIds: [options.captureId] } : {}),
      ...(hasScreenshot ? { capturedThemes: [options.theme] } : {}),
      ...(hasScreenshot ? { capturedWidthsPx: [options.viewportWidthPx] } : {}),
      ...(scrollAreas.length === 1 && scrollAreas[0] !== undefined
        ? { scroll: scrollAreas[0] }
        : scrollAreas.length > 1
          ? { scrollAreas }
          : {}),
      tree,
    })
  }

  regions.push(...collectVisibleOverlays(doc, options, nodeLimit, seenIds))

  const observation: ShowcasePassObservation = {
    captureId: options.captureId,
    theme: options.theme,
    viewportWidthPx: options.viewportWidthPx,
    viewportHeightPx: options.viewportHeightPx,
    hasScreenshot,
    ...(options.capturedAtMs !== undefined ? { capturedAtMs: options.capturedAtMs } : {}),
    ...(options.step !== undefined ? { step: options.step } : {}),
    ...(options.url !== undefined ? { url: options.url } : {}),
    regions,
  }

  const parsed = showcasePassObservationSchema.safeParse(observation)
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')
    throw new Error(`Invalid Showcase coverage pass observation: ${details}`)
  }

  return parsed.data
}

export interface MergeShowcaseCoverageOptions {
  readonly url?: string
  readonly target?: string
  readonly capturedAt?: string
  readonly expectedThemes?: readonly string[]
  readonly expectedWidthsPx?: readonly number[]
  readonly lateRegions?: readonly VisualQcRegionObservation[]
  readonly requestedChecks?: readonly VisualQcRequestedCheck[]
  readonly findings?: readonly VisualQcFinding[]
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set<string>(values)]
}

function dedupeNumbers(values: readonly number[]): readonly number[] {
  return [...new Set<number>(values)]
}

function scrollOverflowScore(area: VisualQcScrollExtent): number {
  const rowGap =
    area.totalRows !== undefined && (area.seenRows ?? area.visibleRows) !== undefined
      ? Math.max(0, area.totalRows - (area.seenRows ?? area.visibleRows ?? 0)) * 1000
      : 0
  const vGap =
    area.scrollHeight !== undefined && area.clientHeight !== undefined
      ? Math.max(0, area.scrollHeight - area.clientHeight)
      : 0
  const hGap =
    area.scrollWidth !== undefined && area.clientWidth !== undefined
      ? Math.max(0, area.scrollWidth - area.clientWidth)
      : 0
  return rowGap + vGap + hGap
}

function mergeScrollAreas(entries: readonly VisualQcRegionObservation[]): readonly VisualQcScrollExtent[] {
  const byKey = new Map<string, VisualQcScrollExtent>()
  for (const entry of entries) {
    const areas: VisualQcScrollExtent[] = []
    if (entry.scroll) areas.push(entry.scroll)
    if (entry.scrollAreas) areas.push(...entry.scrollAreas)
    for (const area of areas) {
      const key = area.label ?? '__primary__'
      const existing = byKey.get(key)
      if (!existing || scrollOverflowScore(area) > scrollOverflowScore(existing)) {
        byKey.set(key, area)
      }
    }
  }
  return [...byKey.values()]
}

function mergeTreeCoverage(entries: readonly VisualQcRegionObservation[]): VisualQcTreeCoverage | undefined {
  const trees = entries.flatMap((e) => (e.tree ? [e.tree] : []))
  if (trees.length === 0) return undefined

  const walked = trees.some((t) => t.walked !== false)
  const truncated = trees.some((t) => t.truncated === true || t.walked === false)
  const unwalkedSubtreeCount = trees.reduce(
    (max, t) => Math.max(max, t.unwalkedSubtreeCount ?? 0),
    0,
  )
  const nodeLimit = trees.reduce<number | undefined>(
    (min, t) => (t.nodeLimit !== undefined ? (min === undefined ? t.nodeLimit : Math.min(min, t.nodeLimit)) : min),
    undefined,
  )
  const walkedNodeCount = trees.reduce<number | undefined>(
    (max, t) =>
      t.walkedNodeCount !== undefined ? (max === undefined ? t.walkedNodeCount : Math.max(max, t.walkedNodeCount)) : max,
    undefined,
  )

  return {
    walked,
    truncated,
    unwalkedSubtreeCount,
    ...(nodeLimit !== undefined ? { nodeLimit } : {}),
    ...(walkedNodeCount !== undefined ? { walkedNodeCount } : {}),
  }
}

export function buildDefaultShowcaseRequestedChecks(
  expectedThemes: readonly string[],
  expectedWidthsPx: readonly number[],
): readonly VisualQcRequestedCheck[] {
  const checks: VisualQcRequestedCheck[] = []
  for (const theme of expectedThemes) {
    for (const widthPx of expectedWidthsPx) {
      checks.push({
        id: `contrast-${theme}-${widthPx}`,
        label: 'contrast',
        kind: 'visual',
        requiresScreenshot: true,
        theme,
        viewportWidthPx: widthPx,
      })
    }
  }
  checks.push(
    {
      id: 'unnamed-controls',
      label: 'no unnamed controls',
      kind: 'absence',
    },
    {
      id: 'clipped-text',
      label: 'no clipped text',
      kind: 'absence',
    },
  )
  return checks
}

/**
 * Merge 1..N read-only Showcase viewport x theme passes into a complete,
 * Zod-validated `VisualQcRunSnapshot` ready for `buildVisualQcReport`.
 */
export function mergeShowcaseCoveragePasses(
  passes: readonly ShowcasePassObservation[],
  options?: MergeShowcaseCoverageOptions,
): VisualQcRunSnapshot {
  const validatedPasses: ShowcasePassObservation[] = []
  for (let i = 0; i < passes.length; i += 1) {
    const parsed = showcasePassObservationSchema.safeParse(passes[i])
    if (!parsed.success) {
      const details = parsed.error.issues.map((iss) => `${iss.path.join('.') || '<root>'}: ${iss.message}`).join('; ')
      throw new Error(`Invalid Showcase coverage pass #${i + 1}: ${details}`)
    }
    validatedPasses.push(parsed.data)
  }

  const expectedThemes = options?.expectedThemes ?? [...SHOWCASE_DEFAULT_THEMES]
  const expectedWidthsPx =
    options?.expectedWidthsPx ?? SHOWCASE_DEFAULT_VIEWPORTS.map((viewport) => viewport.widthPx)

  const captures: VisualQcCapture[] = validatedPasses.map((pass) => {
    const visibleRegionIds = pass.regions
      .filter((r) => r.captured !== false && r.collapsed !== true && r.openedAfterCapture !== true)
      .map((r) => r.id)
    return {
      id: pass.captureId,
      kind: 'screenshot',
      hasScreenshot: pass.hasScreenshot !== false,
      theme: pass.theme,
      viewportWidthPx: pass.viewportWidthPx,
      viewportHeightPx: pass.viewportHeightPx,
      ...(pass.capturedAtMs !== undefined ? { capturedAtMs: pass.capturedAtMs } : {}),
      ...(pass.step !== undefined ? { step: pass.step } : {}),
      regionIds: visibleRegionIds,
    }
  })

  const grouped = new Map<
    string,
    { readonly entries: { readonly pass: ShowcasePassObservation; readonly region: VisualQcRegionObservation }[] }
  >()
  for (const pass of validatedPasses) {
    for (const region of pass.regions) {
      const bucket = grouped.get(region.id)
      if (bucket) {
        bucket.entries.push({ pass, region })
      } else {
        grouped.set(region.id, { entries: [{ pass, region }] })
      }
    }
  }

  const mergedRegions: VisualQcRegionObservation[] = []
  for (const [id, { entries }] of grouped) {
    const first = entries[0]?.region
    if (!first) continue

    const visibleEntries = entries.filter(
      ({ pass, region }) =>
        pass.hasScreenshot !== false &&
        region.captured !== false &&
        region.collapsed !== true &&
        region.openedAfterCapture !== true,
    )

    const allCollapsed = entries.every(({ region }) => region.collapsed === true)
    const anyOpenedAfter = entries.some(({ region }) => region.openedAfterCapture === true)

    if (visibleEntries.length === 0) {
      mergedRegions.push({
        id,
        label: first.label,
        kind: first.kind,
        captured: false,
        ...(allCollapsed ? { collapsed: true } : {}),
        ...(anyOpenedAfter ? { openedAfterCapture: true } : {}),
      })
      continue
    }

    const captureIds = dedupeStrings(visibleEntries.map(({ pass }) => pass.captureId))
    const capturedThemes = dedupeStrings(visibleEntries.map(({ pass }) => pass.theme))
    const capturedWidthsPx = dedupeNumbers(visibleEntries.map(({ pass }) => pass.viewportWidthPx))
    const scrollAreas = mergeScrollAreas(visibleEntries.map(({ region }) => region))
    const tree = mergeTreeCoverage(visibleEntries.map(({ region }) => region))
    const truncated = visibleEntries.some(({ region }) => region.truncated === true)
    const unwalkedSubtreeCount = visibleEntries.reduce(
      (max, { region }) => Math.max(max, region.unwalkedSubtreeCount ?? 0),
      0,
    )

    mergedRegions.push({
      id,
      label: first.label,
      kind: first.kind,
      captured: true,
      captureIds,
      capturedThemes,
      capturedWidthsPx,
      ...(scrollAreas.length === 1 && scrollAreas[0] !== undefined
        ? { scroll: scrollAreas[0] }
        : scrollAreas.length > 1
          ? { scrollAreas }
          : {}),
      ...(tree !== undefined ? { tree } : {}),
      ...(truncated ? { truncated: true } : {}),
      ...(unwalkedSubtreeCount > 0 ? { unwalkedSubtreeCount } : {}),
    })
  }

  const existingIds = new Set<string>(mergedRegions.map((r) => r.id))
  for (const late of options?.lateRegions ?? []) {
    if (!existingIds.has(late.id)) {
      existingIds.add(late.id)
      mergedRegions.push(late)
    }
  }

  const firstPassUrl = validatedPasses.find((p) => p.url !== undefined)?.url
  const resolvedUrl = options?.url ?? firstPassUrl

  const snapshot: VisualQcRunSnapshot = {
    schemaVersion: 1,
    ...(resolvedUrl !== undefined ? { url: resolvedUrl } : {}),
    target: options?.target ?? 'showcase-demo',
    ...(options?.capturedAt !== undefined ? { capturedAt: options.capturedAt } : {}),
    expectedThemes: [...expectedThemes],
    expectedWidthsPx: [...expectedWidthsPx],
    captures,
    regions: mergedRegions,
    requestedChecks:
      options?.requestedChecks ?? buildDefaultShowcaseRequestedChecks(expectedThemes, expectedWidthsPx),
    findings: options?.findings ?? [],
  }

  const validated = parseVisualQcSnapshot(snapshot, 'merged Showcase coverage snapshot')
  if (!validated.ok) {
    throw new Error(validated.error)
  }

  return validated.snapshot
}
