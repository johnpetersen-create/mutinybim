'use client'

import { localShortcut, pickerOwnsKey } from '../escape-step'
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { ArrowUpFromLine, Check, Link2, PenLine, Redo2, RotateCw, Undo2 } from 'lucide-react'
import {
  PART_GEOMETRY_LIMIT, boxOf, localBounds, parseLengthText, resolveConnectors, resolveDim, resolveGeometry,
  type PartPrimitive, type PartTypeDefinition as Definition, type Vec2,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { snapCatalogAxis } from './catalog-snap'
import { extrusion, outlineError, presetPoints, profileTemplates, resizeOutline, round, type Template } from './profile-tool'
import { shifted } from './catalog-resize'
import { PartPreview } from './PartPreview'

type Props = { index?: number; def: Definition; snapMm: number; onAdd: (solid: PartPrimitive) => void; onClose: () => void }
type Outline = { points: Vec2[]; closed: boolean }
type Draft = Outline & { height: number; link: string; z: number }
type Drag = { id: number; origin: Vec2; index: number }
type Cursor = { point: Vec2; labels: string[]; close: boolean }
const accent = 'var(--mutiny-selection)'
const line = 'var(--mutiny-text)'
const muted = 'var(--mutiny-muted)'
const panel = 'var(--mutiny-panel)'
const roundLabel = (n: number) => +n.toFixed(2) + ' mm'
const presets = Object.keys(profileTemplates) as Template[]
const empty = { points: [], closed: false }
const input = 'h-8 min-w-0 rounded-md px-2 text-xs md:text-xs tabular-nums'
const NONE = '__none__'

function sceneFor(def: Definition) {
  const body = resolveGeometry(def)
  const { min, max } = localBounds(body)
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2
  const width = Math.max(1, max[0] - min[0]), height = Math.max(1, max[1] - min[1])
  const solids = body.map(solid => ({ ...localBounds([solid]), solid })).sort((a,b) => a.max[2] - b.max[2])
  return { solids, ports: resolveConnectors(def), min, max, cx, cy, width, height }
}

type Scene = ReturnType<typeof sceneFor>

function ProfilePlan({ scene, draft, snapMm, edit, focusSize }: {
  scene: Scene; draft: Draft; snapMm: number; edit: (patch: Partial<Draft>) => void; focusSize: (axis: 'x' | 'y') => void
}) {
  const grid = useId()
  const svg = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ width: 680, height: 460 })
  const [cursor, setCursor] = useState<Cursor | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [preview, setPreview] = useState<Vec2[] | null>(null)
  useEffect(() => {
    if (!svg.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width && entry.contentRect.height) setSize(entry.contentRect)
    })
    observer.observe(svg.current)
    return () => observer.disconnect()
  }, [])
  const { width, height } = size
  const { closed } = draft
  const points = preview ?? draft.points
  const first = points[0], last = points.at(-1)
  const bounds = boxOf(points)
  const fit = boxOf(draft.points)
  // Frame the committed profile. Do not change scale while dragging a corner.
  const spanX = closed ? 2 * Math.max(scene.cx - fit.minX, fit.maxX - scene.cx) : 0
  const spanY = closed ? 2 * Math.max(scene.cy - fit.minY, fit.maxY - scene.cy) : 0
  const scale = Math.min(width * 0.78 / Math.max(spanX, scene.width), height * 0.76 / Math.max(spanY, scene.height))
  const x = (n: number) => width / 2 + (n - scene.cx) * scale
  const y = (n: number) => height / 2 - (n - scene.cy) * scale
  const path = (ps: readonly Vec2[]) => ps.map(p => x(p.x) + ',' + y(p.y)).join(' ')
  const pitch = snapMm * scale
  const gridStep = pitch > 0 ? pitch * Math.max(1, Math.ceil(13 / pitch)) : 0
  const error = closed && outlineError(points)
  const ink = error ? 'var(--destructive)' : accent
  function locate(e: MouseEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: scene.cx + (e.clientX - r.left - width / 2) / scale, y: scene.cy + (height / 2 - e.clientY + r.top) / scale }
  }
  function position(raw: Vec2, e: MouseEvent<SVGSVGElement>): Cursor {
    if (!drag && !closed && first && points.length > 2 && Math.hypot(raw.x - first.x, raw.y - first.y) * scale < 12) {
      return { point: first, labels: ['Close outline'], close: true }
    }
    const spacing = e.altKey ? 0 : snapMm
    const labels: string[] = []
    const align = (axis: 0 | 1, key: 'x' | 'y') => {
      const value = raw[key]
      if (spacing && drag?.index !== -1) {
        const near = draft.points.find((p,i) => i !== drag?.index && Math.abs(p[key] - value) * scale < 5)
        if (near) {
          labels.push('Aligned')
          return near[key]
        }
      }
      const hit = snapCatalogAxis(scene, null, axis, 0, value, scale, spacing)
      if (hit.guide) labels.push(hit.guide.label)
      return hit.by
    }
    const point = { x: align(0, 'x'), y: align(1, 'y') }
    if (e.shiftKey && !drag && last) {
      const lock = Math.abs(raw.x - last.x) > Math.abs(raw.y - last.y) ? 'y' : 'x'
      point[lock] = last[lock]
      labels.push('Straight')
    }
    return { point, labels: [...new Set(labels)], close: false }
  }
  function start(e: PointerEvent, index: number) {
    if (e.button !== 0 || !svg.current) return
    const r = svg.current.getBoundingClientRect()
    svg.current.setPointerCapture?.(e.pointerId)
    setDrag({ id: e.pointerId, index, origin: {
      x: scene.cx + (e.clientX - r.left - width / 2) / scale,
      y: scene.cy + (height / 2 - e.clientY + r.top) / scale,
    } })
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (!drag) {
      if (!closed) setCursor(position(locate(e), e))
      return
    }
    if (drag.id !== e.pointerId) return
    const raw = locate(e)
    if (drag.index >= 0) {
      const hit = position(raw, e)
      setCursor(hit)
      setPreview(draft.points.map((p, i) => i === drag.index ? hit.point : p))
    } else {
      const hit = position({ x: fit.minX + raw.x - drag.origin.x, y: fit.minY + raw.y - drag.origin.y }, e)
      setCursor(hit)
      setPreview(draft.points.map(p => ({ x: round(p.x + hit.point.x - fit.minX), y: round(p.y + hit.point.y - fit.minY) })))
    }
  }
  const cancel = () => { setDrag(null); setPreview(null); setCursor(null) }
  function place(e: MouseEvent<SVGSVGElement>) {
    if (closed) return
    const { point, close } = position(locate(e), e)
    if (close) edit({ closed: true })
    else if (points.length < 64 && (!last || last.x !== point.x || last.y !== point.y)) edit({ points: [...points, point] })
    setCursor(null)
  }
  function dimension(axis: 'x' | 'y', tx: number, ty: number, value: number) {
    const title = 'Change outline ' + (axis === 'x' ? 'length' : 'width')
    return <foreignObject x={Math.max(0, Math.min(width - 100, tx - 50))} y={Math.max(0, Math.min(height - 26, ty - 13))} width={100} height={26}>
      <Button size="xs" type="button" variant="outline" aria-label={title} title={title} onClick={() => focusSize(axis)}
        className="w-full cursor-pointer border-(--mutiny-selection) bg-background font-mono">{roundLabel(value)}</Button>
    </foreignObject>
  }
  return <svg ref={svg} data-testid="profile-plan" aria-label="Draw extrusion outline in plan" viewBox={`0 0 ${width} ${height}`}
    className={'block size-full touch-none select-none ' + (closed ? '' : 'cursor-crosshair')}
    onPointerMove={move} onPointerCancel={cancel} onPointerLeave={() => { if (!drag) setCursor(null) }}
    onPointerUp={e => {
      if (!drag || drag.id !== e.pointerId) return
      if (preview) edit({ points: preview })
      cancel()
    }} onClick={place}>
    {gridStep > 0 && <>
      <defs><pattern id={grid} x={x(0)} y={y(0)} width={gridStep} height={gridStep} patternUnits="userSpaceOnUse">
        <circle cx={1} cy={1} r={0.95} fill={muted} opacity={0.48} />
      </pattern></defs>
      <rect width="100%" height="100%" fill={`url(#${grid})`} />
    </>}
    <path d={`M0 ${y(0)}H${width} M${x(0)} 0V${height}`} stroke={muted} strokeDasharray="6 5" opacity={0.5} />
    <g fill={muted} stroke={muted} fillOpacity={0.075} strokeOpacity={0.6} pointerEvents="none">
      {scene.solids.map(({ solid, min, max }, i) => solid.kind === 'extrusion'
        ? <polygon key={i} points={path(solid.profile)} />
        : solid.kind === 'cylinder' && solid.axis === 'z'
          ? <circle key={i} cx={x(solid.center[0])} cy={y(solid.center[1])} r={solid.radius * scale} />
          : <rect key={i} x={x(min[0])} y={y(max[1])} width={(max[0] - min[0]) * scale} height={(max[1] - min[1]) * scale} />)}
      {scene.ports.map(port => <circle key={port.id} cx={x(port.position[0])} cy={y(port.position[1])} r={3.5} />)}
    </g>
    {closed ? <polygon points={path(points)} fill={ink} fillOpacity={0.2} stroke={ink} strokeWidth={2.5}
      className="cursor-move" data-testid="profile-body" onPointerDown={e => start(e, -1)} />
      : <polyline points={path(points)} stroke={accent} strokeWidth={2.5} fill="none" />}
    {cursor && (!closed || drag) && <g pointerEvents="none">
      {!!cursor.labels.length && <path d={`M0 ${y(cursor.point.y)}H${width} M${x(cursor.point.x)} 0V${height}`} stroke={ink} strokeDasharray="4 4" opacity={0.8} />}
      {!closed && last && <polyline points={path([last, cursor.point])} fill="none" stroke={accent} strokeWidth={2} strokeDasharray="5 4" />}
      <circle cx={x(cursor.point.x)} cy={y(cursor.point.y)} r={cursor.close ? 10 : 3.5} fill={ink} opacity={0.7} />
      <text x={Math.max(85, Math.min(width - 85, x(cursor.point.x)))} y={Math.max(20, y(cursor.point.y) - 18)}
        fill={line} stroke={panel} strokeWidth={5} paintOrder="stroke" fontSize={12} textAnchor="middle">
        {cursor.close ? 'Close outline' : [!closed && last && roundLabel(Math.hypot(cursor.point.x - last.x, cursor.point.y - last.y)), ...cursor.labels].filter(Boolean).join(' · ')}
      </text>
    </g>}
    {points.map((p,i) => <g key={i} transform={`translate(${x(p.x)} ${y(p.y)})`} data-testid={'profile-corner-' + i}
      className={closed ? 'cursor-grab active:cursor-grabbing' : i === 0 && points.length > 2 ? 'cursor-pointer' : ''}
      onPointerDown={closed ? e => start(e, i) : undefined}>
      <circle r={11} fill="transparent" />
      <circle r={!closed && !i ? 6 : 5} stroke={ink} fill={panel} strokeWidth={3} />
    </g>)}
    {closed && !drag && <>
      {dimension('x', (x(bounds.minX) + x(bounds.maxX)) / 2, y(bounds.maxY) - 25, bounds.maxX - bounds.minX)}
      {dimension('y', x(bounds.minX) - 63, (y(bounds.minY) + y(bounds.maxY)) / 2, bounds.maxY - bounds.minY)}
    </>}
  </svg>
}

