'use client'

import { useEffect, useMemo, useState } from 'react'
import { boundingElementWords, lengthText, previewRoomPlacement, previewWallGapRepair, spaceAt, unitSystemOf, type Command, type ElementId, type ModelState, type Vec2, type ViewOnPaper, type WallGapRepairPreview } from '@permitzip/bim-kernel'
import { Button, Card } from '@permitzip/bim-ui'
import { measureIn } from '@permitzip/bim-units'
import { newElementId } from '../placement'
import { formatFt2, nextSpaceNumber } from './space-rows'
import { tracePointAt } from './trace-geometry'

const PRIMARY = 'var(--mutiny-selection)'
const FILL = 'color-mix(in oklab, var(--mutiny-selection) 14%, transparent)'
const GAP = 'var(--mutiny-danger)'
const FT2_PER_M2 = 10.7639104
/** Hover asks again only when the pointer moves this far (model mm): the room under it rarely changes in between. */
const HOVER_STEP_MM = 50

/** What the pointer is over, for the hover preview: the room it would make with its area, or why not and the gap to show. */
export type WallsRoomHover =
  | { readonly kind: 'room'; readonly outline: readonly Vec2[]; readonly area: string }
  | { readonly kind: 'taken'; readonly outline: readonly Vec2[]; readonly message: string }
  | { readonly kind: 'gap'; readonly message: string; readonly at: Vec2 | null; readonly elementId: ElementId | null }

export function wallsRoomHover(model: ModelState, levelId: ElementId, seed: Vec2): WallsRoomHover {
  const found = previewRoomPlacement(model.elements, levelId, seed)
  if (!found.ok) return { kind: 'gap', message: found.message, at: found.gap?.at ?? null, elementId: found.gap?.elementId ?? found.inWall ?? null }
  const there = spaceAt(model.elements, levelId, seed)
  const label = there ? [there.name, there.number].filter((t) => t.trim() !== '').join(' ') : ''
  if (there && there.bounds.kind === 'bounded') return { kind: 'taken', outline: found.outline, message: `${label || 'A space'} already fills this room` }
  return { kind: 'room', outline: found.outline, area: formatFt2(found.areaM2 * FT2_PER_M2) }
}

/** The command a click makes: a space bounded by the walls around the point, numbered on from the level's highest. */
export function roomFromWallsCommand(model: ModelState, levelId: ElementId, seed: Vec2): { readonly command: Command; readonly spaceId: ElementId } {
  const spaceId = newElementId('space') as ElementId
  const number = nextSpaceNumber(model, levelId)
  return { spaceId, command: { type: 'place_space_in_walls', spaceId, levelId, seed: { x: Math.round(seed.x), y: Math.round(seed.y) }, number, name: `Space ${number}` } }
}

interface Props {
  readonly model: ModelState
  readonly levelId: ElementId
  readonly view: ViewOnPaper
  readonly z: number
  readonly paperPerPixel: number
  readonly toPaper: (p: Vec2) => Vec2
  readonly paperOf: (e: React.PointerEvent<SVGElement>) => Vec2 | null
  readonly submit: (command: Command, undoLabel: string) => string | null
  readonly hint: (text: string | null) => void
  readonly onDrawn: (spaceId: ElementId) => void
  readonly onCancel: () => void
}

type Repair = Extract<WallGapRepairPreview, { ok: true }>
type PendingRepair = { readonly levelId: ElementId; readonly seed: Vec2; readonly model: ModelState; readonly proposal: Repair }

function affectedWords(model: ModelState, ids: readonly ElementId[]): string {
  return ids.map((id) => {
    const el = model.elements[id]
    return el?.kind === 'space' ? ([el.number, el.name].filter(Boolean).join(' ') || el.id)
      : el?.kind === 'opening' ? `${el.openingType.replace(/_/g, ' ')} ${el.mark || el.id}`
      : boundingElementWords(model.elements, id)
  }).join(', ')
}

/**
 * Room from walls on a plan: hover inside walls and the room it would make
 * shows with its area; a click makes it. Over a gap it says where the walls
 * are open and rings the loose end. A click there reviews a verified wall
 * extension when there is one. Applying is a separate action. Esc stops.
 */
