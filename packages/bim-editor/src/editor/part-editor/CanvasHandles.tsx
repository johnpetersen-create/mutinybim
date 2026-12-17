'use client'

import { useState, type PointerEvent } from 'react'
import { Check, Link2, Pencil } from 'lucide-react'
import { parseLengthText } from '@permitzip/bim-kernel'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { Input } from '../../ui/input'
import { Button } from '../../ui/button'
import { type Draft, type PlaneLine, MM_PER_IN } from './draft'
import { resizeValue, type ResizeHandle } from './resize-handles'
import { measure, nearest, viewAxes, type DisplayUnit } from './canvas-snaps'
import type { FlatView, UV } from './PartCanvas'
import { DimensionLink } from './FeatureLinks'

type Coord = keyof UV
type Face = 'min' | 'max'
type Edit = (draft: Draft) => void
interface Props {
  draft: Draft
  handles: readonly ResizeHandle[]
  view: FlatView
  targets: readonly PlaneLine[]
  center: UV
  scale: number
  viewport?: { width: number; height: number }
  edit: Edit
  unit: DisplayUnit
  snapMm: number
}

interface Grip {
  handle: ResizeHandle
  key: Coord
  side: Face
  start: number
  pointer: number
  mm: number
  snap?: string
  aligned?: boolean
}

function numberText(mm: number, unit: DisplayUnit) {
  return String(+(mm / (unit === 'in' ? MM_PER_IN : 1)).toFixed(4))
}

export function DimensionButton({ handle, mm, unit, draft, edit }: Pick<Props, 'unit' | 'draft' | 'edit'> & { handle: ResizeHandle; mm: number }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [warning, setWarning] = useState('')
  const label = handle.label
  function apply() {
    const str = text.trim()
    const length = parseLengthText(unit === 'in' && /^[.\d /]+$/.test(str) ? str + '"' : str, 'metric')
    if (str !== numberText(handle.mm, unit)) {
      if (!length || length <= 0 || !Number.isFinite(length)) return setWarning('Enter a positive length, such as 18″ or 450 mm.')
      const valid = resizeValue(handle, length, 0)
      if (Math.abs(valid - length) > 0.01) return setWarning('Outside the allowed range. Try ' + measure(valid, unit) + '.')
      if (Math.abs(valid - handle.mm) > 1e-6) edit(handle.resize(valid))
    }
    setOpen(false)
  }
  return <Popover open={open} onOpenChange={value => {
    setOpen(value)
    setText(numberText(handle.mm, unit))
    setWarning('')
  }}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" size="sm" aria-label={'Edit ' + label + ' ' + measure(mm, unit)} data-testid={'pe-measure-' + handle.id}
        className="pointer-events-auto h-7 rounded-md border-info-500 bg-background px-2 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm tabular-nums hover:bg-muted">
        {handle.param ? <Link2 className="text-info-500" /> : <Pencil />}
        {label} {measure(mm, unit)}
      </Button>
    </PopoverTrigger>
    <PopoverContent aria-label={'Edit ' + label} onOpenAutoFocus={e => {
      e.preventDefault()
      const input = (e.target as HTMLElement)?.querySelector?.('input')
      input?.focus()
      input?.select()
    }} onEscapeKeyDown={e => { e.stopPropagation(); setOpen(false) }}>
      <label className="text-sm font-medium" htmlFor={'pe-value-' + handle.id}>{label} ({unit})</label>
      <div className="flex items-center gap-2">
        <Input id={'pe-value-' + handle.id} value={text} className="h-8" onChange={e => { setText(e.target.value); setWarning('') }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); apply() } }} />
        <Button type="button" size="sm" onClick={apply}><Check />Apply</Button>
      </div>
      {warning && <p className="text-xs text-destructive" role="alert">{warning}</p>}
      <DimensionLink draft={draft} handle={handle} unit={unit} edit={next => { edit(next); setOpen(false) }} />
    </PopoverContent>
  </Popover>
}

