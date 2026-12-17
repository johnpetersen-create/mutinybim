'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { TriangleMesh } from '@permitzip/bim-geometry'
import { resolveDim, type ResolvedConnector, type PartViewLinework, type PlaneAxis, type ResolvedSketch, type ResolvedPartModel } from '@permitzip/bim-kernel'
import { MM_PER_IN, sizedDefinition, dimLength, type Draft, type PlaneDim, type PlaneLine } from './draft'
import { CanvasPorts } from './CanvasPorts'
import { CanvasHandles } from './CanvasHandles'
import { measure, snapPoint, targetsFor, viewAxes, type DisplayUnit } from './canvas-snaps'
import { resizeHandles } from './resize-handles'
import { FlatViewNavigator } from '../input/flat-view-nav'
import { panBy, zoomAt, type FlatViewState } from './zoom'

/**
 * One 2D view of the part (plan, front or side): the solid's faces and edges,
 * reference planes as dashed lines, dimensions between them (click one to set
 * its length or the parameter it follows), sketches lying face-on to this
 * view, and the drawing tools. Coordinates are the view's own (u right, v up)
 * in model millimetres; the SVG flips v.
 */

export type DrawTool = 'select' | 'rectangle' | 'circle' | 'polyline' | 'axis'
export type FlatView = 'plan' | 'front' | 'side'

/** Which plane axis a view looks along: sketches on planes square to it lie face-on. */
export const VIEW_AXIS: Readonly<Record<FlatView, PlaneAxis>> = { plan: 'z', front: 'x', side: 'y' }
export const AXIS_VIEW: Readonly<Record<PlaneAxis, FlatView>> = { z: 'plan', x: 'front', y: 'side' }

export interface UV {
  readonly u: number
  readonly v: number
}

interface Props {
  view: FlatView
  draft: Draft
  resolved: ResolvedPartModel | null
  selected: string | null
  onSelect: (id: string | null) => void
  edit?: (next: Draft) => void
  unit?: DisplayUnit
  snapMm?: number
  portLabels?: boolean
  ports?: readonly ResolvedConnector[]
  mesh?: TriangleMesh | null
  selectedPort?: string | null
  onSelectPort?: (id: string) => void
  guides?: boolean
  linework: PartViewLinework | null
  planes: readonly PlaneLine[]
  dims: readonly PlaneDim[]
  /** Parameter labels by name, for dimension text. */
  paramLabels: ReadonlyMap<string, string>
  selectedDim: string | null
  onDim: (id: string) => void
  /** Sketches on planes square to this view, solved. */
  sketches: readonly ResolvedSketch[]
  activeSketchId: string | null
  tool: DrawTool
  /** Changing it fits the view to the part again. */
  fitKey: number
  onRectangle: (a: UV, b: UV, tolerance: number) => void
  onCircle: (center: UV, radius: number) => void
  onPolyline: (points: UV[]) => void
  onAxis: (a: UV, b: UV) => void
}

const fmt = (n: number) => Math.round(n * 100) / 100
const FIT: FlatViewState = { zoom: 1, center: null }

