'use client'

import { useEffect, useMemo, useReducer } from 'react'
import { clipSegment, elementsOfKind, referencePlaneLabel, resolveViewProps, viewElementDisplay, type DisplayContext, type ModelState, type Rect, type ViewElement } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'

interface Props {
  readonly viewer: Pick<ModelViewer3D, 'canvasPointOf' | 'onCameraChange'>
  readonly model: ModelState
  readonly levelId: string | null
  readonly view?: Pick<ViewElement, 'viewType' | 'props'>
  readonly display?: DisplayContext
  readonly crop?: Rect
}

/** Non-printing snap guides. Keep model visibility and clipping out of camera updates. */
export function LivePlanReferencePlanes({ viewer, model, levelId, view, display, crop }: Props) {
  const guides = useMemo(() => {
    const level = levelId ? model.elements[levelId] : undefined
    if (level?.kind !== 'level') return []
    const planes = elementsOfKind(model.elements, 'reference_plane').filter(p => p.levelId === level.id)
    if (!planes.length) return []
    // Reference planes have a levelId but no physical floor partition.
    const resolved = view?.props?.viewTemplateId ? resolveViewProps(model.elements, view) : view
    const look = viewElementDisplay(model, display ?? null, resolved ?? null)
    const shown = planes.filter(p => look(p).visible)
    return shown.flatMap(p => {
      const ends = crop ? clipSegment(p.start, p.end, crop.min, crop.max) : [p.start, p.end] as const
      return ends ? [{ id: p.id, label: referencePlaneLabel(p), start: ends[0], end: ends[1], elevation: level.elevationMm }] : []
    })
  }, [model, levelId, view, display, crop])
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const active = guides.length > 0
  useEffect(() => active ? viewer.onCameraChange(redraw) : undefined, [active, viewer])
  if (!active) return null
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-hidden" aria-label="Reference planes" data-testid="live-plan-reference-planes">
      <g stroke="var(--mutiny-selection)" strokeWidth={1.5} strokeDasharray="10 4 2 4" opacity={0.8}>
        {guides.map(({ id, label, start, end, elevation }) => {
          const a = viewer.canvasPointOf(start.x, start.y, elevation)
          const b = viewer.canvasPointOf(end.x, end.y, elevation)
          return a && b ? <line key={id} x1={a.x} y1={a.y} x2={b.x} y2={b.y}><title>{label}</title></line> : null
        })}
      </g>
    </svg>
  )
}
