'use client'

import { useRef, useState, type PointerEvent } from 'react'
import { Raycaster, Vector2, Vector3, type Object3D, type PerspectiveCamera } from 'three'
import { portLayout } from './port-layout'
import { Move } from 'lucide-react'
import { Button } from '../../ui/button'
import { measure, type DisplayUnit } from './canvas-snaps'
import type { OrbitProjection } from './OrbitHandles'
import type { Draft } from './draft'
import { moveConnectorAt, type SurfaceHit, type Vec3 } from './quick-model'

export function pickSurface(body: Object3D, camera: PerspectiveCamera, pointer: Vector2, step: number): SurfaceHit | null {
  const ray = new Raycaster()
  ray.setFromCamera(pointer, camera)
  const hit = ray.intersectObject(body, false)[0]
  if (!hit?.face) return null
  const n = hit.face.normal
  const point: Vec3 = [hit.point.x * 1000, -hit.point.z * 1000, hit.point.y * 1000]
  const normal: Vec3 = [n.x, -n.z, n.y]
  if (step > 0) {
    // Round only tangent coordinates. A second cast guards against snapping
    // beyond an edge, into a void or onto a different face behind it.
    const snap = (axis: 0 | 1 | 2) => Math.abs(normal[axis]) < 1e-6 ? Math.round(point[axis] / step) * step : point[axis]
    const snapped: Vec3 = [snap(0), snap(1), snap(2)]
    const scene = new Vector3(snapped[0] / 1000, snapped[2] / 1000, -snapped[1] / 1000)
    const projected = scene.clone().project(camera)
    ray.setFromCamera(new Vector2(projected.x, projected.y), camera)
    const probe = ray.intersectObject(body, false)[0]
    if (probe?.face && n.dot(probe.face.normal) > 0.99999 && probe.point.distanceTo(scene) < 1e-5) return { point: snapped, normal }
  }
  return { point, normal }
}

interface Port {
  id: string
  label: string
  position: readonly [number, number, number]
}
interface Props {
  draft: Draft
  ports: readonly Port[]
  projection: OrbitProjection
  labels: boolean
  avoid?: readonly { x: number; y: number; halfWidth: number }[]
  unit: DisplayUnit
  snapMm: number
  selectedPort?: string | null
  onSelectPort?: (id: string) => void
  edit?: (d: Draft) => void
  pick: (x: number, y: number, step: number) => SurfaceHit | null
}
interface Gesture {
  draft: Draft
  id: string
  pointer: number
  x: number
  y: number
  moved: boolean
}