/** One grip gesture previews against the starting camera and commits one draft on release. */
export function CanvasHandles({ handles, draft, view, targets, center, scale, edit, unit, snapMm, viewport }: Props) {
  const [gesture, setGesture] = useState<Grip | null>(null)
  const drag = gesture && handles.includes(gesture.handle) ? gesture : null
  const [u, v] = viewAxes[view]
  const first = handles[0]
  if (!first) return null
  const grips = { u: handles.find(h => h.axis === u || h.radialAxis === u), v: handles.find(h => h.axis === v || h.radialAxis === v) }
  const px = (key: Coord, coord: number) => (coord - center[key]) * scale * (key === 'u' ? 1 : -1)
  const measureOf = (h: ResizeHandle) => drag?.handle === h ? drag.mm : h.mm
  const edge = (key: Coord, side: Face) => {
    const h = grips[key]
    const initial = (h ?? first)[side][key === 'u' ? u : v]
    if (!h || h.moving !== 'both' && h.moving !== side) return px(key, initial)
    return px(key, initial + (measureOf(h) - h.mm) * (side === 'max' ? 1 : -1) / (h.moving === 'both' ? 2 : 1))
  }
  const left = edge('u', 'min'), right = edge('u', 'max'), top = edge('v', 'max'), bottom = edge('v', 'min')
  const midX = (left + right) / 2, midY = (top + bottom) / 2
  const circular = grips.u && grips.u === grips.v
  const at = (e: PointerEvent, key: Coord) => key === 'u' ? e.clientX : -e.clientY
  function move(e: PointerEvent, g: Grip): Grip {
    const { handle: h, key, side } = g
    const offset = (at(e, key) - g.start) / scale
    if (Math.abs(offset * scale) < 2) return { ...g, mm: h.mm, snap: undefined, aligned: false }
    const initial = h[side][key === 'u' ? u : v]
    const step = e.altKey ? 0 : snapMm
    const guide = step ? nearest(targets, key, initial + offset, 7 / scale, initial) : null
    const requested = h.mm + (guide ? guide.value - initial : offset) * (side === 'min' ? -1 : 1) * (h.moving === 'both' ? 2 : 1)
    const mm = resizeValue(h, requested, guide ? 0 : step)
    const aligned = !!guide && Math.abs(mm - requested) < 0.01
    const snap = aligned ? guide.name : mm <= h.minMm ? 'Minimum' : mm >= h.maxMm ? 'Maximum' : step ? measure(step, unit) + ' step' : 'Free'
    return { ...g, mm, snap, aligned }
  }
  return <div className="pointer-events-none absolute inset-0 overflow-hidden select-none" data-testid="pe-stretch">
    <div className="absolute top-1/2 left-1/2">
      {drag?.aligned && (drag.key === 'u'
        ? <div className="absolute h-[200vh] -translate-y-1/2 border-l-2 border-success-500" style={{ left: edge('u', drag.side) }} />
        : <div className="absolute w-[200vw] -translate-x-1/2 border-t-2 border-success-500" style={{ top: edge('v', drag.side) }} />)}
      <div style={{ left, top, width: right - left, height: bottom - top, borderRadius: circular ? '50%' : 0 }}
        className={'absolute border border-info-500 ' + (drag ? 'bg-info-500/10' : 'border-dashed')} />
      {(['u', 'v'] as const).map(key => {
        const h = grips[key]
        if (!h) return null
        return (['min', 'max'] as const).map(side => {
          if (h.moving !== 'both' && h.moving !== side) return null
          const horizontal = key === 'u'
          const active = drag && drag.side === side && drag.key === key
          const name = 'Stretch ' + h.label + ' ' + (horizontal ? side === 'max' ? 'right' : 'left' : side === 'max' ? 'up' : 'down')
          return <Button key={key + side} type="button" variant="ghost" size="icon-sm" aria-label={name} title={name + ' · Drag or use the arrow keys'}
            data-testid={'pe-grip-' + key + '-' + side}
            style={{ left: horizontal ? edge(key, side) : midX, top: horizontal ? midY : edge(key, side) }}
            className={'pointer-events-auto absolute flex size-7 -translate-1/2 touch-none items-center justify-center rounded-full p-0 hover:bg-transparent active:translate-y-0 ' + (horizontal ? 'cursor-ew-resize' : 'cursor-ns-resize')}
            onPointerDown={e => {
              if (e.button !== 0) return
              e.preventDefault()
              e.currentTarget.focus({ preventScroll: true })
              e.currentTarget.setPointerCapture?.(e.pointerId)
              setGesture({ handle: h, key, side, start: at(e, key), pointer: e.pointerId, mm: h.mm })
            }}
            onPointerMove={e => { if (active && drag.pointer === e.pointerId) setGesture(move(e, drag)) }}
            onPointerCancel={() => setGesture(null)}
            onLostPointerCapture={() => setGesture(null)}
            onPointerUp={e => {
              if (!active || drag.pointer !== e.pointerId) return
              const { mm } = move(e, drag)
              setGesture(null)
              if (Math.abs(mm - h.mm) > 1e-6) edit(h.resize(mm))
            }}
            onKeyDown={e => {
              if (e.key === 'Escape' && drag) { e.stopPropagation(); setGesture(null); return }
              if (drag || !['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(e.key)) return
              e.preventDefault()
              const direction = (e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1) * (side === 'max' ? 1 : -1)
              const step = e.altKey || !snapMm ? (unit === 'in' ? MM_PER_IN / 8 : 1) : snapMm
              const mm = resizeValue(h, h.mm + direction * step, 0)
              if (mm !== h.mm) edit(h.resize(mm))
            }}>
            <span className={'size-3.5 rounded-sm border-2 border-white bg-info-600 shadow-sm ring-1 ring-info-700 transition-transform hover:scale-125 ' + (active ? 'scale-125' : '')} />
          </Button>
        })
      })}
    </div>
    {(['u', 'v'] as const).map(key => {
      const h = grips[key]
      if (!h || key === 'v' && circular) return null
      const narrow = viewport && right + 152 > viewport.width / 2
      const dx = key === 'u' ? midX : right + 84
      const dy = key === 'u' ? bottom + 34 : narrow ? midY - 38 : midY
      return <div key={key + h.featureId + h.id} className="absolute -translate-1/2" style={{
        left: 'clamp(74px, calc(50% + ' + dx + 'px), 100% - 74px)',
        top: 'clamp(16px, calc(50% + ' + dy + 'px), 100% - 16px)',
      }}>
        <DimensionButton handle={h} mm={measureOf(h)} draft={draft} edit={edit} unit={unit} />
      </div>
    })}
    <div className="absolute top-2 left-1/2 -translate-x-1/2 rounded-md bg-background/95 px-2 py-1 text-center text-xs whitespace-nowrap text-muted-foreground">
      {drag ? <span role="status" className="font-medium text-foreground">{drag.handle.label} {measure(drag.mm, unit)} {drag.snap && ' · ' + drag.snap}</span>
        : 'Drag a handle or click a size' + (snapMm ? ' · Alt for free drag' : '')}
    </div>
  </div>
}
