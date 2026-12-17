'use client'

import { useState, type PointerEvent } from 'react'
import type { TriangleMesh } from '@permitzip/bim-geometry'
import type { ResolvedConnector, ResolvedPartModel } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { measure, viewAxes, type DisplayUnit } from './canvas-snaps'
import { portPositions, slidePort, touchesFace } from './canvas-ports'
import type { Draft, PlaneLine } from './draft'
import type { FlatView, UV } from './PartCanvas'
import { moveConnectorAt, starterProfile } from './quick-model'
import type { ResizeHandle } from './resize-handles'

interface Props {
  draft: Draft
  ports: readonly ResolvedConnector[]
  handles: readonly ResizeHandle[]
  view: FlatView
  targets: readonly PlaneLine[]
  center: UV
  scale: number
  viewport: { width: number; height: number }
  edit?: (draft: Draft) => void
  unit: DisplayUnit
  snapMm: number
  mesh?: TriangleMesh | null
  resolved: ResolvedPartModel | null
  labels: boolean
  selectedPort?: string | null
  onSelectPort?: (id: string) => void
}

interface Gesture {
  draft: Draft
  port: ResolvedConnector
  pointer: number
  x: number
  y: number
  preview?: ReturnType<typeof slidePort>
}

/** The anchor stays on the actual face. A leader provides a reachable drag
 * target when a connection sits under another port or a resize grip. */
export function CanvasPorts({ ports, handles, view, center, scale, viewport, edit, draft, mesh, resolved, targets, snapMm, unit, labels, selectedPort, onSelectPort }: Props) {
  const [gesture, setGesture] = useState<Gesture | null>(null)
  const [warning, setWarning] = useState('')
  const [hovered, hover] = useState<string | null>(null)
  const active = gesture?.draft === draft ? gesture : null
  const result = active?.preview
  const [u, v] = viewAxes[view]
  const markers = portPositions(ports, handles, view, center, scale, viewport)
  const cylinder = starterProfile(draft) === 'cylinder'

  function moving(e: PointerEvent, g: Gesture) {
    const dx = e.clientX - g.x, dy = g.y - e.clientY
    if (!edit || Math.hypot(dx, dy) < 3) return undefined
    const lines = [...targets]
    for (const other of ports) {
      if (g.port.id === other.id) continue
      lines.push({ coordinate: 'u', value: other.position[u], name: other.label, id: other.id },
        { coordinate: 'v', value: other.position[v], name: other.label, id: other.id })
    }
    return slidePort(g.port, view, { u: dx / scale, v: dy / scale }, lines,
      e.altKey ? 0 : snapMm, 7 / scale, resolved?.featureBounds ?? [], cylinder)
  }

  function release(e: PointerEvent, g: Gesture) {
    const drop = moving(e, g)
    setGesture(null)
    if (!drop) {
      if (!g.preview) onSelectPort?.(g.port.id)
      return
    }
    if (!edit || !drop.changed) return
    if (mesh && !cylinder && !touchesFace(mesh, drop.hit)) {
      setWarning('Keep the connection on its face. Use 3D to change faces.')
      return
    }
    const next = moveConnectorAt(draft, g.port.id, drop.hit)
    if (next !== draft) edit(next)
    else setWarning('This connection could not move. Check its position constraints.')
  }

  return <div className="pointer-events-none absolute inset-0 overflow-hidden select-none">
    {result?.guides.map(g => g.coordinate === 'u'
      ? <div key="u" className="absolute inset-y-0 border-l border-success-500" style={{ left: viewport.width / 2 + (g.value - center.u) * scale }} />
      : <div key="v" className="absolute inset-x-0 border-t border-success-500" style={{ top: viewport.height / 2 + (center.v - g.value) * scale }} />)}
    {markers.map(({ port, spot, anchor }) => {
      const selected = selectedPort === port.id
      const dragging = active?.port.id === port.id
      const highlighted = selected || dragging || hovered === port.id
      const point = dragging && result ? result.hit.point : port.position
      const x = anchor.x + (point[u] - port.position[u]) * scale
      const y = anchor.y - (point[v] - port.position[v]) * scale
      const dx = spot.x - anchor.x, dy = spot.y - anchor.y
      const color = port.domain === 'duct' ? '#0e7490' : port.domain === 'pipe' ? '#047857' : '#b45309'
      return <div key={port.id} className="absolute" style={{ left: x, top: y, zIndex: highlighted ? 2 : 1 }}>
        {(dx !== 0 || dy !== 0) && <>
          <span className="absolute size-1.5 -translate-1/2 rounded-full" style={{ background: color }} />
          <span className="absolute h-px origin-left" style={{ background: color, width: Math.hypot(dx, dy), transform: 'rotate(' + Math.atan2(dy, dx) + 'rad)' }} />
        </>}
        <Button type="button" variant="ghost" size="icon-xs" data-testid={'pe-flat-port-' + port.id}
          aria-label={'Connection ' + port.label} aria-pressed={selected}
          title={port.label + (edit ? ' · Drag to move on this face or click to edit' : '')}
          style={{ left: dx, top: dy }}
          className={'pointer-events-auto absolute grid size-6 -translate-1/2 touch-none place-items-center rounded-full p-0 hover:bg-transparent active:translate-y-0 ' +
            (edit ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer')}
          onFocus={() => hover(port.id)} onBlur={() => hover(null)}
          onPointerEnter={() => hover(port.id)} onPointerLeave={() => hover(null)}
          onPointerDown={e => {
            if (e.button || active) return
            e.preventDefault()
            setWarning('')
            e.currentTarget.focus({ preventScroll: true })
            e.currentTarget.setPointerCapture?.(e.pointerId)
            setGesture({ draft, port, pointer: e.pointerId, x: e.clientX, y: e.clientY })
          }}
          onPointerMove={e => {
            if (dragging && active.pointer === e.pointerId) setGesture({ ...active, preview: moving(e, active) })
          }}
          onPointerUp={e => { if (dragging && active.pointer === e.pointerId) release(e, active) }}
          onPointerCancel={() => setGesture(null)}
          onLostPointerCapture={() => { if (dragging) setGesture(null) }}
          onClick={e => { if (e.detail === 0) onSelectPort?.(port.id) }}
          onKeyDown={e => {
            if (dragging && e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setGesture(null) }
          }}>
          <span className={'size-3.5 rounded-full border-2 border-white shadow-sm ring-1 ' +
            (highlighted ? 'scale-125 ring-info-600' : 'ring-black/30')} style={{ background: color }} />
        </Button>
        {(highlighted || labels || ports.length < 4) && <span
          className="absolute max-w-36 truncate rounded bg-background/90 px-1 text-[11px] font-medium whitespace-nowrap text-foreground"
          style={{ ...(x + dx + 120 > viewport.width || dx < 0 || x + dx > viewport.width * 0.65 ? { right: 10 - dx } : { left: dx + 10 }), top: dy - 22 }}>
          {port.label}
        </span>}
      </div>
    })}
    {(result || warning || hovered && edit) && <div className="absolute bottom-2 left-1/2 max-w-full -translate-x-1/2 truncate rounded-md border bg-background px-2 py-1 text-xs font-medium text-foreground shadow-sm" role="status">
      {result ? [
        active?.port.label,
        'XYZ'[u] + ' ' + measure(result.hit.point[u], unit),
        'XYZ'[v] + ' ' + measure(result.hit.point[v], unit),
        ...new Set(result.guides.map(g => 'Aligned to ' + g.name)),
      ].join(' · ') : warning || 'Click to edit · Drag on this face · Use 3D to change faces'}
    </div>}
  </div>
}