export function PartCanvas({ view, draft, edit, selected, onSelect, resolved, unit = 'in', snapMm = MM_PER_IN, ports, mesh, selectedPort, onSelectPort, portLabels = true, guides = true, linework, planes, dims, paramLabels, selectedDim, onDim, sketches, activeSketchId, tool, fitKey, onRectangle, onCircle, onPolyline, onAxis }: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [nav, setNav] = useState<FlatViewState>(FIT)
  const [lastFit, setLastFit] = useState(fitKey)
  const [drag, setDrag] = useState<{ a: UV; b: UV; free: boolean } | null>(null)
  const [snapLines, setSnapLines] = useState<PlaneLine[]>([])
  const [viewport, setViewport] = useState({ width: 640, height: 640 })
  useEffect(() => {
    const svg = svgRef.current
    if (!svg || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width && entry.contentRect.height) setViewport(entry.contentRect)
    })
    ro.observe(svg)
    return () => ro.disconnect()
  }, [])
  const handles = useMemo(() => edit ? resizeHandles(draft, selected) : [], [draft, selected, edit])
  const sized = useMemo(() => sizedDefinition(draft), [draft])
  const [u, v] = viewAxes[view]
  const editable = handles.some(h => h.axis === u || h.axis === v || h.radialAxis === u || h.radialAxis === v)
  const targets = useMemo(() => targetsFor(view, planes, resolved), [view, planes, resolved])
  const drawing = !!edit && activeSketchId !== null && tool !== 'select'
  const showPlanes = guides || (!editable && !drawing) || selectedDim !== null
  const shownPlanes = showPlanes ? planes : []
  const shownDims = showPlanes && !drawing ? dims : []
  const [poly, setPoly] = useState<UV[]>([])
  const [hover, setHover] = useState<UV | null>(null)

  const content = useMemo(() => {
    let minU = linework?.min.u ?? -600
    let minV = linework?.min.v ?? -600
    let maxU = linework?.max.u ?? 600
    let maxV = linework?.max.v ?? 600
    for (const p of planes) {
      if (p.coordinate === 'u') {
        minU = Math.min(minU, p.value)
        maxU = Math.max(maxU, p.value)
      } else {
        minV = Math.min(minV, p.value)
        maxV = Math.max(maxV, p.value)
      }
    }
    for (const s of sketches) for (const p of s.solution.points.values()) {
      minU = Math.min(minU, p.u)
      maxU = Math.max(maxU, p.u)
      minV = Math.min(minV, p.v)
      maxV = Math.max(maxV, p.v)
    }
    return { center: { u: (minU + maxU) / 2, v: (minV + maxV) / 2 }, span: Math.max(maxU - minU, maxV - minV, 300) * 1.5 }
  }, [linework, planes, sketches])

  // A small drag should leave the face where it was released. Otherwise
  // automatic fit visually undoes changes to the part's largest dimension.
  const [fixed, setFixed] = useState<{ view: FlatView; center: UV; span: number } | null>(null)
  if (lastFit !== fitKey) {
    setLastFit(fitKey)
    setFixed(null)
    setNav(FIT)
  }
  const fits = fixed?.view === view && content.span >= fixed.span * 0.55 &&
    Math.max(Math.abs(fixed.center.u - content.center.u), Math.abs(fixed.center.v - content.center.v)) + content.span / 3 < fixed.span * 0.40
  const frame = fits ? fixed : content
  const center = nav.center ?? frame.center
  const span = frame.span / nav.zoom
  const box = { minU: center.u - span / 2, maxU: center.u + span / 2, minV: center.v - span / 2, maxV: center.v + span / 2, span }

  const X = (u: number) => u
  const Y = (v: number) => -v
  const pxPerUnit = Math.min(viewport.width, viewport.height) / box.span
  const stroke = 1 / pxPerUnit

  const toUv = (e: { clientX: number; clientY: number }) => svgPoint(svgRef.current, e)

  // The same zoom and pan as sheets and drawings (input/flat-view-nav.ts): wheel and pinch toward the pointer,
  // middle-drag or a drag off the drawing tools pans, a middle double-click fits. Keys stay with the building model.
  const latest = useRef({ nav, center })
  useEffect(() => {
    latest.current = { nav, center }
  })
  const [navigator, setNavigator] = useState<FlatViewNavigator | null>(null)
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const n = new FlatViewNavigator(
      svg,
      {
        zoom: (factor, clientX, clientY) => {
          const at = svgPoint(svg, { clientX, clientY })
          if (!at) return
          const { nav: v, center: c } = latest.current
          const next = zoomAt(v, factor, at, c)
          latest.current = { nav: next, center: next.center ?? c }
          setNav(next)
        },
        pan: (dx, dy) => {
          const r = svg.getBoundingClientRect()
          const a = svgPoint(svg, { clientX: r.left, clientY: r.top })
          const b = svgPoint(svg, { clientX: r.left + dx, clientY: r.top + dy })
          if (!a || !b) return
          const { nav: v, center: c } = latest.current
          const next = panBy(v, c, b.u - a.u, b.v - a.v)
          latest.current = { nav: next, center: next.center ?? c }
          setNav(next)
        },
        fit: () => {
          latest.current = { ...latest.current, nav: FIT }
          setFixed(null)
          setNav(FIT)
        },
      },
      { keyboard: false },
    )
    setNavigator(n)
    return () => {
      n.dispose()
      setNavigator(null)
    }
  }, [])

  // A sketch stroke owns the pointer: the middle button doesn't pan under it (the wheel still zooms).
  const sketching = drag !== null
  useEffect(() => (sketching && navigator ? navigator.claimPointer('sketch') : undefined), [sketching, navigator])

  const tolerance = 8 / pxPerUnit
  const snap = (e: React.PointerEvent) => {
    const raw = toUv(e)
    if (!raw) return null
    const { point, guides: aligned } = snapPoint(raw, targets, e.altKey ? 0 : snapMm, tolerance)
    setSnapLines(aligned)
    return point
  }
  const onDown = (e: React.PointerEvent) => {
    if (!drawing) {
      const at = toUv(e)
      navigator?.pressEmpty(e.nativeEvent, () => {
        if (!at || !resolved) return
        // Prefer the smallest hit to allow picking a boss sitting on a larger body.
        const area = (f: ResolvedPartModel['featureBounds'][number]) => (f.max[u] - f.min[u]) * (f.max[v] - f.min[v])
        const hit = resolved.featureBounds.filter(f => at.u >= f.min[u] && at.u <= f.max[u] && at.v >= f.min[v] && at.v <= f.max[v])
          .sort((a, b) => area(a) - area(b))[0]
        if (hit) onSelect(hit.id)
      })
      return
    }
    if (e.button !== 0) return
    e.preventDefault()
    const at = snap(e)
    if (!at) return
    if (tool === 'polyline') {
      const first = poly[0]
      if (first && poly.length >= 3 && Math.hypot(first.u - at.u, first.v - at.v) < tolerance) {
        onPolyline(poly)
        setPoly([])
      } else setPoly([...poly, at])
      return
    }
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setDrag({ a: at, b: at, free: e.altKey })
  }
  const onMove = (e: React.PointerEvent) => {
    if (!drawing) return
    const at = snap(e)
    setHover(at)
    if (drag && at) setDrag({ ...drag, b: at, free: e.altKey })
  }
  const radius = (stroke: NonNullable<typeof drag>) => {
    const r = Math.hypot(stroke.b.u - stroke.a.u, stroke.b.v - stroke.a.v)
    return stroke.free || !snapMm || snapLines.length ? r : Math.round(2 * r / snapMm) * snapMm / 2
  }
  const onUp = () => {
    if (!drag) return
    const { a, b } = drag
    setDrag(null)
    if (!drawing || Math.hypot(b.u - a.u, b.v - a.v) < tolerance) return
    if (tool === 'rectangle' && b.u !== a.u && b.v !== a.v) onRectangle(a, b, !snapMm || drag.free ? -1 : 1e-6)
    else if (tool === 'circle' && radius(drag) > 0) onCircle(a, radius(drag))
    else if (tool === 'axis') onAxis(a, b)
  }

  // Shorter dimensions sit nearer the part, longer ones outside them, so none cross.
  const byLength = (a: PlaneDim, b: PlaneDim) => dimLength(a) - dimLength(b)
  const uDims = shownDims.filter((d) => d.coordinate === 'u').sort(byLength)
  const vDims = shownDims.filter((d) => d.coordinate === 'v').sort(byLength)
  const top = Math.max(content.center.v + content.span / 3, ...planes.filter((p) => p.coordinate === 'v').map((p) => p.value))
  const left = Math.min(content.center.u - content.span / 3, ...planes.filter((p) => p.coordinate === 'u').map((p) => p.value))
  const dimText = (d: PlaneDim) => `${d.param ? `${paramLabels.get(d.param) ?? d.param} ` : ''}${measure(dimLength(d), unit)}`

  return (
    <div className="relative size-full" data-testid={`part-canvas-${view}`} data-zoom={fmt(nav.zoom)}>
      <svg
        ref={svgRef}
        className={`size-full touch-none bg-background select-none ${drawing ? 'cursor-crosshair' : ''}`}
        viewBox={`${fmt(box.minU)} ${fmt(-box.maxV)} ${fmt(box.span)} ${fmt(box.span)}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => { setDrag(null); setHover(null); setSnapLines([]) }}
        onPointerLeave={() => { if (!drag) { setHover(null); setSnapLines([]) } }}
        onDoubleClick={() => { if (!drawing) { setFixed(null); setNav(FIT) } }}
        role="img"
        aria-label={`${view} view of the part`}
      >
        {linework?.faces.map((f, i) => (
          <polygon key={`f${i}`} points={f.poly.map((q) => `${X(q.u)},${Y(q.v)}`).join(' ')} className="fill-muted" opacity={0.55 + 0.35 * f.light} />
        ))}
        {linework?.hidden.map((s, i) => (
          <line key={`h${i}`} x1={X(s.a.u)} y1={Y(s.a.v)} x2={X(s.b.u)} y2={Y(s.b.v)} className="stroke-muted-foreground" strokeWidth={stroke} strokeDasharray={`${4 * stroke} ${3 * stroke}`} />
        ))}
        {linework?.visible.map((s, i) => (
          <line key={`v${i}`} x1={X(s.a.u)} y1={Y(s.a.v)} x2={X(s.b.u)} y2={Y(s.b.v)} className="stroke-foreground" strokeWidth={1.5 * stroke} />
        ))}
        {shownPlanes.map((p) =>
          p.coordinate === 'u' ? (
            <g key={p.id}>
              <line data-plane={p.id} x1={X(p.value)} y1={Y(box.minV)} x2={X(p.value)} y2={Y(box.maxV)} className="stroke-blue-500" strokeWidth={stroke} strokeDasharray={`${8 * stroke} ${4 * stroke}`} opacity={0.6} />
              <text x={X(p.value) + 4 * stroke} y={Y(box.maxV) + 14 * stroke} fontSize={11 * stroke} className="fill-muted-foreground">
                {p.name}
              </text>
            </g>
          ) : (
            <g key={p.id}>
              <line data-plane={p.id} x1={X(box.minU)} y1={Y(p.value)} x2={X(box.maxU)} y2={Y(p.value)} className="stroke-blue-500" strokeWidth={stroke} strokeDasharray={`${8 * stroke} ${4 * stroke}`} opacity={0.6} />
              <text textAnchor="end" x={X(box.maxU) - 4 * stroke} y={Y(p.value) - 4 * stroke} fontSize={11 * stroke} className="fill-muted-foreground">
                {p.name}
              </text>
            </g>
          ),
        )}
        {uDims.map((d, i) => {
          const v = top + (28 + 24 * i) * stroke
          return <DimMark key={d.id} dim={d} text={dimText(d)} a={{ u: d.from, v }} b={{ u: d.to, v }} ext={{ coordinate: 'u', base: top }} stroke={stroke} selected={selectedDim === d.id} onPick={onDim} />
        })}
        {vDims.map((d, i) => {
          const u = left - (36 + 30 * i) * stroke
          return <DimMark key={d.id} dim={d} text={dimText(d)} a={{ u, v: d.from }} b={{ u, v: d.to }} ext={{ coordinate: 'v', base: left }} stroke={stroke} selected={selectedDim === d.id} onPick={onDim} />
        })}
        {sketches.filter(rs => !linework || rs.sketch.id === selected || rs.sketch.id === activeSketchId).map((rs) => (
          <SketchShapes sized={sized} key={rs.sketch.id} rs={rs} active={rs.sketch.id === activeSketchId} stroke={stroke} />
        ))}
        {(drawing || !ports) && linework?.connectors.map((c) => (
          <g key={c.id}>
            <circle cx={X(c.u)} cy={Y(c.v)} r={6 * stroke} className={c.domain === 'duct' ? 'fill-info-500' : c.domain === 'pipe' ? 'fill-success-600' : 'fill-warning-500'} />
            {(portLabels || (linework?.connectors.length ?? 0) < 4) && <text x={X(c.u) + 8 * stroke} y={Y(c.v) - 8 * stroke} fontSize={11 * stroke} className="fill-foreground">
              {c.label}
            </text>}
          </g>
        ))}
        {drag && tool === 'rectangle' && (
          <rect x={Math.min(drag.a.u, drag.b.u)} y={Math.min(-drag.a.v, -drag.b.v)} width={Math.abs(drag.b.u - drag.a.u)} height={Math.abs(drag.b.v - drag.a.v)} className="fill-blue-500/10 stroke-blue-500" strokeWidth={stroke} />
        )}
        {drag && tool === 'circle' && <circle cx={drag.a.u} cy={-drag.a.v} r={radius(drag)} className="fill-blue-500/10 stroke-blue-500" strokeWidth={stroke} />}
        {drag && tool === 'axis' && <line x1={drag.a.u} y1={-drag.a.v} x2={drag.b.u} y2={-drag.b.v} className="stroke-blue-500" strokeWidth={stroke} strokeDasharray={`${6 * stroke} ${3 * stroke}`} />}
        {drawing && hover && <g className="pointer-events-none" stroke="#0d9488" strokeWidth={1.5 * stroke}>
          {snapLines.map(g => g.coordinate === 'u'
            ? <line key="u" x1={g.value} x2={g.value} y1={-box.maxV} y2={-box.minV} />
            : <line key="v" y1={-g.value} y2={-g.value} x1={box.minU} x2={box.maxU} />)}
          <circle cx={hover.u} cy={-hover.v} r={4 * stroke} fill="white" />
        </g>}
        {drawing && poly.length > 0 && (
          <polyline points={[...poly, ...(hover ? [hover] : [])].map((p) => `${p.u},${-p.v}`).join(' ')} className="fill-none stroke-primary" strokeWidth={stroke} />
        )}
      </svg>
      {drawing && (
        <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-background/90 px-2 py-1 text-xs text-muted-foreground">
          {drag && <strong className="mr-2 text-foreground">{tool === 'circle'
            ? 'Diameter ' + measure(2 * radius(drag), unit)
            : measure(Math.abs(drag.b.u - drag.a.u), unit) + ' × ' + measure(Math.abs(drag.b.v - drag.a.v), unit)}</strong>}
          {snapLines.length ? 'Aligned to ' + snapLines.map(l => l.name).join(' and ') : tool === 'polyline' ? 'Click the first point to close' : 'Drag to draw'}
          {snapMm > 0 && ' · Alt for free drag'}
        </div>
      )}
      {!drawing && editable && edit && <CanvasHandles key={view} draft={draft} view={view} handles={handles}
        targets={targetsFor(view, planes, resolved, handles[0]?.featureId)} center={center} scale={pxPerUnit}
        viewport={viewport} edit={next => {
          setFixed({ ...frame, view })
          edit(next)
        }} unit={unit} snapMm={snapMm} />}
      {!drawing && !!ports?.length && <CanvasPorts key={view + '-ports'} draft={draft} ports={ports} handles={handles}
        view={view} center={center} scale={pxPerUnit} viewport={viewport} edit={edit} targets={targets}
        snapMm={snapMm} unit={unit} mesh={mesh} resolved={resolved} labels={portLabels}
        selectedPort={selectedPort} onSelectPort={onSelectPort} />}
      {!drawing && !editable && shownDims.length > 0 && (
        <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-background/90 px-2 py-1 text-xs text-muted-foreground">Click a dimension to change it or link it to a parameter · Scroll to zoom</div>
      )}
    </div>
  )
}

/** A screen point in the view's own coordinates (v up). */
function svgPoint(svg: SVGSVGElement | null, e: { clientX: number; clientY: number }): UV | null {
  const ctm = svg?.getScreenCTM()
  if (!svg || !ctm) return null
  const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse())
  return { u: pt.x, v: -pt.y }
}

/** A dimension line with its text; the whole mark is one click target. */
function DimMark({ dim, text, a, b, ext, stroke, selected, onPick }: { dim: PlaneDim; text: string; a: UV; b: UV; ext: { coordinate: 'u' | 'v'; base: number }; stroke: number; selected: boolean; onPick: (id: string) => void }) {
  const cls = selected ? 'stroke-accent-600' : dim.param ? 'stroke-blue-500' : 'stroke-muted-foreground'
  const fill = selected ? 'fill-accent-700' : dim.param ? 'fill-blue-600 dark:fill-blue-400' : 'fill-muted-foreground'
  const tick = 5 * stroke
  const mid = { u: (a.u + b.u) / 2, v: (a.v + b.v) / 2 }
  const ends = [a, b]
  return (
    <>
    <g className="pointer-events-none">
      {ends.map((p, i) =>
        ext.coordinate === 'u' ? (
          <line key={i} x1={p.u} y1={-ext.base} x2={p.u} y2={-(p.v + tick)} className="stroke-muted-foreground" strokeWidth={0.6 * stroke} opacity={0.6} />
        ) : (
          <line key={i} x1={ext.base} y1={-p.v} x2={p.u - tick} y2={-p.v} className="stroke-muted-foreground" strokeWidth={0.6 * stroke} opacity={0.6} />
        ),
      )}
    </g>
    <g
      data-testid={`pe-dim-${dim.id}`}
      data-dim-param={dim.param ?? ''}
      role="button"
      tabIndex={0}
      aria-label={`Dimension ${dim.names}: ${text}`}
      className="cursor-pointer outline-none"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onPick(dim.id)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onPick(dim.id)
        }
      }}
    >
      <line x1={a.u} y1={-a.v} x2={b.u} y2={-b.v} className="stroke-transparent" strokeWidth={14 * stroke} />
      <line x1={a.u} y1={-a.v} x2={b.u} y2={-b.v} className={cls} strokeWidth={(selected ? 2 : 1.2) * stroke} />
      {ends.map((p, i) => (
        <line key={`t${i}`} x1={p.u - tick} y1={-(p.v - tick)} x2={p.u + tick} y2={-(p.v + tick)} className={cls} strokeWidth={1.2 * stroke} />
      ))}
      <text
        x={ext.coordinate === 'u' ? mid.u : mid.u - 4 * stroke}
        y={ext.coordinate === 'u' ? -(mid.v + 4 * stroke) : -mid.v}
        fontSize={12 * stroke}
        textAnchor="middle"
        transform={ext.coordinate === 'v' ? `rotate(-90 ${mid.u - 4 * stroke} ${-mid.v})` : undefined}
        className={fill}
      >
        {text}
      </text>
    </g>
    </>
  )
}

function SketchShapes({ sized, rs, active, stroke }: { sized: Draft['definition']; rs: ResolvedSketch; active: boolean; stroke: number }) {
  const pt = (id: string) => rs.solution.points.get(id)
  const cls = active ? 'stroke-blue-500' : 'stroke-accent-600'
  const out: React.ReactNode[] = []
  for (const e of rs.sketch.entities) {
    if (e.kind === 'line') {
      const a = pt(e.a)
      const b = pt(e.b)
      if (a && b) out.push(<line key={e.id} x1={a.u} y1={-a.v} x2={b.u} y2={-b.v} className={cls} strokeWidth={1.5 * stroke} strokeDasharray={e.construction ? `${6 * stroke} ${3 * stroke}` : undefined} />)
    } else if (e.kind === 'rectangle' || e.kind === 'polyline') {
      const ids = e.kind === 'rectangle' ? e.corners : e.points
      const pts = ids.map(pt).filter((p): p is NonNullable<typeof p> => p !== undefined)
      out.push(<polygon key={e.id} points={pts.map((p) => `${p.u},${-p.v}`).join(' ')} className={`fill-none ${cls}`} strokeWidth={1.5 * stroke} />)
    } else if (e.kind === 'circle') {
      const c = pt(e.center)
      if (!c) continue
      try {
        const r = resolveDim(sized, {}, e.radius)
        if (r > 0) out.push(<circle key={e.id} cx={c.u} cy={-c.v} r={r} fill="none" className={cls} strokeWidth={1.5 * stroke} />)
      } catch {
        // The status line reports an incomplete radius while a formula is edited.
      }
    } else if (e.kind === 'arc') {
      const c = pt(e.center)
      const s = pt(e.start)
      const t = pt(e.end)
      if (c && s && t) {
        const r = Math.hypot(s.u - c.u, s.v - c.v)
        out.push(<path key={e.id} d={`M ${s.u} ${-s.v} A ${r} ${r} 0 0 0 ${t.u} ${-t.v}`} className={`fill-none ${cls}`} strokeWidth={1.5 * stroke} />)
      }
    }
  }
  for (const p of rs.solution.points.values()) out.push(<circle key={`pt-${p.u}-${p.v}-${out.length}`} cx={p.u} cy={-p.v} r={2.5 * stroke} className={active ? 'fill-blue-500' : 'fill-accent-600'} />)
  return <g data-testid={`sketch-${rs.sketch.id}`}>{out}</g>
}
