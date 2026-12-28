'use client'

import { useEffect, useRef, useState } from 'react'
import { lengthText, type UnitSystem, type Vec2 } from '@permitzip/bim-kernel'
import { toast } from 'sonner'
import type { ModelEditBridge } from './bridge'
import { corners, dragSize, insideSymbol, resizeCommand, sizeOf, symbolCorners, wheelSize, type SymbolAxes, type SymbolFrame } from './symbol-resize'

interface Props {
  readonly id: string
  readonly clipId: string
  readonly axes: SymbolAxes
  readonly frame: SymbolFrame
  readonly pixel: number
  readonly units: UnitSystem
  readonly submit: ModelEditBridge['submit']
  readonly paperOf: (event: React.MouseEvent<SVGElement>) => Vec2 | null
}

const HELP = 'Resize plan symbol only. Drag a corner or hold the right button and scroll. Esc cancels.'
const INK = 'var(--mutiny-selection)'
const SURFACE = 'var(--mutiny-surface, var(--mutiny-background))'

type Gesture =
  | { kind: 'corner'; pointer: number; from: Vec2; sign: Vec2; size: Vec2 }
  | { kind: 'wheel'; size: Vec2 }

/** One preview for a drag or a whole wheel gesture. The parent keys this
 * layer by placement, view and revision, so a stale gesture cannot commit. */
export function PlanSymbolGrips({ id, clipId, axes, frame, pixel, units, submit, paperOf }: Props) {
  const group = useRef<SVGGElement>(null)
  const active = useRef<Gesture | null>(null)
  const [preview, setPreview] = useState<Vec2 | null>(null)
  const suppressMenuUntil = useRef(0)
  const rightHeld = useRef(false)

  function finish(save: boolean) {
    const gesture = active.current
    if (!gesture) return
    active.current = null
    setPreview(null)
    if (gesture.kind === 'wheel') suppressMenuUntil.current = performance.now() + 350
    if (!save) return
    const command = resizeCommand(id, axes, gesture.size)
    if (!command) return
    const refused = submit(command, 'resize plan symbol')
    if (refused) toast.error(refused)
  }

  // The selection's interior must stay transparent to ordinary picks and
  // moves. Listen on its drawing, before the canvas consumes wheel events.
  useEffect(() => {
    const node = group.current
    const drawing = node?.parentElement
    if (!node || !drawing) return
    const overGrip = (e: MouseEvent) => e.target instanceof Node && node.contains(e.target)
    const overSymbol = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || e.target.getAttribute('data-testid') !== 'model-drawing-hit') return false
      const matrix = node.getScreenCTM()
      if (!matrix) return false
      const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
      return insideSymbol(frame, sizeOf(axes), axes.minSpan, at)
    }
    // Some devices omit the held button from WheelEvent.buttons. Remember
    // a genuine press here, and clear it even if the mouse is released outside.
    const press = (e: MouseEvent) => {
      rightHeld.current = e.button === 2 && (overGrip(e) || overSymbol(e))
    }
    const wheel = (e: WheelEvent) => {
      if (e.buttons !== 2 && !(e.buttons === 0 && rightHeld.current)) return
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || !e.deltaY || active.current?.kind === 'corner') return
      if (!active.current && !overGrip(e) && !overSymbol(e)) return
      e.preventDefault()
      e.stopPropagation()
      // A held button can survive Escape or a revision remount. Only a
      // press on this instance of the grips can start a wheel resize.
      if (!rightHeld.current) return
      const size = wheelSize(axes, active.current?.size ?? sizeOf(axes), e.deltaY)
      active.current = { kind: 'wheel', size }
      setPreview(size)
    }
    const menu = (e: MouseEvent) => {
      if (overGrip(e) || active.current?.kind === 'wheel' || performance.now() < suppressMenuUntil.current) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const release = (e: MouseEvent) => {
      if (e.button !== 2) return
      rightHeld.current = false
      if (active.current?.kind === 'wheel') finish(true)
    }
    const cancel = () => {
      rightHeld.current = false
      finish(false)
    }
    const key = (e: KeyboardEvent) => {
      if (active.current && e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        cancel()
      }
    }
    drawing.addEventListener('mousedown', press)
    drawing.addEventListener('wheel', wheel, { passive: false })
    drawing.addEventListener('contextmenu', menu)
    window.addEventListener('mouseup', release, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', key, true)
    return () => {
      drawing.removeEventListener('mousedown', press)
      drawing.removeEventListener('wheel', wheel)
      drawing.removeEventListener('contextmenu', menu)
      window.removeEventListener('mouseup', release, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', key, true)
    }
  })

  const size = preview ?? sizeOf(axes)
  const points = symbolCorners(frame, size, axes.minSpan)
  const top = Math.min(...points.map(p => p.y))
  const label = 'Plan only · ' + lengthText(size.x, units) + ' × ' + lengthText(size.y, units)
  const labelWidth = (label.length * 7 + 16) * pixel
  return (
    <g ref={group} clipPath={'url(#' + clipId + ')'} data-testid="plan-symbol-resize">
      {preview && (
        <g pointerEvents="none">
          <polygon points={points.map(p => p.x + ',' + p.y).join(' ')} stroke={INK} strokeWidth={1.5 * pixel} strokeDasharray={4 * pixel + ' ' + 2 * pixel} fill={INK} fillOpacity={0.1} />
          <rect x={frame.center.x - labelWidth / 2} y={top - 34 * pixel} rx={4 * pixel} width={labelWidth} height={22 * pixel} fill={SURFACE} stroke={INK} strokeWidth={pixel} />
          <text x={frame.center.x} y={top - 19 * pixel} fontSize={12 * pixel} textAnchor="middle" fill="var(--mutiny-text)">{label}</text>
        </g>
      )}
      {points.map((p, i) => (
        <g key={i} transform={'translate(' + p.x + ' ' + p.y + ')'}
          style={{ cursor: (p.x - frame.center.x) * (p.y - frame.center.y) >= 0 ? 'nwse-resize' : 'nesw-resize', touchAction: 'none' }}
          onPointerDown={e => {
            const sign = corners[i]
            if (e.button !== 0 || !sign || active.current) return
            const from = paperOf(e)
            if (!from) return
            e.preventDefault()
            e.stopPropagation()
            e.currentTarget.setPointerCapture(e.pointerId)
            active.current = { kind: 'corner', pointer: e.pointerId, from, sign, size: sizeOf(axes) }
          }}
          onPointerMove={e => {
            const drag = active.current
            if (drag?.kind !== 'corner' || drag.pointer !== e.pointerId) return
            const to = paperOf(e)
            if (!to) return
            drag.size = dragSize(axes, frame, drag.sign, { x: to.x - drag.from.x, y: to.y - drag.from.y })
            setPreview(drag.size)
          }}
          onPointerUp={e => {
            if (active.current?.kind === 'corner' && active.current.pointer === e.pointerId) finish(true)
          }}
          onLostPointerCapture={() => { if (active.current?.kind === 'corner') finish(false) }}
          onClick={e => e.stopPropagation()}
        >
          <title>{HELP}</title>
          <circle r={7 * pixel} fill="transparent" />
          <rect x={-4 * pixel} y={-4 * pixel} width={8 * pixel} height={8 * pixel} rx={pixel} fill={SURFACE} stroke={INK} strokeWidth={1.5 * pixel} />
        </g>
      ))}
    </g>
  )
}
