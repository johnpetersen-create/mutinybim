'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  anchorInView,
  elbowLeaderPath,
  paperMapping,
  planTagRunOffset,
  snapPointToPartRim,
  tagElbowLeader,
  tagHasLeader,
  tagItemBox,
  tagLeaderTarget,
  type DrawingItem,
  type ModelState,
  type Vec2,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { elbowGripCommand, leaderAnchorCommand, type TagCommand } from './tag-elbow-commands'

const GRIP_PX = 9
const DOT_GRIP_PX = 8
const SELECTION = 'var(--mutiny-selection)'

interface Props {
  readonly model: ModelState
  /** The view the tag labels (the open plan, or the view opened on the sheet). */
  readonly view: ViewElement
  /** The selected tag; grips show when it draws a leader. */
  readonly item: DrawingItem
  /** Stored model mm → this canvas's paper mm (the canvas's `toPaperPoint`). */
  readonly toPaper: (p: Vec2) => Vec2
  /** This canvas's paper mm → stored model mm (the canvas's `toStored`). */
  readonly toStored: (p: Vec2) => Vec2
  /** A pointer event's paper mm on this canvas (the canvas's `paperOf`). */
  readonly paperOf: (e: React.PointerEvent<SVGElement>) => Vec2 | null
  readonly paperMmPerPx: number
  /** Null when the drawing can be changed; otherwise why not (grips show but don't drag). */
  readonly editBlocked: string | null
  /** Sends one edit; true when it was accepted. */
  readonly send: (c: TagCommand) => boolean
}

type GripDrag =
  | { readonly kind: 'elbow'; readonly pointerId: number; readonly to: Vec2 }
  | { readonly kind: 'dot'; readonly pointerId: number; readonly to: Vec2; readonly anchorT?: number; readonly anchorPoint?: Vec2 }

/**
 * Interactive grips on a selected tag's leader:
 * 1. Square elbow grip (U9) — drag to bend the leader (snaps horizontal/vertical).
 * 2. Circular attachment dot grip — drag along the hosted pipe segment or around a part's
 *    outer rim while staying snapped to the host and maintaining clean 90° orthogonal leader legs.
 */