export function WallsRoomTool({ model, levelId, view, z, paperPerPixel, toPaper, paperOf, submit, hint, onDrawn, onCancel }: Props) {
  const [at, setAt] = useState<Vec2 | null>(null)
  const [pending, setPending] = useState<PendingRepair | null>(null)
  const reviewing = pending !== null
  const stale = pending !== null && (pending.model !== model || pending.levelId !== levelId)
  const key = at ? `${Math.round(at.x / HOVER_STEP_MM)},${Math.round(at.y / HOVER_STEP_MM)}` : null
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-asked per hover step, not per pixel
  const hover = useMemo(() => (at ? wallsRoomHover(model, levelId, at) : null), [model, levelId, key])

  useEffect(() => {
    hint('Room from walls: click a closed room to make it, or click inside open walls to check for a repair. Esc stops.')
  }, [hint])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (reviewing) {
        setPending(null)
        hint('Wall extension cancelled. Nothing changed.')
        return
      }
      hint('Stopped; nothing changed.')
      onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [hint, onCancel, reviewing])

  const aim = (e: React.PointerEvent<SVGElement>): Vec2 | null => {
    const p = paperOf(e)
    const m = p ? tracePointAt(view, p, z) : null
    setAt(m)
    return m
  }

  const onPointerDown = (e: React.PointerEvent<SVGElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    if (pending) return
    const seed = aim(e)
    if (!seed) return
    const now = wallsRoomHover(model, levelId, seed)
    if (now.kind === 'gap' && now.at) {
      const proposal = previewWallGapRepair(model, levelId, seed)
      if (!proposal.ok) {
        hint(proposal.message)
        return
      }
      setPending({ model, levelId, seed, proposal })
      hint('Review the proposed wall extension. Nothing has changed.')
      return
    }
    if (now.kind !== 'room') {
      hint(now.message)
      return
    }
    const { command, spaceId } = roomFromWallsCommand(model, levelId, seed)
    const refused = submit(command, 'Room from walls')
    if (refused) {
      hint(refused)
      return
    }
    hint(`Made a space of ${now.area} from the walls around it. Name it and give it a use in the Spaces panel.`)
    onDrawn(spaceId)
  }

  const apply = () => {
    if (!pending || stale) return
    const checked = previewWallGapRepair(model, levelId, pending.seed)
    if (!checked.ok) {
      setPending(null)
      hint(checked.message)
      return
    }
    const refused = submit(checked.command, 'Extend wall to close room gap')
    if (refused) {
      hint(refused)
      return
    }
    setPending(null)
    hint('Closed the wall gap. Click inside the room to place a space if needed.')
  }

  const points = (o: readonly Vec2[]) => o.map((p) => { const q = toPaper(p); return `${q.x},${q.y}` }).join(' ')
  const cursor = at ? toPaper(at) : null
  const r = view.paperRect
  const proposal = stale ? null : pending?.proposal
  const reviewAt = pending ? toPaper(pending.seed) : null
  const reviewWidth = 340 * paperPerPixel
  const reviewOrigin = reviewAt ? {
    x: Math.max(r.min.x, Math.min(reviewAt.x, r.max.x - reviewWidth)),
    y: Math.max(r.min.y, reviewAt.y - 20 * paperPerPixel),
  } : null
  return (
    <g data-testid="walls-room-tool">
      {!pending && hover && hover.kind !== 'gap' ? (
        <polygon points={points(hover.outline)} fill={FILL} stroke={PRIMARY} strokeWidth={0.4} pointerEvents="none" data-testid="walls-room-preview" data-state={hover.kind} />
      ) : null}
      {!pending && hover?.kind === 'room' && cursor ? (
        <text x={cursor.x + 2} y={cursor.y - 2} fontSize={2.4} fill={PRIMARY} pointerEvents="none" data-testid="walls-room-area">
          {hover.area}
        </text>
      ) : null}
      {!pending && hover?.kind === 'gap' && hover.at ? (
        <circle cx={toPaper(hover.at).x} cy={toPaper(hover.at).y} r={1.6} fill="none" stroke={GAP} strokeWidth={0.5} pointerEvents="none" data-testid="walls-room-gap" data-element={hover.elementId ?? ''} />
      ) : null}
      {!pending && hover && hover.kind !== 'room' ? (
        <text x={(cursor?.x ?? 0) + 2} y={(cursor?.y ?? 0) + 4} fontSize={2} fill={GAP} pointerEvents="none" data-testid="walls-room-why">
          {hover.message}
        </text>
      ) : null}
      <rect
        x={r.min.x}
        y={r.min.y}
        width={r.max.x - r.min.x}
        height={r.max.y - r.min.y}
        fill="transparent"
        className="cursor-crosshair"
        onPointerMove={pending ? undefined : aim}
        onPointerDown={onPointerDown}
        onPointerLeave={() => setAt(null)}
        data-testid="walls-room-hit"
      >
        <title>Room from walls: click inside the walls to place a room or check a gap. Esc stops.</title>
      </rect>
      {proposal ? (
        <g pointerEvents="none" data-testid="wall-gap-repair-geometry" data-moving-wall={proposal.from.wallId} data-target-wall={proposal.target.wallId}>
          <polygon points={points(proposal.outline)} fill={FILL} stroke={PRIMARY} strokeWidth={0.25} />
          <polyline points={points([proposal.from.fixed, proposal.from.at])} fill="none" stroke={PRIMARY} strokeWidth={0.65} />
          <polyline points={points([proposal.target.fixed, proposal.target.at])} fill="none" stroke={PRIMARY} strokeWidth={0.65} />
          <polyline points={points([proposal.from.at, proposal.command.to])} fill="none" stroke={PRIMARY} strokeWidth={0.8} strokeDasharray="1 0.6" />
          {[proposal.from, proposal.target].map((e) => {
            const p = toPaper(e.at)
            return <circle key={e.wallId} cx={p.x} cy={p.y} r={1.6} fill="none" stroke={PRIMARY} strokeWidth={0.5} />
          })}
        </g>
      ) : null}
      {pending && reviewOrigin ? (
        <g transform={`translate(${reviewOrigin.x} ${reviewOrigin.y}) scale(${paperPerPixel})`}>
          <foreignObject width={340} height={230}>
            <Card className="gap-2 p-3 text-xs" aria-label="Review wall gap repair" onPointerDown={(e) => e.stopPropagation()} data-testid="wall-gap-repair-review">
              <p role="status">{stale ? 'The model changed. Cancel and pick the gap again.' : `Extend ${pending.proposal.from.label} by ${lengthText(measureIn(pending.proposal.gap, 'mm'), unitSystemOf(model))} to meet ${pending.proposal.target.label}.`}</p>
              {!stale ? (
                <div className="max-h-24 space-y-1 overflow-auto break-words">
                  <p>Changes {affectedWords(model, pending.proposal.changedIds)}.</p>
                  {pending.proposal.reviewIds.length ? <p>Also review {affectedWords(model, pending.proposal.reviewIds)}.</p> : null}
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={apply} disabled={stale}>Apply wall extension</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => { setPending(null); hint('Wall extension cancelled. Nothing changed.') }}>Cancel</Button>
              </div>
            </Card>
          </foreignObject>
        </g>
      ) : null}
    </g>
  )
}
