'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildSheetDiffScenes,
  sceneToSvg,
  sheetViewports,
  type ImpactedSheet,
  type ModelState,
  type SheetImpactHighlight,
  type SheetScene,
} from '@permitzip/bim-kernel'
import {
  ChevronsLeftRight,
  Columns2,
  Contrast,
  ExternalLink,
  Eye,
  Focus,
  Layers,
  Maximize2,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { useDrawingZoom } from '../views-sheets/drawing-zoom'

export type SheetDiffMode = 'overlay' | 'swipe' | 'side-by-side' | 'before' | 'after'

export interface SheetDiffViewerProps {
  /** Start at the whole change without covering the drawing with record IDs. */
  readonly review?: boolean
  readonly sheet: ImpactedSheet
  readonly beforeModel: ModelState
  readonly afterModel: ModelState
  readonly baseLabel: string
  readonly targetLabel: string
  /** Optional synchronized mode controlled by the right drawer's Both / Before / After buttons. */
  readonly mode?: SheetDiffMode
  readonly onModeChange?: (mode: SheetDiffMode) => void
  /** Explicit one-shot focus request (only zooms when `nonce` increments, never on background polls). */
  readonly focusRequest?: { readonly elementId: string; readonly nonce: number } | null
  /** Live pixel width of the docked right-hand `]` rail so the diff viewer stops flush at its edge. */
  readonly rightInsetPx?: number
  readonly onClose?: () => void
  readonly closeLabel?: string
  readonly onOpenSheet?: (sheetId: string) => void
}

const fallbackPaper = { x: 914, y: 610 }

// Only mounted layers need SVG. Keep the same markup across zoom, search and
// review polls so React needn't replace the entire drawing on each update.
export const SheetDiffGraphic = memo(function SheetDiffGraphic({ scene, label }: { scene: SheetScene; label: string }) {
  const drawing = useMemo(() => {
    try {
      const svg = sceneToSvg(scene)
      // Keep clickable schedule links and any external resources in the page.
      // A large, self-contained drawing can remain vector artwork as one image.
      const compact = svg.length >= 256 * 1024 && !/<a\s|@font-face|href="(?!data:|#)/.test(svg)
      return { markup: { __html: svg }, compact }
    } catch {
      return null
    }
  }, [scene])
  const image = useRef<HTMLImageElement>(null)
  // Browsers can keep painting the old image while a replacement decodes.
  // Give each new scene its own image, even on the same sheet or revision.
  const [picture, setPicture] = useState({ scene, key: 0, failed: false })
  if (picture.scene !== scene) setPicture({ scene, key: picture.key + 1, failed: false })
  const compact = drawing?.compact && !picture.failed && typeof URL.createObjectURL === 'function'
  useEffect(() => {
    const node = image.current
    if (!compact || !drawing || !node) return
    const url = URL.createObjectURL(new Blob([drawing.markup.__html], { type: 'image/svg+xml' }))
    node.src = url
    return () => URL.revokeObjectURL(url)
  }, [compact, drawing])
  if (!drawing) return <p role="status">Could not draw {label}.</p>
  return compact
    ? <img key={picture.key} ref={image} alt={label} draggable={false} decoding="async" className="size-full"
        onError={() => setPicture({ ...picture, failed: true })} />
    : <div className="size-full [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={drawing.markup} />
})

function highlightColor(status: SheetImpactHighlight['status']): { stroke: string; fill: string } {
  if (status === 'added') return { stroke: '#15803d', fill: 'rgba(22, 163, 74, 0.08)' }
  if (status === 'removed') return { stroke: '#dc2626', fill: 'rgba(220, 38, 38, 0.08)' }
  return { stroke: '#d97706', fill: 'rgba(217, 119, 6, 0.08)' }
}

const MODES: readonly { readonly id: SheetDiffMode; readonly label: string }[] = [
  { id: 'overlay', label: 'Overlay' },
  { id: 'swipe', label: 'Swipe' },
  { id: 'side-by-side', label: 'Side-by-side' },
  { id: 'before', label: 'Before' },
  { id: 'after', label: 'After' },
]

const SPREAD_GAP_MM = 24

type CalloutBox = { x0: number; y0: number; x1: number; y1: number }

// Scan the free vertical spans in this label's column. The highlighted box
// itself is occupied, so the closest fit is always above or below it.
function placeLabel(box: CalloutBox, x: number, width: number, height: number, gap: number, paperHeight: number, occupied: CalloutBox[]): number {
  let above: number | undefined
  let below = 1
  for (const other of occupied) {
    if (x >= other.x1 + gap || x + width <= other.x0 - gap) continue
    const lastTop = other.y0 - gap - height
    if (below <= lastTop) {
      if (other.y0 > box.y0) break
      above = lastTop
    }
    below = Math.max(below, other.y1 + gap)
  }

  const fitsBelow = below + height <= paperHeight - 1
  let y = below
  if (above !== undefined && (!fitsBelow || box.y0 - above - height <= below - box.y1)) {
    y = above
  } else if (!fitsBelow) {
    // Keep the label on paper even when the entire column is occupied.
    y = Math.max(1, Math.min(box.y0 - gap - height, paperHeight - height - 1))
  }
  const index = occupied.findIndex((other) => other.y0 > y)
  occupied.splice(index < 0 ? occupied.length : index, 0, { x0: x, y0: y, x1: x + width, y1: y + height })
  return y
}

// Compare the authored text, without interpreting notes or inferring engineering intent.
// Only trim identical leading and trailing paragraphs. Preserve repeated and moved lines.
function changedWording(sheet: ImpactedSheet, before: ModelState, after: ModelState) {
  const [id] = sheet.changedElementIds
  if (id === undefined || sheet.changedElementIds.length !== 1) return null
  const paragraphs = (model: ModelState) => {
    const item = model.elements[id]
    return item?.kind === 'drawing_item' && item.note && !item.deleted
      ? item.note.paragraphs.map(p => p.runs.map(r => r.text).join('')) : undefined
  }
  const a = paragraphs(before), b = paragraphs(after)
  if (!a || !b) return null
  let first = 0
  while (first < a.length && a[first] === b[first]) first++
  let left = a.length, right = b.length
  while (left > first && right > first && a[left - 1] === b[right - 1]) { left--; right-- }
  if (first === left && first === right) return null
  return [a.slice(first, left).join('\n'), b.slice(first, right).join('\n')]
}

export function SheetDiffViewer({
  review = false,
  sheet,
  beforeModel,
  afterModel,
  baseLabel,
  targetLabel,
  mode: controlledMode,
  onModeChange,
  focusRequest,
  rightInsetPx = 0,
  onClose,
  closeLabel = 'Back to model',
  onOpenSheet,
}: SheetDiffViewerProps) {
  const [internalMode, setInternalMode] = useState<SheetDiffMode>(review ? 'side-by-side' : 'overlay')
  const mode = controlledMode ?? internalMode
  const setMode = useCallback(
    (next: SheetDiffMode) => {
      setInternalMode(next)
      onModeChange?.(next)
    },
    [onModeChange],
  )

  const [halftoneContext, setHalftoneContext] = useState(true)
  // Label placement tests every earlier label. Leave dense sets available on demand.
  const [calloutChoice, setShowCallouts] = useState<boolean>()
  const showCallouts = calloutChoice ?? (!review && sheet.highlights.length <= 100)
  const [swipePct, setSwipePct] = useState(50)
  const [draggingSwipe, setDraggingSwipe] = useState(false)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const paperRef = useRef<HTMLDivElement | null>(null)
  const afterClipRef = useRef<HTMLDivElement | null>(null)
  const handleRef = useRef<HTMLDivElement | null>(null)
  const sliderRef = useRef<HTMLInputElement | null>(null)
  const pctLabelRef = useRef<HTMLSpanElement | null>(null)
  const swipePctRef = useRef(50)
  const swipeRafRef = useRef<number | null>(null)

  const applySwipeToDom = useCallback((pct: number) => {
    swipePctRef.current = pct
    const formatted = `${pct.toFixed(3)}%`
    if (afterClipRef.current) afterClipRef.current.style.clipPath = `inset(0 0 0 ${formatted})`
    if (handleRef.current) {
      handleRef.current.style.left = formatted
      handleRef.current.setAttribute('aria-valuenow', String(Math.round(pct)))
    }
    if (sliderRef.current) sliderRef.current.value = String(pct)
    if (pctLabelRef.current) pctLabelRef.current.textContent = `${Math.round(pct)}%`
  }, [])

  const scheduleSwipeFromClientX = useCallback(
    (clientX: number) => {
      const rect = paperRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100))
      swipePctRef.current = pct
      if (swipeRafRef.current !== null) return
      swipeRafRef.current = requestAnimationFrame(() => {
        swipeRafRef.current = null
        applySwipeToDom(swipePctRef.current)
      })
    },
    [applySwipeToDom],
  )

  useEffect(() => {
    return () => {
      if (swipeRafRef.current !== null) cancelAnimationFrame(swipeRafRef.current)
    }
  }, [])

  // Compute native halftone-context + vivid crimson/emerald diff scenes via kernel bedrock.
  const scenes = useMemo(() => {
    try {
      return buildSheetDiffScenes(beforeModel, afterModel, sheet.sheetId)
    } catch {
      return null
    }
  }, [beforeModel, afterModel, sheet.sheetId])
  const paper = scenes?.overlayScene?.paper ?? fallbackPaper
  const before = halftoneContext ? scenes?.beforeHighlightScene ?? scenes?.rawBeforeScene : scenes?.rawBeforeScene
  const after = halftoneContext ? scenes?.afterHighlightScene ?? scenes?.rawAfterScene : scenes?.rawAfterScene
  const beforeGraphic = before && <SheetDiffGraphic scene={before} label={sheet.number + ' · ' + baseLabel} />
  const afterGraphic = after && <SheetDiffGraphic scene={after} label={sheet.number + ' · ' + targetLabel} />

  const wording = useMemo(() => review ? changedWording(sheet, beforeModel, afterModel) : null,
    [review, sheet, beforeModel, afterModel])
  // Keep both drawings at one scale. For a wide detail, the useful pair
  // fills the available width when stacked instead of shrinking two sheets.
  const pair = useMemo(() => {
    if (!review || mode !== 'side-by-side' || !sheet.highlights.length) return null
    let left = paper.x, right = 0, top = paper.y, bottom = 0
    for (const h of sheet.highlights) {
      left = Math.min(left, h.min.x)
      right = Math.max(right, h.max.x)
      top = Math.min(top, h.min.y)
      bottom = Math.max(bottom, h.max.y)
    }
    if (!(left < right && top < bottom)) return null
    // A local fragment of an elevation or detail can omit the other end
    // of the dimension. Include its saved viewport, but keep plans focused.
    let framed = false
    const origin = sheet.highlights[0]?.viewportId
    let viewportId = origin
    if (!origin && sheet.highlights.every(h => !h.viewportId)) {
      // Scene-derived bounds can lack a viewport ID. Only infer a frame
      // when the marks sit together in one unambiguous saved view.
      const candidates = new Set<string>()
      for (const model of [beforeModel, afterModel]) {
        const page = model.elements[sheet.sheetId]
        if (page?.kind !== 'sheet' || page.deleted) continue
        for (const { viewport } of sheetViewports(model, page)) {
          if (sheet.highlights.every(({ min, max }) =>
            Math.abs(min.x + max.x - 2 * viewport.center.x) <= viewport.size.x &&
            Math.abs(min.y + max.y - 2 * viewport.center.y) <= viewport.size.y
          )) candidates.add(viewport.id)
        }
      }
      if (candidates.size === 1) viewportId = [...candidates][0]
    }
    if (viewportId && sheet.highlights.every(h => h.viewportId === origin)) {
      for (const model of [beforeModel, afterModel]) {
        const port = model.elements[viewportId]
        if (port?.kind !== 'viewport' || port.deleted || port.sheetId !== sheet.sheetId) continue
        const view = model.elements[port.viewId]
        if (view?.kind !== 'view' || view.deleted || !['elevation', 'detail', 'section'].includes(view.viewType)) continue
        left = Math.min(left, port.center.x - port.size.x / 2)
        right = Math.max(right, port.center.x + port.size.x / 2)
        top = Math.min(top, port.center.y - port.size.y / 2)
        bottom = Math.max(bottom, port.center.y + port.size.y / 2)
        framed = true
      }
    }
    const pad = framed ? 3 : wording ? 5 : Math.max(32, (right - left) * .06, (bottom - top) * .12)
    const x = Math.max(0, left - pad), y = Math.max(0, top - (framed ? 9 : pad * 1.6))
    const w = Math.min(paper.x, right + pad) - x, h = Math.min(paper.y, bottom + (framed ? 13 : pad)) - y
    if (!(w > 0 && h > 0)) return null
    const stacked = w / h > 1.45
    return {
      stacked, size: stacked ? { x: w, y: h * 2 } : { x: w * 2, y: h },
      style: { width: 100 * paper.x / w + '%', height: 100 * paper.y / h + '%', left: -100 * x / w + '%', top: -100 * y / h + '%' },
    }
  }, [review, mode, sheet.highlights, sheet.sheetId, paper, beforeModel, afterModel, wording])

  const spreadPaper = useMemo(
    () => pair?.size ?? (mode === 'side-by-side' ? { x: paper.x * 2 + SPREAD_GAP_MM, y: paper.y } : paper),
    [mode, paper, pair],
  )

  // Shared sheet camera primitive (exact same trackpad/pinch/mouse-wheel/drag feel as normal sheets).
  const zoomControl = useDrawingZoom(viewportRef, paperRef, spreadPaper)
  const { fit, zoomToPaperBox } = zoomControl

  // Keep latest highlights & zoom helpers in refs so background polling NEVER resets the user's zoom!
  const highlightsRef = useRef(sheet.highlights)
  highlightsRef.current = sheet.highlights
  const fitRef = useRef(fit)
  fitRef.current = fit
  const zoomBoxRef = useRef(zoomToPaperBox)
  zoomBoxRef.current = zoomToPaperBox

  const zoomToHighlights = useCallback((onlyElementId?: string | null) => {
    const all = highlightsRef.current
    const target = onlyElementId ? all.filter((h) => h.elementId === onlyElementId) : all
    const boxes = target.length > 0 ? target : all
    if (boxes.length === 0) {
      fitRef.current()
      return
    }
    const minX = Math.min(...boxes.map((b) => b.min.x))
    const minY = Math.min(...boxes.map((b) => b.min.y))
    const maxX = Math.max(...boxes.map((b) => b.max.x))
    const maxY = Math.max(...boxes.map((b) => b.max.y))
    zoomBoxRef.current({ min: { x: minX, y: minY }, max: { x: maxX, y: maxY } })
  }, [])

  const paired = !!pair
  const { setZoom } = zoomControl
  const stacked = pair?.stacked
  // Ordinary and pinned comparisons retain the user's zoom between modes.
  useEffect(() => {
    if (!review) fitRef.current()
  }, [sheet.sheetId, review])

  // Keep a wide drawing legible on a phone. Both versions pan as a unit.
  useEffect(() => {
    if (!review) return
    if (!paired) zoomToHighlights()
    else fitRef.current()
    if (!stacked) return
    const frame = requestAnimationFrame(() => {
      const viewport = viewportRef.current
      if (!viewport || viewport.clientWidth >= 768) return
      const width = Math.max(1, viewport.clientWidth - 32)
      const byHeight = (viewport.clientHeight - 32) * spreadPaper.x / spreadPaper.y
      setZoom(Math.max(1, Math.min(1040, byHeight) / width))
    })
    return () => cancelAnimationFrame(frame)
  }, [sheet.sheetId, review, paired, stacked, spreadPaper.x, spreadPaper.y, setZoom, zoomToHighlights])

  // Zoom to a specific element ONLY when the user explicitly clicks a row (`nonce` increments).
  useEffect(() => {
    if (focusRequest) zoomToHighlights(focusRequest.elementId)
  }, [focusRequest, zoomToHighlights])

  const visibleHighlights = useMemo(
    () =>
      sheet.highlights.filter((h) => {
        if (mode === 'before') return h.status !== 'added'
        if (mode === 'after') return h.status !== 'removed'
        return true
      }),
    [sheet.highlights, mode],
  )

  // Exact screen-pixel sizing via live paperWidthPx / paper.x so callout outlines (1.5px) and labels (11px) stay crisp and readable at EVERY zoom level and paper size, with automatic vertical staggering when badges overlap.
  const paperWidthPx =
    typeof zoomControl.paperStyle.width === 'number' && zoomControl.paperStyle.width > 0
      ? zoomControl.paperStyle.width
      : paper.x
  const pxPerMm = Math.max(0.15, paperWidthPx / Math.max(1, paper.x))

  const calloutOverlay = useMemo(() => {
    if (!showCallouts || visibleHighlights.length === 0) return null
    const sw = 1.5 / pxPerMm
    const fs = 11 / pxPerMm
    const padX = 6 / pxPerMm
    const pillH = 18 / pxPerMm
    const gap = 3 / pxPerMm
    const callouts = visibleHighlights.map((highlight) => {
      const { min, max } = highlight
      const box = { x0: min.x, y0: min.y, x1: Math.max(min.x + 4, max.x), y1: Math.max(min.y + 4, max.y) }
      return { highlight, box }
    })
    const occupied = callouts.map(({ box }) => box).sort((a, b) => a.y0 - b.y0)

    return (
      <svg
        viewBox={`0 0 ${paper.x} ${paper.y}`}
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-label="Sheet change callouts"
      >
        {callouts.map(({ highlight: h, box }, i) => {
          const { stroke, fill } = highlightColor(h.status)
          const prefix = h.status === 'added' ? '+' : h.status === 'removed' ? '−' : '~'
          const pillText = `${prefix} ${h.label}`
          const pillW = Math.min(
            paper.x - Math.max(1, h.min.x) - 1,
            Math.max(fs * 3.5, pillText.length * fs * 0.64 + padX * 2),
          )
          const pillX = Math.max(1, Math.min(paper.x - pillW - 1, h.min.x))
          const pillY = placeLabel(box, pillX, pillW, pillH, gap, paper.y, occupied)

          return (
            <g key={`${h.elementId}-${h.viewportId ?? i}`}>
              <rect
                x={h.min.x}
                y={h.min.y}
                width={box.x1 - box.x0}
                height={box.y1 - box.y0}
                fill={fill}
                stroke={stroke}
                strokeWidth={sw}
                strokeDasharray={`${sw * 3.5} ${sw * 2}`}
                rx={sw * 1.5}
              />
              <rect
                x={pillX}
                y={pillY}
                width={pillW}
                height={pillH}
                fill="#ffffff"
                fillOpacity={0.95}
                stroke={stroke}
                strokeWidth={sw * 0.85}
                rx={sw * 1.8}
              />
              <text
                x={pillX + padX}
                y={pillY + pillH * 0.72}
                fill={stroke}
                fontSize={fs}
                fontFamily="system-ui, -apple-system, sans-serif"
                fontWeight={600}
              >
                {pillText}
              </text>
            </g>
          )
        })}
      </svg>
    )
  }, [showCallouts, visibleHighlights, paper.x, paper.y, pxPerMm])

  return (
    <div
      data-testid="sheet-diff-viewer"
      style={{ right: rightInsetPx }}
      className={`pointer-events-auto absolute inset-y-0 left-0 z-20 flex flex-col bg-muted text-foreground ${review ? 'max-md:right-0! font-sans' : ''}`}
    >
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border bg-background px-3 py-2 text-xs shadow-xs">
        <div className={`flex min-w-0 max-w-full flex-1 items-center gap-2 overflow-hidden ${review ? 'basis-48' : 'basis-40'}`}>
          <Badge variant="secondary" className="shrink-0 font-mono">
            {sheet.number}
          </Badge>
          <span title={sheet.name} className="min-w-0 truncate font-medium">{sheet.name}</span>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <div className={`flex flex-wrap items-center gap-1 ${review ? 'max-md:[&_svg]:hidden max-md:[&_button]:h-8' : ''}`} role="group" aria-label="Sheet comparison mode">
            {MODES.map((m) => (
              <Button
                key={m.id}
                type="button"
                size="sm"
                variant={mode === m.id ? 'secondary' : 'outline'}
                className="h-6 px-2 text-xs"
                aria-pressed={mode === m.id}
                onClick={() => {
                  setMode(m.id)
                  if (m.id === 'side-by-side') fit()
                }}
                data-testid={`sheet-diff-mode-${m.id}`}
              >
                {m.id === 'overlay' ? <Layers className="mr-1 size-3" aria-hidden /> : null}
                {m.id === 'swipe' ? <SlidersHorizontal className="mr-1 size-3" aria-hidden /> : null}
                {m.id === 'side-by-side' ? <Columns2 className="mr-1 size-3" aria-hidden /> : null}
                {review && m.id === 'side-by-side' ? 'Compare' : m.label}
              </Button>
            ))}
          </div>

          <Button
            type="button"
            size="sm"
            variant={halftoneContext ? 'secondary' : 'outline'}
            className="h-6 px-2 text-xs"
            aria-pressed={halftoneContext}
            onClick={() => setHalftoneContext((v) => !v)}
            title="Dim unchanged linework to halftone so changes stand out"
            data-testid="sheet-diff-halftone"
          >
            <Contrast className="mr-1 size-3" aria-hidden />
            Halftone
          </Button>

          {!pair && <Button
            type="button"
            size="sm"
            variant={showCallouts ? 'secondary' : 'outline'}
            className="h-6 px-2 text-xs"
            aria-pressed={showCallouts}
            onClick={() => setShowCallouts(!showCallouts)}
            data-testid="sheet-diff-callouts"
          >
            <Eye className="mr-1 size-3" aria-hidden />
            Callouts ({visibleHighlights.length})
          </Button>}

          <div className="flex items-center gap-1 border-l border-border pl-1.5">
            <Button type="button" size="sm" variant="outline" className="h-6 px-1.5" onClick={zoomControl.zoomOut} aria-label="Zoom out">
              <ZoomOut className="size-3" />
            </Button>
            <span className="min-w-10 text-center font-mono text-[11px]" data-testid="sheet-diff-zoom-pct">
              {zoomControl.percent}%
            </span>
            <Button type="button" size="sm" variant="outline" className="h-6 px-1.5" onClick={zoomControl.zoomIn} aria-label="Zoom in">
              <ZoomIn className="size-3" />
            </Button>
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={fit}>
              <Maximize2 className="mr-1 size-3" aria-hidden />
              Fit
            </Button>
            {!pair && sheet.highlights.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-xs"
                onClick={() => zoomToHighlights()}
                data-testid="sheet-diff-zoom-changes"
              >
                <Focus className="mr-1 size-3" aria-hidden />
                Zoom to changes
              </Button>
            ) : null}
          </div>

          {onOpenSheet ? (
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => onOpenSheet(sheet.sheetId)}>
              <ExternalLink className="mr-1 size-3" aria-hidden />
              Open sheet
            </Button>
          ) : null}

          {onClose && <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={onClose} data-testid="sheet-diff-close">
            <X className="mr-1 size-3" aria-hidden />
            {closeLabel}
          </Button>}
        </div>
      </div>

      {/* Color legend & swipe control */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background/85 px-3 py-1 text-[11px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          {review ? <>
            {paired && <span className="font-medium md:hidden">Drag to pan both drawings</span>}
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-danger-600" /> {stacked ? 'Top · before' : 'Before · removed'}</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-success-700" /> {stacked ? 'Bottom · after' : 'After · added'}</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-zinc-400" /> Unchanged</span>
          </> : <>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2.5 rounded-xs bg-zinc-400" /> Unchanged (halftone)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2.5 rounded-xs bg-danger-600" /> Before / Removed ({baseLabel})
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2.5 rounded-xs bg-success-700" /> After / Added ({targetLabel})
          </span>
          <span className="hidden truncate text-muted-foreground/80 lg:inline">· {sheet.reasons.join(' · ')}</span>
          </>}
        </div>
        {mode === 'swipe' ? (
          <label className="flex items-center gap-2 text-foreground">
            <span>{baseLabel}</span>
            <Input
              ref={sliderRef}
              type="range"
              min={0}
              max={100}
              step={0.1}
              defaultValue={swipePct}
              onInput={(e) => applySwipeToDom(Number((e.target as HTMLInputElement).value))}
              onChange={(e) => {
                const v = Number(e.target.value)
                applySwipeToDom(v)
                setSwipePct(v)
              }}
              className="h-auto w-40 border-0 bg-transparent p-0 accent-primary shadow-none"
              aria-label="Swipe between base and target sheet"
              data-testid="sheet-diff-swipe-slider"
            />
            <span>
              {targetLabel} (<span ref={pctLabelRef}>{Math.round(swipePct)}%</span>)
            </span>
          </label>
        ) : null}
      </div>

      {wording && <section aria-label="Changed wording" className="grid max-h-[45%] shrink-0 gap-4 overflow-auto border-b border-border bg-background p-4 md:grid-cols-2">
        {wording.map((paragraphs, i) => (
          <div key={i} className="grid content-start gap-1">
            <h3 className="text-xs font-semibold text-muted-foreground">{i ? 'After' : 'Before'} · {i ? targetLabel : baseLabel}</h3>
            <p className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">{paragraphs || (i ? 'Paragraph removed' : 'New paragraph')}</p>
          </div>
        ))}
      </section>}
      {/* Main interactive stage — stops flush at the docked `]` rail via rightInsetPx, driven by useDrawingZoom */}
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={viewportRef}
          onPointerDown={review ? e => {
            if (!e.defaultPrevented && e.isPrimary && !(e.target as Element).closest('[role="slider"],button')) {
              zoomControl.navigator?.pressEmpty(e.nativeEvent)
            }
          } : undefined}
          className="relative h-full w-full cursor-grab overflow-hidden active:cursor-grabbing select-none touch-none"
          data-testid="sheet-diff-viewport"
        >
          <div ref={paperRef} style={zoomControl.paperStyle} className="will-change-transform">
            {mode === 'side-by-side' ? (
              <div className={pair?.stacked ? 'grid h-full w-full grid-rows-2 gap-2' : 'grid h-full w-full grid-cols-2 gap-3'}>
                <div className="relative h-full w-full overflow-hidden rounded-xs border border-border bg-white shadow-md">
                  <div className="pointer-events-none absolute left-2 top-2 z-10 rounded bg-danger-600/90 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-xs">
                    {review ? 'Before' : <>Before · {baseLabel}</>}
                  </div>
                  {beforeGraphic ? (
                    <div style={pair?.style} className="absolute inset-0">{beforeGraphic}</div>
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet did not exist in {baseLabel}</div>
                  )}
                  {!pair && calloutOverlay}
                </div>
                <div className="relative h-full w-full overflow-hidden rounded-xs border border-border bg-white shadow-md">
                  <div className="pointer-events-none absolute left-2 top-2 z-10 rounded bg-success-700/90 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-xs">
                    {review ? 'After' : <>After · {targetLabel}</>}
                  </div>
                  {afterGraphic ? (
                    <div style={pair?.style} className="absolute inset-0">{afterGraphic}</div>
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet removed in {targetLabel}</div>
                  )}
                  {!pair && calloutOverlay}
                </div>
              </div>
            ) : (
              <div className="relative h-full w-full overflow-hidden rounded-xs border border-border bg-white shadow-lg">
                {mode === 'overlay' ? (
                  <>
                    {scenes?.overlayScene && <SheetDiffGraphic scene={scenes.overlayScene} label={sheet.number + ' · Overlay'} />}
                    {calloutOverlay}
                  </>
                ) : mode === 'swipe' ? (
                  <>
                    {beforeGraphic ? (
                      <div className="absolute inset-0">{beforeGraphic}</div>
                    ) : null}
                    {afterGraphic ? (
                      <div
                        ref={afterClipRef}
                        className="absolute inset-0 will-change-[clip-path]"
                        style={{ clipPath: `inset(0 0 0 ${swipePct.toFixed(3)}%)` }}
                      >{afterGraphic}</div>
                    ) : null}
                    {calloutOverlay}
                    <div
                      ref={handleRef}
                      role="slider"
                      tabIndex={0}
                      aria-label="Drag to swipe between before and after sheet"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(swipePct)}
                      data-testid="sheet-diff-swipe-handle"
                      className="pointer-events-auto absolute inset-y-0 z-20 -ml-3 flex w-6 cursor-ew-resize items-center justify-center touch-none will-change-[left] focus:outline-none"
                      style={{ left: `${swipePct.toFixed(3)}%` }}
                      onMouseDown={(e) => e.stopPropagation()}
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        e.preventDefault()
                        e.currentTarget.setPointerCapture(e.pointerId)
                        setDraggingSwipe(true)
                        scheduleSwipeFromClientX(e.clientX)
                      }}
                      onPointerMove={(e) => {
                        if (!draggingSwipe) return
                        e.stopPropagation()
                        scheduleSwipeFromClientX(e.clientX)
                      }}
                      onPointerUp={(e) => {
                        if (!draggingSwipe) return
                        e.stopPropagation()
                        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                          e.currentTarget.releasePointerCapture(e.pointerId)
                        }
                        if (swipeRafRef.current !== null) {
                          cancelAnimationFrame(swipeRafRef.current)
                          swipeRafRef.current = null
                        }
                        applySwipeToDom(swipePctRef.current)
                        setSwipePct(swipePctRef.current)
                        setDraggingSwipe(false)
                      }}
                      onPointerCancel={() => {
                        setSwipePct(swipePctRef.current)
                        setDraggingSwipe(false)
                      }}
                      onKeyDown={(e) => {
                        const step = e.shiftKey ? 10 : 2
                        if (e.key === 'ArrowLeft') {
                          e.preventDefault()
                          const next = Math.max(0, swipePctRef.current - step)
                          applySwipeToDom(next)
                          setSwipePct(next)
                        } else if (e.key === 'ArrowRight') {
                          e.preventDefault()
                          const next = Math.min(100, swipePctRef.current + step)
                          applySwipeToDom(next)
                          setSwipePct(next)
                        }
                      }}
                    >
                      <div className="pointer-events-none h-full w-0.5 bg-primary shadow-sm" />
                      <div
                        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 flex size-7 items-center justify-center rounded-full border border-background bg-primary text-primary-foreground shadow-md transition-transform ${
                          draggingSwipe ? 'scale-110' : 'hover:scale-105'
                        }`}
                      >
                        <ChevronsLeftRight className="size-4" aria-hidden />
                      </div>
                    </div>
                  </>
                ) : mode === 'before' ? (
                  <>
                    {beforeGraphic ? (
                      <div className="absolute inset-0">{beforeGraphic}</div>
                    ) : (
                      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet did not exist in {baseLabel}</div>
                    )}
                    {calloutOverlay}
                  </>
                ) : (
                  <>
                    {afterGraphic ? (
                      <div className="absolute inset-0">{afterGraphic}</div>
                    ) : (
                      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet removed in {targetLabel}</div>
                    )}
                    {calloutOverlay}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
