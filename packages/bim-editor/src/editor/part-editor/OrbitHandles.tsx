'use client'

import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { type Matrix4, Vector4 } from 'three'
import { MoveHorizontal } from 'lucide-react'
import { Button } from '../../ui/button'
import { DimensionButton } from './CanvasHandles'
import { measure, type DisplayUnit } from './canvas-snaps'
import { MM_PER_IN, type Draft } from './draft'
import { resizeHandles, resizeValue, type ResizeHandle } from './resize-handles'

export interface OrbitProjection {
  matrix: Matrix4
  width: number
  height: number
}
type Point = [number, number, number]
interface Props {
  projection: OrbitProjection
  draft: Draft
  selected?: string | null
  edit: (d: Draft) => void
  preview: (d: Draft | null) => boolean
  unit: DisplayUnit
  snapMm: number
}

const clamp = (v: number, length: number, pad: number) =>
  length < pad * 2 ? length / 2 : Math.max(pad, Math.min(v, length - pad))

/** A grip lives on its face. The label sits outside the projected outline
 * when there is room. A camera turn can swap the accessible end of a
 * symmetric dimension, but a fixed end can never become draggable. */
export function orbitGrips(handles: readonly ResizeHandle[], { matrix, width, height }: OrbitProjection) {
  const project = ([x, y, z]: Point) => {
    const p = new Vector4(x / 1000, z / 1000, -y / 1000, 1).applyMatrix4(matrix)
    return { x: width * (p.x / p.w + 1) / 2, y: height * (1 - p.y / p.w) / 2, z: p.z / p.w, w: p.w }
  }
  const occupied: { x: number; y: number }[] = []
  return handles.map(handle => {
    const { min, max } = handle
    const mid: Point = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
    const bounds = []
    for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
      bounds.push(project([x, y, z]))
    }
    function along(axis: ResizeHandle['axis']) {
      const at = (coordinate: number) => {
        const p: Point = [...mid]
        p[axis] = coordinate
        return project(p)
      }
      const low = at(min[axis])
      const high = at(max[axis])
      const sign = handle.moving === 'min' || (handle.moving === 'both' && low.z < high.z) ? -1 : 1
      const start = sign < 0 ? min[axis] : max[axis]
      const grip = sign < 0 ? low : high
      // Homogeneous depth changes linearly along this axis. Account for
      // perspective on long pulls. Symmetric dimensions move both faces.
      const d = at(start + sign * (handle.moving === 'both' ? 0.5 : 1))
      const dx = d.x - grip.x
      const dy = d.y - grip.y
      return { axis, grip, dx, dy, px: Math.hypot(dx, dy), depthRate: d.w / grip.w - 1 }
    }
    const a = along(handle.axis)
    const b = handle.radialAxis === undefined ? null : along(handle.radialAxis)
    const { axis, grip, dx, dy, px, depthRate } = b && b.px > a.px ? b : a
    const headOn = px * handle.mm < 10
    const ux = headOn ? (axis === 2 ? 0 : 1) : dx / px
    const uy = headOn ? (axis === 2 ? -1 : 0) : dy / px
    const mmFromPixels = (distance: number) => headOn
      ? distance * handle.mm / 120
      : distance / Math.max(px * 0.1, px * (1 + depthRate) - distance * depthRate)
    const right = ux > 0
    const down = uy > 0
    const side = Math.abs(ux) > 0.45
    const edgeX = (right ? Math.max : Math.min)(...bounds.map(p => p.x))
    const edgeY = (down ? Math.max : Math.min)(...bounds.map(p => p.y))
    const x = clamp(side ? edgeX + (right ? 74 : -74) : grip.x, width, 70)
    let y = clamp(side ? grip.y + 48 * uy : edgeY + (down ? 30 : -30), height, 18)
    for (const other of occupied) {
      if (Math.abs(x - other.x) < 138 && Math.abs(y - other.y) < 32) {
        y = other.y + 36 < height - 16 ? other.y + 36 : other.y - 36
      }
    }
    occupied.push({ x, y })
    return { handle, x, y, grip, ux, uy, mmFromPixels }
  })
}

type Grip = ReturnType<typeof orbitGrips>[number]
interface Drag {
  origin: Draft
  anchor: Grip
  pointer: number
  x: number
  y: number
  mm: number
  candidate: Draft | null
  valid: boolean
  free: boolean
}

