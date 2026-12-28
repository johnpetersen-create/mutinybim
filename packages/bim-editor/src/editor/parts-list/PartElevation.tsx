'use client'

import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react'
import {
  localBounds, partMaterial, resolveConnectors, resolveGeometry,
  type Dim, type PartTypeDefinition as Definition,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { moveSolid } from './transform-solid'
import { measure } from './catalog-dimensions'
import { resizeCatalog, shifted } from './catalog-resize'
import { snapCatalogAxis } from './catalog-snap'

type Selection = { kind: 'port' | 'solid'; index: number }
type Position = [number, number, number]
type Patch = Partial<Definition>
type Axis = 0 | 1 | 2
type Side = -1 | 0 | 1
type Handle = readonly [Side, Side]
type Guide = { axis: Axis; at: number; label: string }
type Motion = { delta: Position; guides: Guide[]; free?: boolean }
const still: Motion = { delta: [0, 0, 0], guides: [] }
const handles: readonly Handle[] = [[-1, 1], [0, 1], [1, 1], [-1, 0], [1, 0], [-1, -1], [0, -1], [1, -1]]
// Same bases as partViewProjector. The right elevation looks from negative Y.
const axes = { plan: [0, 1, 2], front: [1, 2, 0], side: [0, 2, 1] } as const
interface Props {
  def: Definition
  view: keyof typeof axes
  selection: Selection | null
  onDimension?: (axis: Axis) => void
  snapMm?: number
  onSelect: (kind: Selection['kind'], index: number) => void
  update: (patch: Patch) => void
  onAdd: (item: string, position: Position) => void
}

const round = (v: number) => +v.toFixed(3)
const axisName = ['x', 'y', 'z'] as const

function translate(point: [Dim, Dim, Dim], delta: Position): [Dim, Dim, Dim] {
  return [shifted(point[0], delta[0]), shifted(point[1], delta[1]), shifted(point[2], delta[2])]
}

function movePort(def: Definition, index: number, delta: Position): Patch {
  const connectors = def.connectors.slice()
  const c = connectors[index]
  if (!c) throw new Error('This connection is no longer in the part.')
  connectors[index] = { ...c, position: translate(c.position, delta) }
  return { connectors }
}

function change(def: Definition, gesture: Gesture, delta: Position): Patch {
  const { target, handle, view } = gesture
  const { index } = target
  if (target.kind === 'port') return movePort(def, index, delta)
  const g = def.geometry[index]
  if (!g) throw new Error('This solid is no longer in the part.')
  if (handle) {
    const [u, v, depth] = axes[view]
    const [horizontal, vertical] = handle
    // A circle and two edges driven by the same length have one degree
    // of freedom. Applying both changes would resize the shape twice.
    const link = horizontal && vertical ? measure(def, index, u).linked : null
    const single = (g.kind === 'cylinder' && g.axis === axisName[depth]) || (link && link === measure(def, index, v).linked)
    if (horizontal && vertical && single) {
      const alongU = Math.abs(delta[u]) >= Math.abs(delta[v])
      const patch = alongU
        ? resizeCatalog(def, index, u, horizontal, delta[u] * horizontal)
        : resizeCatalog(def, index, v, vertical, delta[v] * vertical)
      const cylinder = patch.geometry?.[index]
      if (cylinder?.kind === 'cylinder') {
        // A free circular profile stays tangent to both stationary edges.
        const axis = alongU ? v : u
        const diameter = measure(def, index, axis).mm
        const growth = measure({ ...def, ...patch }, index, axis).mm - diameter
        cylinder.center[axis] = shifted(cylinder.center[axis], growth * (alongU ? vertical : horizontal) / 2)
      }
      return patch
    }
    const first = horizontal ? resizeCatalog(def, index, u, horizontal, delta[u] * horizontal) : {}
    if (!vertical) return first
    const second = resizeCatalog({ ...def, ...first }, index, v, vertical, delta[v] * vertical)
    return { ...first, ...second }
  }
  return moveSolid(def, index, delta)
}

type Dot = { x: number; y: number }

// Opposite surfaces often have ports with identical projected positions.
// Keep each hit target separate, with a leader to its exact model position.
function portTargets(points: Dot[], width: number, height: number) {
  const placed: Dot[] = []
  for (const point of points) {
    let next = point
    const clear = (p: Dot) => placed.every(d => Math.hypot(d.x - p.x, d.y - p.y) >= 28)
    if (!clear(point)) {
      for (let i = 0; i < 48; i++) {
        const r = 31 * (1 + Math.floor(i / 8))
        const angle = i * Math.PI / 4
        const p = { x: point.x + r * Math.cos(angle), y: point.y + r * Math.sin(angle) }
        if (p.x < 15 || p.y < 15 || p.x > width - 15 || p.y > height - 15 || !clear(p)) continue
        next = p
        break
      }
    }
    placed.push(next)
  }
  return placed
}

type OffsetLines = { left: number; bottom: number; top: number; lx: number; ty: number; px: number; py: number }
function PortGuides({ left, bottom, top, lx, ty, px, py }: OffsetLines) {
  return (
    <g pointerEvents="none" fill="none" stroke="var(--mutiny-selection)" strokeWidth={1.5}>
      <path d={`M${left} ${ty - 6}V${top} M${px} ${ty - 6}V${py}H${lx - 6} M${lx - 6} ${bottom}H${left}`} strokeDasharray="4 3" />
      <path d={`M${left} ${ty}H${px} M${lx} ${py}V${bottom}`} />
    </g>
  )
}

function PortOffsets({ width, height, left, bottom, top, lx, ty, px, py, du, dv, apply }: OffsetLines & {
  width: number; height: number; du: number; dv: number
  apply: (fromLeft: boolean, mm: number) => void
}) {
  const [edit, setEdit] = useState<'left' | 'bottom' | null>(null)
  const marker = (fromLeft: boolean) => {
    const label = fromLeft ? 'Left' : 'Bottom'
    const value = round(fromLeft ? du : dv)
    const cx = fromLeft ? Math.min(width - 64, Math.max(left + 24, (left + px) / 2, 64)) : lx
    const cy = fromLeft ? ty : Math.min(height - 64, Math.max(top + 40, (bottom + py) / 2, 64))
    return <g transform={`translate(${cx} ${cy}) rotate(${fromLeft ? 0 : -90})`}>
      <foreignObject x={-61} y={-13} width={122} height={26}>
        <Button size="xs" variant="outline" type="button" className="h-full w-full cursor-pointer gap-1.5 border-(--mutiny-selection) bg-(--mutiny-panel) px-0 tabular-nums"
          aria-label={'Distance from ' + label.toLowerCase() + ' edge, ' + value + ' mm'}
          title={'Edit distance from the ' + label.toLowerCase() + ' edge'}
          onClick={() => setEdit(fromLeft ? 'left' : 'bottom')}>
          <span className="text-muted-foreground">{label}</span>{value} mm
        </Button>
      </foreignObject>
    </g>
  }
  return <>
    {marker(true)}
    {marker(false)}
    {edit && <foreignObject x={Math.max(0, width / 2 - 130)} y={Math.max(4, height / 2 - 42)} width={Math.min(260, width)} height={92}>
      <form key={edit} className="space-y-1.5 rounded-lg border bg-background p-3 text-xs shadow-md" onSubmit={e => {
        e.preventDefault()
        const value = Number(new FormData(e.currentTarget).get('mm'))
        if (!Number.isFinite(value)) return
        apply(edit === 'left', value)
        setEdit(null)
      }} onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Escape') setEdit(null)
      }}>
        <strong>Distance from {edit} edge (mm)</strong>
        <div className="flex items-center gap-1">
          <Input type="number" step="any" name="mm" autoFocus required aria-label="Distance in millimetres"
            defaultValue={round(edit === 'left' ? du : dv)} onFocus={e => e.currentTarget.select()} />
          <Button size="sm" type="submit">Apply</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setEdit(null)}>Cancel</Button>
        </div>
      </form>
    </foreignObject>}
  </>
}