function draftAt(stack: readonly Draft[], step: number): Draft {
  const draft = stack[step]
  if (!draft) throw new Error('This step is no longer in the outline history.')
  return draft
}

export function ProfileTool({ index, def, snapMm, onAdd, onClose }: Props) {
  const scene = useMemo(() => sceneFor(def), [def])
  const original = index == null ? undefined : def.geometry[index]
  const source = original?.kind === 'extrusion' ? original : null
  const [stack, setStack] = useState<Draft[]>(() => {
    if (source) {
      const h = source.height
      const link = typeof h === 'object' && 'param' in h && !h.add && (h.scale ?? 1) === 1 &&
        def.typeParams.some(p => p.name === h.param && p.kind === 'length' && !p.formula) ? h.param : ''
      return [{
        points: source.profile.map(([x,y]) => ({x:resolveDim(def,{},x),y:resolveDim(def,{},y)})),
        closed:true,z:resolveDim(def,{},source.z),height:resolveDim(def,{},h),link,
      }]
    }
    return [{...empty,height:Math.max(1,Math.round(Math.min(scene.width,scene.height)/4)),link:'',z:scene.max[2]}]
  })
  const [initial] = useState(draftAt(stack, 0))
  const [step, setStep] = useState(0)
  const [angle, setAngle] = useState(0)
  const [message, setMessage] = useState('')
  const xSize = useRef<HTMLInputElement>(null), ySize = useRef<HTMLInputElement>(null)
  const draft = draftAt(stack, step)
  const { points, closed, z, height, link } = draft
  const bounds = boxOf(points)
  const problem = outlineError(points)
  const lengths = def.typeParams.filter(p => p.kind === 'length' && !p.formula && resolveDim(def, {}, { param: p.name }) > 0)
  const change = (patch: Partial<Draft>) => {
    const past = stack.slice(Math.max(0, step - 99), step + 1)
    setStack([...past, { ...draft, ...patch }])
    setStep(past.length)
    setMessage('')
  }
  const go = (next: number) => { setStep(Math.min(stack.length - 1, Math.max(0, next))); setMessage('') }
  const solid = useMemo((): PartPrimitive | null => {
    if (problem) return null
    if (!source) return extrusion(points,z,height,link)
    const before = initial
    // Keep the original drivers when moving vertices or adjusting the base.
    return {
      ...source, z:shifted(source.z,z-before.z),
      height:link ? {param:link} : before.link ? height : shifted(source.height,height-before.height),
      profile:points.map(({x,y},i) => {
        const previous = before.points[i], pair = source.profile[i]
        if (!previous || !pair || before.points.length !== points.length) return [x,y]
        return [shifted(pair[0],x-previous.x),shifted(pair[1],y-previous.y)]
      }),
    }
  }, [points,z,height,link,problem,source,initial])
  const view = useMemo(() => {
    if (!solid) return def
    const geometry = def.geometry.slice()
    geometry[index ?? geometry.length] = solid
    return {...def,geometry}
  }, [solid,def,index])
  const ready = !!solid && !message && (index != null || def.geometry.length < PART_GEOMETRY_LIMIT)
  const add = () => { if (ready && solid) onAdd(solid) }
  useEffect(() => {
    // The parent pauses part-level undo while the profile is being drawn.
    // A canvas click can leave the keyboard on the document body.
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || pickerOwnsKey(e.target) || (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable="true"]'))) return
      const key = e.key.toLowerCase()
      if ((e.metaKey || e.ctrlKey) && (key === 'z' || key === 'y')) {
        e.preventDefault()
        e.stopPropagation()
        go(step + (key === 'y' || e.shiftKey ? 1 : -1))
      } else if (key === 'escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  })
  const preset = (key: Template) => {
    const width = scene.width * 0.58, height = scene.height * 0.58
    change({ points: presetPoints(key, { x: scene.cx, y: scene.cy }, width, height), closed: true })
  }
  function amount(label: string, value: number, apply: (n: number) => void, axis?: 'x' | 'y', disabled = false) {
    return <label className="flex min-w-0 flex-1 flex-col gap-1 text-muted-foreground">
      {label}
      <Input key={value} ref={axis === 'x' ? xSize : axis === 'y' ? ySize : undefined} className={input + ' w-full disabled:opacity-60'}
        aria-label={'Extrusion ' + label.toLowerCase()} disabled={disabled} defaultValue={round(value)}
        onFocus={e => e.target.select()} onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = String(round(value)); e.currentTarget.blur() }
        }} onBlur={e => {
          const next = parseLengthText(e.target.value, 'metric')
          if (next == null || !Number.isFinite(next) || (label !== 'Base' && next <= 0)) {
            setMessage(label === 'Base' ? 'Enter a distance for the base.' : 'Enter a size greater than zero.')
            e.target.value = String(round(value))
            return
          }
          setMessage('')
          if (Math.abs(next - value) > 0.00001) apply(next)
        }} />
    </label>
  }
  const hint = closed ? 'Drag the shape to move it or drag a corner to reshape it.'
    : points.length < 3 ? 'Click to draw an outline, or choose a shape above.'
      : points.length === 64 ? '64 corners reached. Close the outline or undo a corner.'
        : 'Click the first point to close, or keep drawing.'
  return <section className="flex size-full min-h-0 flex-col bg-(--mutiny-panel) text-xs" aria-label="Draw an extrusion" onKeyDown={e => {
    if (e.key === 'Escape' && localShortcut(e)) { e.stopPropagation(); onClose() }
  }}>
    <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b bg-background px-3 py-2">
      <Button type="button" variant="ghost" size="sm" aria-pressed={!closed} className="aria-pressed:bg-(--mutiny-accent-subtle)"
        onClick={() => change(empty)} title="Start a new outline"><PenLine />Draw</Button>
      {presets.map(key => <Button key={key} type="button" variant="ghost" size="sm" onClick={() => preset(key)}>
        <svg viewBox="-0.1 -0.1 1.2 1.2" aria-hidden="true">
          <polygon points={profileTemplates[key].map(p => p.join(',')).join(' ')} stroke="currentColor" fill="none" strokeWidth={0.1} />
        </svg>{key}
      </Button>)}
      <Button type="button" className="ml-auto" variant="ghost" size="icon-sm" aria-label="Undo profile edit" title="Undo profile edit" disabled={!step} onClick={() => go(step-1)}><Undo2 /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Redo profile edit" title="Redo profile edit" disabled={step === stack.length-1} onClick={() => go(step+1)}><Redo2 /></Button>
    </div>
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1">
          <ProfilePlan scene={scene} draft={draft} snapMm={snapMm} edit={change} focusSize={axis => (axis === 'x' ? xSize : ySize).current?.focus()} />
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-2 text-muted-foreground">
          <span>{hint}</span>
          <span className="hidden whitespace-nowrap lg:inline">Shift for straight lines · Alt for free movement</span>
        </div>
      </div>
      <aside className="flex max-h-[46%] min-h-0 shrink-0 flex-col border-t bg-background md:max-h-none md:w-72 md:border-t-0 md:border-l">
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          <div className="flex items-center gap-2">
            <ArrowUpFromLine className="size-4" /><h3 className="flex-1 text-sm font-semibold">Extrude upward</h3>
            <Button type="button" size="icon-xs" variant="ghost" aria-label="Rotate preview" onClick={() => setAngle((angle + 1) % 4)}><RotateCw /></Button>
          </div>
          <PartPreview definition={view} angle={angle} selectedSolid={solid ? index ?? def.geometry.length : undefined} className="hidden aspect-[1.5] w-full border md:flex" />
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between font-medium">Outline<span className="font-normal text-muted-foreground">{points.length} corners</span></div>
            {solid && <div className="flex gap-2">
              {amount('Length', bounds.maxX - bounds.minX, n => change({ points: resizeOutline(points, 'x', n), closed: true }), 'x')}
              {amount('Width', bounds.maxY - bounds.minY, n => change({ points: resizeOutline(points, 'y', n), closed: true }), 'y')}
            </div>}
            {!closed && points.length > 2 && <Button type="button" size="sm" variant="outline" className="w-full" disabled={!!problem}
              onClick={() => change({ closed: true })}>Close outline</Button>}
          </div>
          <div className="flex flex-col gap-2 border-t pt-3">
            <div className="flex items-center justify-between font-medium">Dimensions<span className="font-normal text-muted-foreground">mm</span></div>
            <div className="flex gap-2">
              {amount('Base', z, n => change({ z: n }))}
              {amount('Height', height, n => change({ height: n }), undefined, !!link)}
            </div>
            <div className="flex items-center gap-1.5">
              <Button type="button" variant="outline" size="xs" onClick={() => change({ z: scene.max[2] })}>On top</Button>
              <Button type="button" variant="outline" size="xs" onClick={() => change({ z: scene.min[2] })}>At bottom</Button>
            </div>
            {lengths.length > 0 && <label className="flex flex-col gap-1.5 pt-2">
              <span className="flex items-center gap-1.5"><Link2 className="size-3.5" />Link height</span>
              <Select value={link || NONE} onValueChange={v => {
                const param = v === NONE ? '' : v
                change({ link: param, height: param ? resolveDim(def, {}, { param }) : height })
              }}>
                <SelectTrigger size="sm" aria-label="Link height" className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Fixed height</SelectItem>
                  {lengths.map(p => <SelectItem key={p.name} value={p.name}>{p.label} · {roundLabel(resolveDim(def, {}, { param: p.name }))}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>}
          </div>
          {(message || (points.length >= 3 && problem)) && <p role="alert" className="text-destructive">{message || problem}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2 border-t p-3">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="button" className="flex-1" disabled={!ready} onClick={add}><Check />{source ? 'Apply outline' : 'Add extrusion'}</Button>
        </div>
      </aside>
    </div>
  </section>
}