export function TagElbowGrip({ model, view, item, toPaper, toStored, paperOf, paperMmPerPx, editBlocked, send }: Props) {
  const [drag, setDrag] = useState<GripDrag | null>(null)

  useEffect(() => {
    if (!drag) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setDrag(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [drag])

  const hostId = item.tag?.elementId
  const offset = useMemo(() => hostId ? planTagRunOffset(model, view, hostId) : null, [model, view, hostId])
  if (!item.tag || !tagHasLeader(model, item.tag)) return null
  const spec = item.tag
  const leader = tagElbowLeader(model, view, item, offset)
  const { toModel } = paperMapping(view)
  const bend = leader?.elbow ? toPaper(toModel(leader.elbow)) : null
  const start = leader?.points[0] ? toPaper(toModel(leader.points[0])) : null
  const elbowAt = drag?.kind === 'elbow' ? drag.to : bend
  const targetModel = tagLeaderTarget(model, view, spec, drag?.kind === 'elbow' ? toStored(drag.to) : spec.elbow !== undefined && spec.elbow !== 'auto' ? spec.elbow : item.points[0], offset)
  const target = targetModel ? toPaper(targetModel) : null
  const dotAt = drag?.kind === 'dot' ? drag.to : target
  const size = GRIP_PX * paperMmPerPx
  const dotR = (DOT_GRIP_PX / 2) * paperMmPerPx

  const hostEl = model.elements[spec.elementId]
  const canSlideDot =
    hostEl !== undefined &&
    !('deleted' in hostEl && hostEl.deleted) &&
    ((hostEl.kind === 'run_segment' && !hostEl.flex && Math.hypot(hostEl.end.x - hostEl.start.x, hostEl.end.y - hostEl.start.y) > 1) ||
      (hostEl.kind === 'part' && (view.viewType === 'floor_plan' || view.viewType === 'ceiling_plan')))

  /** Snap the elbow to a crisp horizontal shoulder from the tag and vertical drop to the target; hold Alt for freehand. */
  const snapElbow = (p: Vec2, freehand: boolean): Vec2 => {
    if (freehand) return p
    const hTol = Math.max(2.2, 8 * paperMmPerPx)
    const vTol = Math.max(1.8, 7 * paperMmPerPx)
    const y = start && Math.abs(p.y - start.y) <= hTol ? start.y : p.y
    const x = target && Math.abs(p.x - target.x) <= vTol ? target.x : p.x
    return { x, y }
  }

  /** Project a pointer paper position onto the hosted pipe segment or part rim so the dot stays snapped to the host. */
  const snapDotToHost = (p: Vec2): { readonly to: Vec2; readonly anchorT?: number; readonly anchorPoint?: Vec2 } | null => {
    if (!hostEl) return null
    if (hostEl.kind === 'run_segment' && !hostEl.flex) {
      const aM = anchorInView(model, view, { elementId: hostEl.id, anchor: 'start' })
      const bM = anchorInView(model, view, { elementId: hostEl.id, anchor: 'end' })
      if (!aM || !bM) return null
      const displayed = (q: Vec2) => toPaper(offset ? { x: q.x + offset.x, y: q.y + offset.y } : q)
      const aP = displayed(aM)
      const bP = displayed(bM)
      const dx = bP.x - aP.x
      const dy = bP.y - aP.y
      const len2 = dx * dx + dy * dy
      if (len2 < 1e-6) return null
      const t = Math.max(0.02, Math.min(0.98, ((p.x - aP.x) * dx + (p.y - aP.y) * dy) / len2))
      return { to: { x: aP.x + dx * t, y: aP.y + dy * t }, anchorT: t }
    }
    if (hostEl.kind === 'part' && (view.viewType === 'floor_plan' || view.viewType === 'ceiling_plan')) {
      const rim = snapPointToPartRim(model, view, hostEl, toStored(p))
      if (!rim) return null
      return { to: toPaper(rim), anchorPoint: rim }
    }
    return null
  }

  /** Live 90° orthogonal leader preview when dragging the attachment dot. */
  const dotPreviewPoints: readonly Vec2[] | null = (() => {
    if (drag?.kind !== 'dot') return null
    const box = tagItemBox(model, view, item, toPaper)
    if (!box) return null
    const preview = elbowLeaderPath(box, drag.to, undefined, { orthogonal: true })
    return preview?.points ?? null
  })()

  return (
    <g data-testid="tag-elbow-grip-layer">
      {drag?.kind === 'elbow' && start && target && (
        <polyline
          points={[start, drag.to, target].map((p) => `${p.x},${p.y}`).join(' ')}
          fill="none"
          stroke={SELECTION}
          strokeDasharray={`${2 * paperMmPerPx} ${2 * paperMmPerPx}`}
          strokeWidth={paperMmPerPx}
          data-testid="tag-elbow-preview"
        />
      )}
      {dotPreviewPoints && dotPreviewPoints.length >= 2 && (
        <polyline
          points={dotPreviewPoints.map((p) => `${p.x},${p.y}`).join(' ')}
          fill="none"
          stroke={SELECTION}
          strokeDasharray={`${2 * paperMmPerPx} ${2 * paperMmPerPx}`}
          strokeWidth={paperMmPerPx}
          data-testid="tag-leader-dot-preview"
        />
      )}
      {elbowAt && bend && (
        <rect
          x={elbowAt.x - size / 2}
          y={elbowAt.y - size / 2}
          width={size}
          height={size}
          fill="white"
          stroke={SELECTION}
          strokeWidth={1.5 * paperMmPerPx}
          className={editBlocked ? 'cursor-not-allowed' : 'cursor-move'}
          role="button"
          aria-label={editBlocked ? `Leader bend (${editBlocked})` : 'Drag to bend the leader (snaps horizontal/square; Alt for freehand); Esc puts it back'}
          data-testid="tag-elbow-grip"
          onPointerDown={(e) => {
            if (e.button !== 0 || editBlocked) return
            e.stopPropagation()
            e.currentTarget.setPointerCapture(e.pointerId)
            setDrag({ kind: 'elbow', pointerId: e.pointerId, to: bend })
          }}
          onPointerMove={(e) => {
            if (drag?.kind !== 'elbow' || e.pointerId !== drag.pointerId) return
            const p = paperOf(e)
            if (p) setDrag({ kind: 'elbow', pointerId: drag.pointerId, to: snapElbow(p, e.altKey) })
          }}
          onPointerUp={(e) => {
            if (drag?.kind !== 'elbow' || e.pointerId !== drag.pointerId) return
            e.stopPropagation()
            const raw = paperOf(e)
            const to = raw ? snapElbow(raw, e.altKey) : drag.to
            setDrag(null)
            const moved = Math.hypot(to.x - bend.x, to.y - bend.y) > 0.2
            const c = moved ? elbowGripCommand(item, toStored(to)) : null
            if (c) send(c)
          }}
          onLostPointerCapture={() => setDrag(null)}
        >
          <title>{editBlocked ?? 'Drag to bend the leader (snaps horizontal shoulder & square drop; hold Alt for freehand). Right-click › Straighten leader puts it back to automatic.'}</title>
        </rect>
      )}
      {dotAt && target && canSlideDot && (
        <circle
          cx={dotAt.x}
          cy={dotAt.y}
          r={dotR}
          fill={SELECTION}
          fillOpacity={0.25}
          stroke={SELECTION}
          strokeWidth={1.5 * paperMmPerPx}
          className={editBlocked ? 'cursor-not-allowed' : 'cursor-grab'}
          role="button"
          aria-label={editBlocked ? `Leader attachment point (${editBlocked})` : 'Drag leader dot along pipe or element edge (keeps 90° orthogonal leader); Esc cancels'}
          data-testid="tag-leader-dot-grip"
          onPointerDown={(e) => {
            if (e.button !== 0 || editBlocked) return
            e.stopPropagation()
            e.currentTarget.setPointerCapture(e.pointerId)
            setDrag({ kind: 'dot', pointerId: e.pointerId, to: target })
          }}
          onPointerMove={(e) => {
            if (drag?.kind !== 'dot' || e.pointerId !== drag.pointerId) return
            const p = paperOf(e)
            if (!p) return
            const snapped = snapDotToHost(p)
            if (snapped) setDrag({ kind: 'dot', pointerId: drag.pointerId, ...snapped })
          }}
          onPointerUp={(e) => {
            if (drag?.kind !== 'dot' || e.pointerId !== drag.pointerId) return
            e.stopPropagation()
            const raw = paperOf(e)
            const snapped = raw ? snapDotToHost(raw) : null
            const final = snapped ?? { to: drag.to, anchorT: drag.anchorT, anchorPoint: drag.anchorPoint }
            setDrag(null)
            const moved = Math.hypot(final.to.x - target.x, final.to.y - target.y) > 0.2
            const c = moved ? leaderAnchorCommand(item, { anchorT: final.anchorT, anchorPoint: final.anchorPoint }) : null
            if (c) send(c)
          }}
          onLostPointerCapture={() => setDrag(null)}
        >
          <title>{editBlocked ?? 'Drag dot along pipe or element edge to reposition leader attachment (keeps crisp 90° orthogonal legs)'}</title>
        </circle>
      )}
    </g>
  )
}