function resolve(def: Definition) {
  try {
    const body = resolveGeometry(def)
    const ports = resolveConnectors(def)
    const { min, max } = localBounds(body)
    if (![...min, ...max, ...ports.flatMap(c => c.position)].every(Number.isFinite)) return null
    return { min, max, ports, solids: body.map((g, index) => ({ ...localBounds([g]), index, g })) }
  } catch {
    // The inspector may temporarily hold an incomplete expression.
    return null
  }
}

interface Gesture {
  target: Selection
  handle?: Handle
  x: number
  y: number
  id: number
  start: Definition
  view: Props['view']
}

export function PartElevation({ def, view, selection, onSelect, update, onAdd, onDimension, snapMm }: Props) {
  const grid = useId()
  const svg = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ width: 640, height: 440 })
  const [gesture, setGesture] = useState<Gesture | null>(null)
  const [preview, setPreview] = useState<Motion>(still)
  const [hotPort, setHotPort] = useState<number | null>(null)
  const [hover, setHover] = useState<Motion | null>(null)
  const { delta } = preview
  const [camera, setCamera] = useState<{ view: Props['view']; u: number; v: number; w: number; h: number } | null>(null)
  useEffect(() => {
    if (!svg.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width && entry.contentRect.height) setSize(entry.contentRect)
    })
    observer.observe(svg.current)
    return () => observer.disconnect()
  }, [])
  const [u, v, depth] = axes[view]
  const active = gesture?.start === def && gesture.view === view ? gesture : null
  const scene = useMemo(() => resolve(def), [def])
  if (!scene) return <p className="m-auto text-sm text-muted-foreground">Check the dimensions to restore this view.</p>
  // Fit the original part until release, so the moving target cannot change the drag scale.
  const lo = (i: Axis) => Math.min(scene.min[i], ...scene.ports.map(c => c.position[i]))
  const hi = (i: Axis) => Math.max(scene.max[i], ...scene.ports.map(c => c.position[i]))
  const { width, height } = size
  // Keep small moves visible even on single-body parts. Refit if a new size leaves the frame.
  const fit = { view, u: (hi(u) + lo(u)) / 2, v: (hi(v) + lo(v)) / 2, w: Math.max(1, hi(u) - lo(u)), h: Math.max(1, hi(v) - lo(v)) }
  const frame = camera?.view === view && Math.abs(camera.u - fit.u) + fit.w / 2 <= camera.w * 0.61
    && Math.abs(camera.v - fit.v) + fit.h / 2 <= camera.h * 0.61 ? camera : fit
  const scale = Math.min(
    Math.max(width * 0.40, Math.min(width * 0.73, width - 116)) / frame.w,
    Math.max(height * 0.40, Math.min(height * 0.70, height - 116)) / frame.h,
  )
  const ox = width / 2 - scale * frame.u
  const oy = height / 2 + scale * frame.v
  const x = (mm: number) => ox + mm * scale
  const y = (mm: number) => oy - mm * scale
  const picture = active && delta.some(Boolean)
    ? resolve({ ...def, ...change(def, active, delta) }) ?? scene : scene
  const near = view === 'side' ? 'min' : 'max'
  const sign = view === 'side' ? -1 : 1
  const solids = [...picture.solids].sort((a, b) => sign * (a[near][depth] - b[near][depth]))
  const selected = selection?.kind === 'solid' ? picture.solids[selection.index] : null
  const selectedPort = selection?.kind === 'port' ? picture.ports[selection.index] : null
  const dim = selected ?? picture
  const left = x(dim.min[u]), right = x(dim.max[u]), top = y(dim.max[v]), bottom = y(dim.min[v])
  const offsets = selectedPort && {
    left, bottom, top, lx: Math.max(16, left - 36), ty: Math.max(16, top - 36),
    px: x(selectedPort.position[u]), py: y(selectedPort.position[v]),
  }
  const step = 10 ** Math.floor(Math.log10(44 / scale))
  const spacing = snapMm ?? (step * scale < 12 ? step * 5 : step)
  // Keep the dot pattern legible when a small snap interval is selected.
  const pitch = spacing > 0 ? spacing * Math.max(1, Math.ceil(12 / (spacing * scale))) : step
  const paddingX = Math.max(0, (48 - (right - left)) / 2)
  const paddingY = Math.max(0, (48 - (bottom - top)) / 2)
  function start(e: PointerEvent, target: Selection, handle?: Handle) {
    if (e.button !== 0 || e.isPrimary === false) return
    e.preventDefault()
    e.stopPropagation()
    svg.current?.setPointerCapture?.(e.pointerId)
    setHotPort(null)
    if (target.kind === 'port') (e.currentTarget as SVGGElement).focus({ preventScroll: true })
    setGesture({ target, x: e.clientX, y: e.clientY, id: e.pointerId, start: def, handle, view })
    setPreview(still)
    onSelect(target.kind, target.index)
  }
  const adjusted = (dx: number, dy: number, bypass: boolean, drag?: Gesture): Motion => {
    const move: Position = [0, 0, 0]
    const guides: Guide[] = []
    const align = (axis: Axis, amount: number, side: Side) => {
      if ((drag?.handle && !side) || (drag && Math.abs(amount) * scale < 2)) return
      const snap = snapCatalogAxis(scene, drag?.target ?? null, axis, side, amount, scale, bypass ? 0 : spacing)
      move[axis] = snap.by
      if (snap.guide) guides.push({ axis, ...snap.guide })
    }
    align(u, dx, drag?.handle?.[0] ?? 0)
    align(v, dy, drag?.handle?.[1] ?? 0)
    return { delta: move, guides, free: bypass || spacing === 0 }
  }
  function motion(e: PointerEvent, g: Gesture) {
    if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 3) return still
    let dx = (e.clientX - g.x) / scale, dy = (g.y - e.clientY) / scale
    if (g.target.kind === 'port' && e.shiftKey) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0
      else dx = 0
    }
    return adjusted(dx, dy, e.altKey, g)
  }
  const location = (e: React.DragEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const result = adjusted((e.clientX - rect.left - ox) / scale, (oy - e.clientY + rect.top) / scale, e.altKey)
    const hit = (e.target as Element).closest('[data-solid]')
    const surface = hit && picture.solids[Number(hit.getAttribute('data-solid'))]
    result.delta[depth] = (surface || picture)[near][depth]
    return result
  }
  const line = 'var(--mutiny-text)', accent = 'var(--mutiny-selection)', panel = 'var(--mutiny-panel)'
  const muted = 'var(--mutiny-muted)'
  const label = (i: Axis) => round(dim.max[i] - dim.min[i]) + ' mm'
  const dots = portTargets(scene.ports.map(p => ({ x: x(p.position[u]), y: y(p.position[v]) })), width, height)
  const markers = picture.ports.map((p,i) => {
    const tx = x(p.position[u]), ty = y(p.position[v])
    const dot = dots[i], home = scene.ports[i]
    if (!dot || !home) throw new Error('A connection was added while another was moving.')
    const dx = dot.x - x(home.position[u])
    const dy = dot.y - y(home.position[v])
    return { tx, ty, x: tx + dx, y: ty + dy, leader: !!(dx || dy) }
  })
  const pointed = hotPort != null && !active ? hotPort : selection?.kind === 'port' ? selection.index : null
  const named = pointed == null ? null : picture.ports[pointed]
  const dot = pointed == null ? null : markers[pointed]
  const caption = named?.label || named?.id || ''
  const captionWidth = Math.min(width - 8, 250, 24 + caption.length * 7)
  const info = hover?.delta ?? selectedPort?.position ?? (active && !active.handle ? delta : null)
  // A constraint may move a different face than the pointer. Only show
  // alignment guides when the preview actually meets their target.
  const guides = hover?.guides ?? (active ? preview.guides.filter(({ axis, at }) => {
    if (!selected) return true
    return [selected.min[axis], selected.max[axis], (selected.max[axis] + selected.min[axis]) / 2]
      .some(value => Math.abs(value - at) * scale < 0.5)
  }) : [])
  const feedback = (hover ?? (active ? preview : null))?.free ? 'Free' : [...new Set(guides.map(g => g.label))].join(' · ')
  const hint = spacing > 0 ? 'Snap ' + round(spacing) + ' mm · Alt to move freely' : 'Snap off'
  const dimension = (axis: Axis, cx: number, cy: number, vertical: boolean) => {
    const text = label(axis)
    const buttonWidth = text.length * 8 + 18
    const limit = (n: number, total: number, half: number) => Math.max(half, Math.min(total - half, n))
    const tx = limit(cx, width, vertical ? 14 : buttonWidth / 2)
    const ty = limit(cy, height, vertical ? buttonWidth / 2 : 14)
    const title = 'Edit ' + axisName[axis].toUpperCase() + ' dimension'
    return <g transform={`translate(${tx} ${ty}) rotate(${vertical ? -90 : 0})`}>
      {selected && onDimension ?
        <foreignObject x={-buttonWidth / 2} y={-12} width={buttonWidth} height={24}>
          <Button size="xs" variant="outline" type="button" data-testid={'dimension-' + axisName[axis]}
            title={title} aria-label={title + ', ' + text} onClick={() => onDimension(axis)}
            className="w-full cursor-pointer border-(--mutiny-selection) bg-(--mutiny-panel) px-0 font-mono hover:bg-(--mutiny-accent-subtle)">
            {text}
          </Button>
        </foreignObject>
        : <text pointerEvents="none" y={4} fontSize={12} fill={line} textAnchor="middle" stroke={panel} strokeWidth={4} paintOrder="stroke">{text}</text>}
    </g>
  }
  return (
    <svg ref={svg} data-testid="part-elevation" aria-label={view + ' view of ' + def.typeName}
      className="block size-full touch-none select-none" viewBox={`0 0 ${width} ${height}`}
      onPointerMove={e => { if (active?.id === e.pointerId) setPreview(motion(e, active)) }}
      onPointerUp={e => {
        if (active?.id !== e.pointerId) return
        const move = motion(e, active).delta
        setGesture(null)
        if (active.handle && (!active.handle[0] || !active.handle[1]) && Math.hypot(e.clientX - active.x, e.clientY - active.y) < 3) {
          onDimension?.(active.handle[0] ? u : v)
        } else if (move.some(Boolean)) {
          setCamera(frame)
          const patch = change(def, active, move)
          if (patch.geometry || patch.connectors || (patch.typeValues && Object.entries(patch.typeValues).some(([k,v]) => def.typeValues[k] !== v))) {
            update(patch)
          }
        }
      }}
      onDoubleClick={() => setCamera(null)}
      onPointerCancel={() => setGesture(null)} onLostPointerCapture={() => setGesture(null)}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes('text/plain')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setHover(location(e))
      }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHover(null) }}
      onDrop={e => {
        setHover(null)
        const item = /^part:(box|cylinder|duct|pipe|electrical)$/.exec(e.dataTransfer.getData('text/plain'))?.[1]
        if (!item) return
        e.preventDefault()
        onAdd(item, location(e).delta)
      }}>
      <defs>
        <pattern id={grid} x={ox} y={oy} width={pitch * scale} height={pitch * scale} patternUnits="userSpaceOnUse">
          <circle cx={1} cy={1} r={0.9} fill={muted} opacity={0.4} />
        </pattern>
      </defs>
      {spacing > 0 && <rect width="100%" height="100%" fill={`url(#${grid})`} />}
      <path d={`M0 ${oy}H${width} M${ox} 0V${height}`} stroke={muted} strokeDasharray="5 6" opacity={0.36} />
      {solids.map(({ g, index, min, max }) => {
        const fill = partMaterial(def, g.material ?? String(def.typeValues.material_id ?? ''))?.color ?? muted
        const current = selected?.index === index
        return <g key={index} data-testid={'solid-' + index} data-solid={index}
          onPointerDown={e => start(e, { kind: 'solid', index })}
          className="cursor-move hover:brightness-110 hover:stroke-[var(--mutiny-selection)]"
          stroke={current ? accent : line} strokeWidth={current ? 2 : 1} fill={fill} fillOpacity={0.88}>
          <title>{g.kind} {index + 1} · Drag to move</title>
          {g.kind === 'cylinder' && g.axis === axisName[depth]
            ? <circle cx={x(g.center[u])} cy={y(g.center[v])} r={Math.max(0, g.radius * scale)} />
            : g.kind === 'extrusion' && view === 'plan'
              ? <polygon points={g.profile.map(p => x(p.x) + ',' + y(p.y)).join(' ')} />
              : <rect x={x(min[u])} y={y(max[v])} width={Math.max(0, (max[u] - min[u]) * scale)} height={Math.max(0, (max[v] - min[v]) * scale)} />}
        </g>
      })}
      <g pointerEvents="none">
        {!selectedPort && <path d={`M${left} ${top - paddingY - 10}v-15H${right}v15 M${left - paddingX - 10} ${top}h-15V${bottom}h15`} stroke={muted} fill="none" />}
        {selected && <rect x={left} y={top} width={right - left} height={bottom - top} stroke={accent} strokeWidth={2} strokeDasharray="5 3" fill={accent} fillOpacity={0.12} />}
      </g>
      {guides.map(({ axis, at }) => <path key={axis} data-testid={'snap-' + axisName[axis]} pointerEvents="none"
        d={axis === u ? `M${x(at)} 0V${height}` : `M0 ${y(at)}H${width}`} stroke={accent} strokeWidth={1.5} strokeDasharray="5 4" />)}
      {hover && <circle cx={x(hover.delta[u])} cy={y(hover.delta[v])} r={6} pointerEvents="none" stroke={accent} strokeWidth={2} fill={panel} />}
      {selected && handles.map(handle => {
        const [a,b] = handle
        let px = a === 0 ? (left + right) / 2 : a > 0 ? right + paddingX : left - paddingX
        let py = b === 0 ? (top + bottom) / 2 : b > 0 ? top - paddingY : bottom + paddingY
        // Keep a connection centered on a face reachable behind the grip.
        if (picture.ports.some(p => Math.hypot(x(p.position[u]) - px, y(p.position[v]) - py) < 18)) {
          px += 18 * a
          py -= 18 * b
        }
        const cursor = !a ? 'ns' : !b ? 'ew' : a === b ? 'nesw' : 'nwse'
        const name = [b > 0 ? 'top' : b < 0 ? 'bottom' : '', a > 0 ? 'right' : a < 0 ? 'left' : ''].filter(Boolean).join('-')
        const w = a ? 10 : 16, h = b ? 10 : 16
        const edit = (!a || !b) && onDimension ? () => onDimension(a ? u : v) : null
        return <g key={name} data-testid={name === 'top-right' ? 'resize-solid' : 'resize-solid-' + name}
          cursor={cursor + '-resize'} transform={`translate(${px} ${py})`}
          role={edit ? 'button' : undefined} aria-label={edit ? 'Resize ' + name + ' edge' : undefined} tabIndex={edit ? 0 : undefined}
          onKeyDown={e => {
            if (edit && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); edit() }
          }}
          onPointerDown={e => start(e, { kind: 'solid', index: selected.index }, handle)}>
          <title>Drag the {name} handle to resize{edit ? ' or click to enter a size' : ''}</title>
          <rect x={-11} y={-11} width={22} height={22} fill="transparent" />
          <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={a && b ? 2 : 4} strokeWidth={2}
            stroke={accent} fill={active?.handle === handle ? accent : panel} className="hover:fill-(--mutiny-accent-subtle)" />
        </g>
      })}
      {offsets && <PortGuides {...offsets} />}
      {markers.map(({ tx, ty, x: px, y: py, leader }, i) => leader &&
        <path key={i} d={`M${tx} ${ty}L${px} ${py}`} stroke={line} strokeWidth={1.5} pointerEvents="none" />)}
      {picture.ports.map((port, index) => {
        const marker = markers[index]
        if (!marker) return null
        const { x: px, y: py } = marker
        const current = selectedPort === port
        const focused = index === pointed
        return <g key={port.id} data-testid={'port-' + index} className="cursor-grab outline-none focus-visible:[&_circle]:stroke-(--mutiny-selection) active:cursor-grabbing"
          transform={`translate(${px} ${py})`} tabIndex={0} role="button" aria-pressed={current}
          aria-label={'Move ' + (port.label || port.id)}
          onPointerEnter={() => setHotPort(index)} onPointerLeave={() => setHotPort(null)}
          onFocus={() => setHotPort(index)} onBlur={() => setHotPort(null)}
          onKeyDown={e => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault()
              onSelect('port', index)
            } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault()
              e.stopPropagation()
              onSelect('port', index)
              const step = e.altKey ? 0.1 : e.shiftKey ? (spacing || 10) : 1
              const delta: Position = [0, 0, 0]
              delta[u] = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0
              delta[v] = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0
              update(movePort(def, index, delta))
            }
          }}
          onPointerDown={e => start(e, { kind: 'port', index })}>
          <circle r={14} fill="transparent" />
          <path d={`M0 0L${port.direction[u] * 19} ${-port.direction[v] * 19}`} stroke={line} strokeWidth={2} />
          {(focused || current) && <circle r={12} fill={panel} stroke={accent} strokeWidth={2} />}
          <circle r={current || focused ? 8 : 7} stroke={panel} strokeWidth={2} fill={current ? accent : line} />
          <circle r={2.5} fill={panel} />
        </g>
      })}
      {dot && named && <g pointerEvents="none"
        transform={`translate(${Math.min(width - captionWidth - 4, Math.max(4, selectedPort ? left - 14 : 0, dot.x - captionWidth / 2))} ${dot.y > Math.max(54, selectedPort ? top + 34 : 0) ? dot.y - 46 : dot.y + 20})`}>
        <rect width={captionWidth} height={24} rx={5} fill={line} />
        <text x={captionWidth / 2} y={16} textAnchor="middle" fontSize={12} fill={panel}>{caption.length > 32 ? caption.slice(0, 31) + '…' : caption}</text>
      </g>}
      {offsets && selectedPort && selection ? <PortOffsets key={view + selectedPort.id} width={width} height={height}
        {...offsets}
        du={selectedPort.position[u] - dim.min[u]} dv={selectedPort.position[v] - dim.min[v]}
        apply={(fromLeft, mm) => {
          const axis = fromLeft ? u : v
          const delta: Position = [0, 0, 0]
          delta[axis] = mm - (selectedPort.position[axis] - dim.min[axis])
          if (Math.abs(delta[axis]) > 0.0005) update(movePort(def, selection.index, delta))
        }} /> : <>
        {dimension(u, (left + right) / 2, top - paddingY - 40, false)}
        {dimension(v, left - paddingX - 40, (top + bottom) / 2, true)}
      </>}
      <text pointerEvents="none" x={width / 2} y={height - 12} textAnchor="middle" fontSize={12} fill={line} stroke={panel} paintOrder="stroke" strokeWidth={5}>
        {feedback && feedback + '  ·  '}
        {selectedPort && !active && width > 520 && 'Arrows 1 mm  ·  Alt + arrows 0.1 mm  ·  Shift-drag locks axis  ·  '}
        {info ? [u,v].map(i => axisName[i].toUpperCase() + ' ' + round(info[i]) + ' mm').join('  ·  ') : active ? label(u) + ' × ' + label(v) : hint}
      </text>
    </svg>
  )
}
