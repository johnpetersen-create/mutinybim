'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { editableLinePlacement, hostLineOf, joinedEndFollowers, type BimElement, type Command, type ModelState, type Vec2 } from '@permitzip/bim-kernel'
import { feetInches } from '../placement'
import { ToolHintBar } from '../ToolHintBar'
import { DRAFTING_GRID_MM, snapPoint, type Snap } from './tools/snap'

type End = 'start' | 'end'
type ToScreen = (p: Vec2) => { readonly x: number; readonly y: number } | null

/** How near (screen pixels) the pointer must come to snap, as the Wall tool. */
const SNAP_PX = 12

/** The wall a pair of end grips is for, and its ends: null when `id` is not a wall drawn on `levelId`. */
export function wallEnds(model: ModelState, id: string | undefined, levelId: string | null): { readonly id: string; readonly start: Vec2; readonly end: Vec2 } | null {
  const el = id ? model.elements[id] : undefined
  if (!el || el.kind !== 'wall' || !levelId) return null
  const p = editableLinePlacement(el, model.elements)
  const line = hostLineOf(el, model.elements)
  return p && line && p.levelId === levelId ? { id: el.id, start: line.start, end: line.end } : null
}

/** What the hint says while an end grip is held: what follows and how to stop. */
export function endDragHint(elements: Readonly<Record<string, BimElement>>, wallId: string, end: End, snap: Snap | null, lengthMm: number | null, disjoin = false): string {
  const n = joinedEndFollowers(elements, wallId, end).length
  const follows = disjoin
    ? 'Disjoined (Alt held)'
    : n === 0
      ? 'Nothing is joined at this end'
      : `${n} joined ${n === 1 ? 'wall follows' : 'walls follow'} (hold Alt to disjoin)`
  const length = lengthMm === null ? '' : ` · ${feetInches(lengthMm)} long`
  return `Drag the wall's end${length} · ${follows}${snap && snap.kind !== 'grid' ? ` · ${snap.label}` : ''} · Esc cancels`
}

/** The command a drop makes, or why there is none, in words. */
export function endDropCommand(wall: { readonly id: string; readonly start: Vec2; readonly end: Vec2 }, end: End, to: Vec2, disjoin = false): Command | string {
  const from = end === 'start' ? wall.start : wall.end
  if (from.x === to.x && from.y === to.y) return 'The end is where it was; nothing moved.'
  return { type: 'move_line_end', elementId: wall.id, end, to, ...(disjoin ? { disjoin: true } : {}) }
}

interface Props {
  readonly model: ModelState
  readonly levelId: string
  readonly wall: { readonly id: string; readonly start: Vec2; readonly end: Vec2 }
  readonly toScreen: ToScreen
  readonly pickPlanPointAt: (clientX: number, clientY: number) => Vec2 | null
  readonly submit: (command: Command, label: string) => string | null
  readonly notify: (message: string, kind?: 'info' | 'error') => void
  readonly hintClassName?: string
}

/** The pointer that pressed a grip, and where on the screen. */
export interface GripPress {
  readonly pointerId: number
  readonly clientX: number
  readonly clientY: number
}

/** The pointer is where it pressed: a click off the centre of a grip must not move or snap the end. */
export const atPress = (press: GripPress, e: Pick<GripPress, 'clientX' | 'clientY'>): boolean => press.clientX === e.clientX && press.clientY === e.clientY

interface Drag {
  readonly press: GripPress
  readonly end: End
  readonly at: Vec2 | null
  readonly snap: Snap | null
  readonly disjoin: boolean
}

type GripEvent = ReactPointerEvent<SVGCircleElement>

/** Both wall views capture exactly one pointer. Capture and cancellation are
 * synchronous even when a render of the last move is still pending. */
export function useWallEndDrag<D extends Drag>(wallId: string | undefined) {
  const [drag, setDrag] = useState<D | null>(null)
  const active = useRef<D | null>(null)
  const cancel = useCallback(() => {
    active.current = null
    setDrag(null)
  }, [])
  useLayoutEffect(cancel, [cancel, wallId])

  function handlers(
    end: End,
    aim: (press: GripPress, end: End, event: GripEvent, disjoin: boolean) => D | null,
    drop: (d: D) => void,
    hint?: (d: D | null) => void,
  ) {
    const preview = (next: D | null) => {
      if (!next) return
      active.current = next
      setDrag(next)
      hint?.(next)
    }
    const interrupted = (e: GripEvent) => {
      if (active.current?.press.pointerId !== e.pointerId) return
      e.stopPropagation()
      cancel()
      hint?.(null)
    }
    return {
      onPointerDown(e: GripEvent) {
        if (e.button !== 0) return
        e.stopPropagation()
        if (active.current) return
        e.currentTarget.setPointerCapture(e.pointerId)
        preview(aim({ pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY }, end, e, e.altKey))
      },
      onPointerMove(e: GripEvent) {
        const d = active.current
        if (!d || d.press.pointerId !== e.pointerId) return
        e.stopPropagation()
        preview(aim(d.press, d.end, e, e.altKey))
      },
      onPointerUp(e: GripEvent) {
        const d = active.current
        if (!d || d.press.pointerId !== e.pointerId) return
        e.stopPropagation()
        cancel()
        hint?.(null)
        // Recompute the drop at release, keeping the last drag's Alt setting.
        drop(aim(d.press, d.end, e, d.disjoin) ?? d)
      },
      onPointerCancel: interrupted,
      onLostPointerCapture: interrupted,
    }
  }
  return { drag, handlers, cancel }
}