export function OrbitHandles({ projection, draft, selected, edit, preview, unit, snapMm }: Props) {
  const gesture = useRef<Drag | null>(null)
  const [tracking, setTracking] = useState<Drag | null>(null)
  const active = tracking?.origin === draft ? tracking : null
  const displayed = active?.candidate ?? draft
  const handles = useMemo(() => resizeHandles(displayed, selected), [displayed, selected])
  const grips = orbitGrips(handles, projection)
  if (!grips.length) return null
  function cancel() {
    gesture.current = null
    setTracking(null)
    preview(null)
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const g = gesture.current
    if (!g || e.pointerId !== g.pointer) return
    if (draft !== g.origin) { cancel(); return }
    const { handle, ux, uy, mmFromPixels } = g.anchor
    const distance = (e.clientX - g.x) * ux + (e.clientY - g.y) * uy
    const free = !snapMm || e.altKey
    const mm = Math.abs(distance) < 2 ? handle.mm : resizeValue(handle, handle.mm + mmFromPixels(distance), free ? 0 : snapMm)
    if (mm === g.mm && free === g.free) return
    const candidate = handle.resize(mm)
    const valid = preview(candidate === draft ? null : candidate)
    const next = { ...g, candidate: valid ? candidate : g.candidate, mm, free, valid }
    gesture.current = next
    setTracking(next)
  }
  return <div className="pointer-events-none absolute inset-0 select-none">
    <svg className="absolute inset-0 size-full" aria-hidden>
      {grips.map(({ handle, x, y, grip }) => (
        <line key={handle.id} x1={grip.x} y1={grip.y} x2={x} y2={y} className="stroke-info-600" strokeWidth="1.25" strokeDasharray={active?.anchor.handle.id === handle.id ? undefined : '4 3'} />
      ))}
    </svg>
    {grips.map(g => {
      const { handle: h, x, y, grip, ux, uy } = g
      const dragging = active?.anchor.handle.id === h.id
      const label = 'Resize ' + h.label
      return <div key={h.featureId + ':' + h.id}>
        <Button type="button" variant="default" size="icon" data-testid={'pe-3d-grip-' + h.id} aria-label={label} title={label + ' · Drag or use arrow keys'}
          className="pointer-events-auto absolute grid size-6 -translate-1/2 cursor-grab touch-none place-items-center rounded-full border-2 border-background bg-info-600 p-0 text-white shadow-md hover:bg-info-500 focus-visible:ring-2 focus-visible:ring-info-400 active:cursor-grabbing"
          style={{ left: grip.x, top: grip.y }}
          onPointerDown={e => {
            if (e.button !== 0 || gesture.current) return
            e.stopPropagation()
            e.currentTarget.focus({ preventScroll: true })
            e.currentTarget.setPointerCapture?.(e.pointerId)
            const start = { origin: draft, anchor: g, pointer: e.pointerId, x: e.clientX, y: e.clientY, mm: h.mm, candidate: null, valid: true, free: e.altKey || !snapMm }
            gesture.current = start
            setTracking(start)
          }}
          onPointerMove={move}
          onPointerUp={e => {
            if (gesture.current?.pointer !== e.pointerId) return
            move(e)
            const result = gesture.current
            cancel()
            if (result?.valid && result.candidate && result.candidate !== draft) edit(result.candidate)
          }}
          onLostPointerCapture={e => { if (gesture.current?.pointer === e.pointerId) cancel() }}
          onPointerCancel={cancel}
          onKeyDown={e => {
            if (gesture.current) {
              e.stopPropagation()
              if (e.key === 'Escape') { e.preventDefault(); cancel() }
              return
            }
            if (!['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(e.key)) return
            e.preventDefault()
            e.stopPropagation()
            const step = e.altKey || !snapMm ? (unit === 'in' ? MM_PER_IN / 8 : 1) : snapMm
            const sign = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1
            const d = h.resize(h.mm + sign * step)
            if (d !== draft) edit(d)
          }}>
          <MoveHorizontal strokeWidth={2.5} style={{ transform: 'rotate(' + Math.atan2(uy, ux) + 'rad)' }} />
        </Button>
        <div className="absolute -translate-1/2" style={{ left: x, top: y }}>
          <DimensionButton draft={draft} handle={h} mm={dragging ? active.mm : h.mm} unit={unit} edit={edit} />
        </div>
      </div>
    })}
    <div className="absolute inset-x-2 bottom-3 flex justify-center text-xs">
      <span className="rounded-md border bg-background/95 px-2 py-1.5 text-center text-muted-foreground shadow-sm" role="status">
        {active ? (!active.valid ? 'This size cannot be built. Release to cancel.' :
          <><strong className="text-foreground">{active.anchor.handle.label} {measure(active.mm, unit)}</strong> · {active.free ? 'Free drag' : 'Snap ' + measure(snapMm, unit) + ' · Alt to drag freely'}</>)
          : 'Drag a blue handle or click a dimension'}
      </span>
    </div>
  </div>
}
