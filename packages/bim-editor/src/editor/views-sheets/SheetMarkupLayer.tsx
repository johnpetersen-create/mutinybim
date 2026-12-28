'use client'

import { memo, useImperativeHandle, useMemo, useRef, type Ref } from 'react'
import {
  DEFAULT_HIGHLIGHTER_OPACITY,
  DEFAULT_MARKER_OPACITY,
  MARKUP_LABEL_COLOR,
  MARKUP_LABEL_FRAME_MM,
  layoutMarkupLabels,
  markupToPrimitives,
  smoothStrokeSvgPath,
  type DrawingItem,
  type SheetScene,
  withDrawingCapitals,
  drawingCaps,
  type Vec2,
} from '@permitzip/bim-kernel'
import { appliedRevision } from './redline-review'
import { LiveStrokePathBuilder, type MarkupBrushState } from './markup-tools'

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * Imperative controller for live freehand markup ink and drag-eraser hiding.
 * Updates SVG DOM nodes directly inside `requestAnimationFrame` so drawing or
 * erasing causes zero React renders of the parent 5,800-line `DrawingCanvas`.
 */
export interface LiveMarkupHandle {
  /** Begin a live freehand stroke at `at` (paper mm) using `brush`. */
  startStroke(at: Vec2, brush: Pick<MarkupBrushState, 'tool' | 'color' | 'widthMm'>): void
  /** Append one paper-mm sample in O(1); visual update coalesces into the next animation frame. */
  appendPoint(at: Vec2): void
  /** End the active stroke, return its collected raw paper-mm points, and clear live ink. */
  finishStroke(): Vec2[]
  /** Cancel and clear the active live stroke without committing. */
  cancelStroke(): void
  /** Immediately hide a saved markup stroke by id during an eraser drag (zero React renders). */
  hideErased(itemId: string): void
  /** Restore any imperatively hidden strokes after an eraser drag commits or cancels. */
  clearErased(): void
}

interface StrokeProps {
  readonly item: DrawingItem
  readonly includeResolved: boolean
  readonly faded: boolean
}

/**
 * One saved sheet markup stroke rendered as crisp vector SVG, memoized on the
 * immutable `DrawingItem` reference so adding stroke N+1 never re-renders strokes 1..N.
 */
type RenderedMarkupShape =
  | { readonly kind: 'dot'; readonly key: number; readonly cx: number; readonly cy: number; readonly r: number; readonly color: string; readonly opacity: number }
  | { readonly kind: 'path'; readonly key: number; readonly d: string; readonly color: string; readonly widthMm: number; readonly opacity: number }

const SavedMarkupStroke = memo(function SavedMarkupStroke({ item, includeResolved, faded }: StrokeProps) {
  const rendered = useMemo<RenderedMarkupShape[]>(() => {
    const prims = markupToPrimitives(item, { includeResolved })
    const out: RenderedMarkupShape[] = []
    for (let idx = 0; idx < prims.length; idx++) {
      const p = prims[idx]
      if (p?.kind !== 'stroke') continue
      const color = p.color ?? '#dc2626'
      const rawOpacity = p.opacity ?? 1
      const opacity = faded ? rawOpacity * 0.5 : rawOpacity
      if (p.points.length === 1) {
        const q = p.points[0]
        if (!q) continue
        out.push({ kind: 'dot', key: idx, cx: q.x, cy: q.y, r: p.widthMm / 2, color, opacity })
        continue
      }
      const d = p.sharp
        ? `M${p.points.map((q) => `${q.x.toFixed(2)} ${q.y.toFixed(2)}`).join(' L')}${p.closed ? ' Z' : ''}`
        : smoothStrokeSvgPath(p.points, p.closed)
      if (!d) continue
      out.push({ kind: 'path', key: idx, d, color, widthMm: p.widthMm, opacity })
    }
    return out
  }, [item, includeResolved, faded])

  if (rendered.length === 0) return null
  return (
    <g data-markup-id={item.id}>
      {rendered.map((shape) =>
        shape.kind === 'dot' ? (
          <circle
            key={shape.key}
            cx={shape.cx}
            cy={shape.cy}
            r={shape.r}
            fill={shape.color}
            fillOpacity={shape.opacity < 1 ? shape.opacity : undefined}
            stroke="none"
          />
        ) : (
          <path
            key={shape.key}
            d={shape.d}
            fill="none"
            stroke={shape.color}
            strokeWidth={shape.widthMm}
            strokeOpacity={shape.opacity < 1 ? shape.opacity : undefined}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ),
      )}
    </g>
  )
})