export function OrbitPorts({ draft, ports, projection, labels, unit, snapMm, selectedPort, onSelectPort, edit, pick, avoid }: Props) {
  const gesture = useRef<Gesture | null>(null)
  const suppressClick = useRef(false)
  const [preview, setPreview] = useState<{ id: string; origin: Draft; hit: SurfaceHit | null } | null>(null)
  const active = edit && preview?.origin === draft ? preview : null
  const project = ([x, y, z]: Port['position']) => {
    const p = new Vector3(x / 1000, z / 1000, -y / 1000).applyMatrix4(projection.matrix)
    return { left: projection.width * (1 + p.x) / 2, top: projection.height * (1 - p.y) / 2, hidden: p.z < -1 || p.z > 1 }
  }
  const {spotFor,reserved} = portLayout(projection,avoid)
  const positioned = ports.map(port => {
    const start = project(port.position)
    return { port, start, marker: spotFor(start) }
  })
  function clear() {
    gesture.current = null
    setPreview(null)
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const g = gesture.current
    if (!g || e.pointerId !== g.pointer || !edit || g.draft !== draft) return
    if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4) return
    g.moved = true
    suppressClick.current = true
    const hit = pick(e.clientX, e.clientY, e.altKey ? 0 : snapMm)
    setPreview({ id: g.id, origin: draft, hit })
    return hit
  }
  return <div className="pointer-events-none absolute inset-0 select-none" data-testid="pe-3d-connections">
    {positioned.map(({ port, start, marker }) => {
      const dragging = active?.id === port.id
      const target = dragging && active.hit ? project(active.hit.point) : marker
      const shifted = start.left !== target.left || start.top !== target.top
      const room = (side: number) => {
        const width = Math.min(176, 14 + port.label.length * 7)
        const edge = target.left + side * (12 + width)
        return edge > 0 && edge < projection.width && reserved.every(r =>
          Math.abs(r.y - target.top) > 25 || (r.x - target.left) * side < 12 ||
          (r.x - target.left) * side > width + r.halfWidth + 12)
      }
      const right = room(1)
      const left = !right && room(-1)
      const expanded = ((labels || ports.length <= 3) && (left || right)) || selectedPort === port.id || dragging
      const hint = edit ? 'Drag to another surface or click for details' : 'View details'
      return <div key={port.id} hidden={start.hidden}>
        {shifted && <svg className="absolute inset-0 size-full" aria-hidden>
          <line x1={start.left} y1={start.top} x2={target.left} y2={target.top} stroke="currentColor" strokeDasharray="4 3" className="text-success-700" />
          {!avoid?.some(r => Math.hypot(r.x - start.left, r.y - start.top) < 15) &&
            <circle cx={start.left} cy={start.top} r={4} className="fill-background stroke-success-700" />}
        </svg>}
        <Button type="button" variant="ghost" size="icon-xs" data-testid={'pe-port-' + port.id} title={port.label + ' · ' + hint}
          aria-label={port.label + ' connection'} aria-pressed={selectedPort === port.id}
          disabled={!edit && !onSelectPort}
          style={{ top: target.top, left: target.left }}
          className={'group/port pointer-events-auto absolute grid size-6 -translate-1/2 touch-none place-items-center rounded-full p-0 outline-offset-2 hover:z-10 hover:bg-transparent focus-visible:z-10 disabled:pointer-events-none ' +
            (edit ? 'cursor-grab active:cursor-grabbing ' : 'cursor-pointer ') + (dragging ? 'z-10' : '')}
          onPointerDown={e => {
            if (e.button !== 0 || gesture.current) return
            suppressClick.current = false
            if (!edit) return
            e.stopPropagation()
            e.currentTarget.focus({ preventScroll: true })
            e.currentTarget.setPointerCapture?.(e.pointerId)
            gesture.current = { draft, id: port.id, x: e.clientX, y: e.clientY, pointer: e.pointerId, moved: false }
          }}
          onPointerMove={move}
          onPointerUp={e => {
            if (gesture.current?.pointer !== e.pointerId) return
            const hit = move(e)
            clear()
            if (hit && edit) {
              const next = moveConnectorAt(draft, port.id, hit)
              if (next !== draft) edit(next)
            }
          }}
          onLostPointerCapture={e => { if (gesture.current?.pointer === e.pointerId) clear() }}
          onPointerCancel={clear}
          onKeyDown={e => {
            if (e.key === 'Escape' && gesture.current) {
              e.stopPropagation()
              e.preventDefault()
              suppressClick.current = true
              clear()
            }
          }}
          onClick={e => {
            e.stopPropagation()
            if (!e.detail || !suppressClick.current) onSelectPort?.(port.id)
          }}>
          <span className={'grid size-5 place-items-center rounded-full border-2 border-background bg-success-700 text-white shadow-md group-hover/port:ring-2 group-hover/port:ring-success-500 ' +
            (dragging || selectedPort === port.id ? 'ring-2 ring-success-500' : '')}>
            {edit ? <Move strokeWidth={2.4} /> : <span className="size-1.5 rounded-full bg-white" />}
          </span>
          <span className={'absolute top-1/2 max-w-44 -translate-y-1/2 truncate rounded bg-background/95 px-1.5 py-0.5 text-[11px] font-medium text-foreground shadow-sm ' +
            (left || (!right && target.left > projection.width - 126) ? 'right-full' : 'left-full') +
            (expanded ? '' : ' hidden group-hover/port:block group-focus-visible/port:block')}>
            {port.label}
          </span>
        </Button>
      </div>
    })}
    {active && <div className="absolute inset-x-0 top-3 flex justify-center">
      <span className="rounded-full bg-background px-3 py-1.5 text-xs font-medium shadow-md" role="status">
        {active.hit ? 'Release to move · ' + active.hit.point.map(v => measure(v, unit)).join(' / ') + ' · Esc to cancel'
          : 'Move onto a surface · Release here to cancel'}
      </span>
    </div>}
  </div>
}