/**
 * A grip at each end of the one selected wall in the live plan (and 3D, on
 * the wall's level). Dragging one moves only that end, snapping as the Wall
 * tool does (other walls' ends and faces, square off a wall, perpendicular);
 * the walls joined at that end follow in the same change, so one Undo puts
 * everything back. Esc while dragging cancels.
 */
export function WallEndGrips({ model, levelId, wall, toScreen, pickPlanPointAt, submit, notify, hintClassName }: Props): ReactNode {
  const { drag, handlers, cancel } = useWallEndDrag<Drag>(wall.id)
  const [hover, setHover] = useState<End | null>(null)
  // The camera moves under still grips (wheel zoom, pan): redraw on the next frame.
  const [, setFrame] = useState(0)
  useEffect(() => {
    let raf = 0
    const redraw = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setFrame((n) => n + 1))
    }
    window.addEventListener('wheel', redraw, { passive: true })
    window.addEventListener('pointermove', redraw)
    window.addEventListener('resize', redraw)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('wheel', redraw)
      window.removeEventListener('pointermove', redraw)
      window.removeEventListener('resize', redraw)
    }
  }, [])
  useEffect(() => {
    if (!drag) return undefined
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [drag, cancel])

  const fixedOf = (end: End): Vec2 => (end === 'start' ? wall.end : wall.start)
  const aim = (press: GripPress, end: End, { clientX, clientY }: Pick<GripPress, 'clientX' | 'clientY'>, disjoin: boolean): Drag => {
    if (atPress(press, { clientX, clientY })) return { press, end, at: wall[end], snap: null, disjoin }
    const raw = pickPlanPointAt(clientX, clientY)
    if (!raw) return { press, end, at: null, snap: null, disjoin }
    const beside = pickPlanPointAt(clientX + SNAP_PX, clientY)
    const toleranceMm = beside ? Math.hypot(beside.x - raw.x, beside.y - raw.y) : 300
    // The walls at a corner with this end move with it: snapping to their old end would snap back.
    const partners = disjoin
      ? []
      : joinedEndFollowers(model.elements, wall.id, end).filter((id) => {
          const other = model.elements[id]
          const l = other ? hostLineOf(other, model.elements) : null
          const p = end === 'start' ? wall.start : wall.end
          return l !== null && ((l.start.x === p.x && l.start.y === p.y) || (l.end.x === p.x && l.end.y === p.y))
        })
    const snap = snapPoint({ model, levelId, raw, toleranceMm, corners: [fixedOf(end)], gridMm: DRAFTING_GRID_MM, ignoreIds: [wall.id, ...partners] })
    return { press, end, at: snap.point, snap, disjoin }
  }

  const drop = (d: Drag) => {
    if (!d.at) {
      notify("That is off the plan; the wall's end stayed where it was.", 'info')
      return
    }
    const command = endDropCommand(wall, d.end, d.at, d.disjoin)
    if (typeof command === 'string') return
    const err = submit(command, d.disjoin ? "Disjoin and move the wall's end" : "Move the wall's end")
    if (err) {
      console.error('[WallEndGrips] moving a wall end was refused', { wallId: wall.id, end: d.end, err })
      notify(err, 'error')
    }
  }

  const ends: readonly End[] = ['start', 'end']
  const fixed = drag ? toScreen(fixedOf(drag.end)) : null
  const tip = drag?.at ? toScreen(drag.at) : null
  const shown = drag?.end ?? hover
  const lengthMm = drag?.at ? Math.hypot(drag.at.x - fixedOf(drag.end).x, drag.at.y - fixedOf(drag.end).y) : null
  return (
    <>
      <svg className="pointer-events-none absolute inset-0 z-10 size-full overflow-visible" data-testid="architecture-wall-end-grips" data-wall={wall.id} data-dragging={drag?.end ?? ''}>
        {fixed && tip && <path d={`M${fixed.x.toFixed(1)} ${fixed.y.toFixed(1)} L${tip.x.toFixed(1)} ${tip.y.toFixed(1)}`} className="fill-none stroke-primary" strokeWidth={2} strokeDasharray="8 5" data-testid="architecture-wall-end-preview" />}
        {tip && drag?.snap && drag.snap.kind !== 'grid' && <rect x={tip.x - 5} y={tip.y - 5} width={10} height={10} className="fill-none stroke-warning-500" strokeWidth={2} data-testid="architecture-wall-end-snap" data-kind={drag.snap.kind} />}
        {ends.map((end) => {
          const p = toScreen(end === 'start' ? wall.start : wall.end)
          if (!p) return null
          return (
            <circle
              key={end}
              cx={p.x}
              cy={p.y}
              r={7}
              role="button"
              aria-label={`Drag the wall's ${end === 'start' ? 'first' : 'second'} end`}
              className="cursor-grab fill-background stroke-primary"
              strokeWidth={2}
              style={{ pointerEvents: 'auto' }}
              data-testid="architecture-wall-end-grip"
              data-end={end}
              onPointerEnter={() => setHover(end)}
              onPointerLeave={() => setHover(null)}
              {...handlers(end, aim, drop)}
              onClick={(e) => e.stopPropagation()}
            />
          )
        })}
      </svg>
      {shown ? <ToolHintBar text={endDragHint(model.elements, wall.id, shown, drag?.snap ?? null, lengthMm, drag?.disjoin ?? false)} tone="info" testId="architecture-end-hint" className={hintClassName} /> : null}
    </>
  )
}