interface LayerProps {
  readonly base?: SheetScene | null
  readonly paper: Vec2
  readonly markups: readonly DrawingItem[]
  readonly showMarkups: boolean
  readonly showResolved: boolean
  readonly revision: number
  readonly liveRef?: Ref<LiveMarkupHandle>
}

/**
 * Dedicated vector overlay for non-printing sheet review markups, mounted above
 * `PrintedPdfLayer` so:
 * 1. Adding, editing, or erasing review ink never rebuilds `SheetScene`, base SVG, or `PrintedPdfLayer`.
 * 2. Saved strokes stay sharp vector curves at every zoom level.
 * 3. Live freehand strokes draw imperatively into chunked SVG `<path>` elements inside `rAF` with O(1) cost per move.
 */
export const SheetMarkupLayer = memo(function SheetMarkupLayer({ base, paper, markups, showMarkups, showResolved, revision, liveRef }: LayerProps) {
  const savedGroupRef = useRef<SVGGElement | null>(null)
  const liveGroupRef = useRef<SVGGElement | null>(null)
  const builderRef = useRef<LiveStrokePathBuilder | null>(null)
  const activeStyleRef = useRef<{ color: string; widthMm: number; opacity: number } | null>(null)
  const chunkNodesRef = useRef<SVGPathElement[]>([])
  const dotNodeRef = useRef<SVGCircleElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const hiddenNodesRef = useRef<Map<string, SVGElement[]>>(new Map())
  const erasedByAnchor = useRef<Map<string, number>>(new Map())

  // Laid out once per markup change, never per pointer sample: live ink goes through `liveRef` and does not re-render this layer.
  const labels = useMemo(
    () => (showMarkups ? withDrawingCapitals(!!base?.printCapitals, () => layoutMarkupLabels(markups, paper, { includeResolved: showResolved, base: base ?? undefined })) : []),
    [markups, paper, showMarkups, showResolved, base],
  )
  const groupsByStroke = useMemo(() => {
    const groups = new Map<string, readonly string[]>()
    for (const { markupIds } of labels) {
      if (markupIds) for (const id of markupIds) groups.set(id, markupIds)
    }
    return groups
  }, [labels])
  const fadedIds = useMemo(() => {
    const ids = new Set<string>()
    for (const item of markups) {
      if (groupsByStroke.has(item.id) && appliedRevision(item, revision) !== undefined) ids.add(item.id)
    }
    return ids
  }, [groupsByStroke, markups, revision])

  const clearLiveDom = () => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current)
    }
    rafRef.current = null
    const g = liveGroupRef.current
    if (g) {
      while (g.firstChild) g.removeChild(g.firstChild)
      g.removeAttribute('opacity')
    }
    chunkNodesRef.current = []
    dotNodeRef.current = null
  }

  const flushLiveDom = () => {
    rafRef.current = null
    const builder = builderRef.current
    const g = liveGroupRef.current
    const style = activeStyleRef.current
    if (!builder || !g || !style) return
    const updates = builder.flush()
    if (updates.length === 0) return
    // Once we have >= 2 points, drop the initial single-point tap dot so highlighter doesn't double-paint it.
    if (dotNodeRef.current) {
      dotNodeRef.current.remove()
      dotNodeRef.current = null
    }
    const paths = chunkNodesRef.current
    for (let i = 0; i < updates.length; i++) {
      const u = updates[i]
      if (!u) continue
      let node = paths[u.chunkIndex]
      if (!node) {
        node = document.createElementNS(SVG_NS, 'path')
        node.setAttribute('fill', 'none')
        node.setAttribute('stroke', style.color)
        node.setAttribute('stroke-width', String(style.widthMm))
        node.setAttribute('stroke-linecap', 'round')
        node.setAttribute('stroke-linejoin', 'round')
        g.appendChild(node)
        paths[u.chunkIndex] = node
      }
      node.setAttribute('d', u.d)
    }
  }

  const scheduleFlush = () => {
    if (rafRef.current !== null) return
    if (typeof requestAnimationFrame === 'function') {
      rafRef.current = requestAnimationFrame(flushLiveDom)
    } else {
      flushLiveDom()
    }
  }

  useImperativeHandle(liveRef, () => ({
    startStroke(at, brush) {
      clearLiveDom()
      const opacity = brush.tool === 'highlighter' ? DEFAULT_HIGHLIGHTER_OPACITY : DEFAULT_MARKER_OPACITY
      activeStyleRef.current = { color: brush.color, widthMm: brush.widthMm, opacity }
      builderRef.current = new LiveStrokePathBuilder(at)
      const g = liveGroupRef.current
      if (g) {
        // Apply opacity on the parent `<g>` so chunked `<path>` elements composite once with zero joint overlap darkening.
        g.setAttribute('opacity', String(opacity))
        const dot = document.createElementNS(SVG_NS, 'circle')
        dot.setAttribute('cx', at.x.toFixed(2))
        dot.setAttribute('cy', at.y.toFixed(2))
        dot.setAttribute('r', (brush.widthMm / 2).toFixed(2))
        dot.setAttribute('fill', brush.color)
        dot.setAttribute('stroke', 'none')
        g.appendChild(dot)
        dotNodeRef.current = dot
      }
    },
    appendPoint(at) {
      const builder = builderRef.current
      if (!builder) return
      if (builder.append(at)) scheduleFlush()
    },
    finishStroke() {
      const pts = builderRef.current ? builderRef.current.points.slice() : []
      builderRef.current = null
      activeStyleRef.current = null
      clearLiveDom()
      return pts
    },
    cancelStroke() {
      builderRef.current = null
      activeStyleRef.current = null
      clearLiveDom()
    },
    hideErased(itemId) {
      if (hiddenNodesRef.current.has(itemId)) return
      const root = savedGroupRef.current
      if (!root) return
      // Keep all nodes for a real ID together. A user ID may itself start with "leader:".
      const nodes: SVGElement[] = []
      const hide = (attribute: string, id: string) => {
        const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"')
        const node = root.querySelector<SVGElement>(`[data-markup-${attribute}="${escaped}"]`)
        if (!node) return
        node.style.display = 'none'
        nodes.push(node)
      }
      hide('id', itemId)
      hide('leader', itemId)
      const group = groupsByStroke.get(itemId)
      const anchor = group?.[0]
      if (group && anchor) {
        const erased = (erasedByAnchor.current.get(anchor) ?? 0) + 1
        erasedByAnchor.current.set(anchor, erased)
        if (erased === group.length) hide('label', anchor)
      }
      hiddenNodesRef.current.set(itemId, nodes)
    },
    clearErased() {
      for (const nodes of hiddenNodesRef.current.values()) {
        for (const node of nodes) node.style.display = ''
      }
      erasedByAnchor.current.clear()
      hiddenNodesRef.current.clear()
    },
  }))

  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full select-none overflow-visible"
      viewBox={`0 0 ${paper.x} ${paper.y}`}
      data-testid="sheet-markup-layer"
      aria-hidden
    >
      <g ref={savedGroupRef}>
        {showMarkups &&
          markups.map((item) => (
            <SavedMarkupStroke
              key={item.id}
              item={item}
              includeResolved={showResolved}
              faded={appliedRevision(item, revision) !== undefined}
            />
          ))}
        {labels.flatMap(({ leaders }) => (leaders ?? []).map(({ from, to, markupId }) => (
          <line key={markupId} data-markup-leader={markupId} x1={from.x} y1={from.y} x2={to.x} y2={to.y}
            pointerEvents="none" stroke={MARKUP_LABEL_COLOR} strokeWidth={MARKUP_LABEL_FRAME_MM} opacity={fadedIds.has(markupId) ? 0.5 : 1} />
        )))}
        {/* Notes print as they do on paper: black on a white mask, one per mark, laid out by the kernel for editor, PNG and PDF alike. */}
        {labels.map((label) => {
          const anchor = label.markupIds?.[0] ?? ''
          return (
            <g
              key={anchor}
              data-markup-label={anchor}
              data-testid="sheet-markup-label"
              pointerEvents="none"
              opacity={fadedIds.has(anchor) ? 0.5 : 1}
              fontFamily="Courier,monospace"
              fontSize={label.fontSize}
              fill={MARKUP_LABEL_COLOR}
              stroke="none"
            >
              <rect x={label.at.x} y={label.at.y} width={label.width} height={label.height} fill="white" stroke={MARKUP_LABEL_COLOR} strokeWidth={MARKUP_LABEL_FRAME_MM} />
              {label.lines.map((line, i) => (
                <text key={i} x={label.at.x + label.pad} y={label.at.y + label.pad + label.fontSize + i * label.step}>{base?.printCapitals ? drawingCaps(line) : line}</text>
              ))}
            </g>
          )
        })}
      </g>
      <g ref={liveGroupRef} pointerEvents="none" data-testid="sheet-markup-preview" />
    </svg>
  )
})

interface HitItemProps {
  readonly item: DrawingItem
  readonly selected: boolean
  readonly zoom: number
  readonly primaryColor: string
  readonly onPick: (itemId: string) => void
}

const MarkupHitStroke = memo(function MarkupHitStroke({ item, selected, zoom, primaryColor, onPick }: HitItemProps) {
  const ptsStr = useMemo(() => (item.points.length >= 2 ? item.points.map((p) => `${p.x} ${p.y}`).join(' ') : ''), [item.points])
  const [first] = item.points
  if (!first) return null
  const hitWidth = Math.max(6 / Math.max(zoom, 0.25), (item.markup?.widthMm ?? 2.4) + 3)
  return (
    <g
      className="cursor-pointer"
      data-testid={`sheet-markup-hit-${item.id}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        onPick(item.id)
      }}
    >
      {selected && item.points.length === 1 && (
        <circle
          cx={first.x}
          cy={first.y}
          r={(item.markup?.widthMm ?? 2.4) * 0.75 + 2}
          fill="none"
          stroke={primaryColor}
          strokeWidth={0.6 / Math.max(zoom, 0.25)}
          pointerEvents="none"
        />
      )}
      {selected && item.points.length >= 2 && (
        <polyline
          points={ptsStr}
          fill="none"
          stroke={primaryColor}
          strokeWidth={(item.markup?.widthMm ?? 2.4) + 2.2 / Math.max(zoom, 0.25)}
          strokeOpacity={0.35}
          strokeLinecap="round"
          strokeLinejoin="round"
          pointerEvents="none"
        />
      )}
      {item.points.length === 1 ? (
        <circle cx={first.x} cy={first.y} r={hitWidth / 2} fill="transparent" />
      ) : (
        <polyline points={ptsStr} fill="none" stroke="transparent" strokeWidth={hitWidth} strokeLinecap="round" strokeLinejoin="round" />
      )}
    </g>
  )
})

interface HitLayerProps {
  readonly markups: readonly DrawingItem[]
  readonly selectedId: string | null
  readonly zoom: number
  readonly primaryColor: string
  readonly onPick: (itemId: string) => void
}

/** Memoized select-mode hit targets for sheet markups so unrelated canvas renders don't re-join polyline points. */
export const SheetMarkupHitLayer = memo(function SheetMarkupHitLayer({ markups, selectedId, zoom, primaryColor, onPick }: HitLayerProps) {
  return (
    <>
      {markups.map((item) => (
        <MarkupHitStroke
          key={`mk-hit-${item.id}`}
          item={item}
          selected={selectedId === item.id}
          zoom={zoom}
          primaryColor={primaryColor}
          onPick={onPick}
        />
      ))}
    </>
  )
})
