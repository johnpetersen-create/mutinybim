// SPDX-License-Identifier: Apache-2.0
'use client'

import { modelToPaperPoint, type Vec2, type ViewOnPaper } from '@permitzip/bim-kernel'
import type { RiskOverlayRoom, RiskOverlayTier, RiskPlanOverlayData } from './risk-plan-overlay'

/** Theme-driven tier fills & strokes (adapt automatically to Light and Dark themes; never printed). */
export const RISK_TIER_COLORS: Readonly<Record<RiskOverlayTier, { readonly fill: string; readonly stroke: string; readonly swatch: string; readonly label: string }>> = {
  low: {
    fill: 'color-mix(in oklab, var(--mutiny-selection) 18%, transparent)',
    stroke: 'var(--mutiny-selection)',
    swatch: 'color-mix(in oklab, var(--mutiny-selection) 42%, transparent)',
    label: 'Lower density',
  },
  medium: {
    fill: 'color-mix(in oklab, var(--mutiny-warning) 26%, transparent)',
    stroke: 'var(--mutiny-warning)',
    swatch: 'color-mix(in oklab, var(--mutiny-warning) 52%, transparent)',
    label: 'Moderate density',
  },
  high: {
    fill: 'color-mix(in oklab, var(--mutiny-danger) 30%, transparent)',
    stroke: 'var(--mutiny-danger)',
    swatch: 'color-mix(in oklab, var(--mutiny-danger) 58%, transparent)',
    label: 'Highest density',
  },
}

interface Props {
  readonly data: RiskPlanOverlayData
  readonly view: ViewOnPaper
  readonly elevationMm: number
  readonly activeRoomId: string | null
  readonly pinnedRoomId: string | null
  readonly onHoverRoom: (roomId: string | null) => void
  readonly onSelectRoom: (roomId: string) => void
}

function ariaSummary(room: RiskOverlayRoom, densityPer: string): string {
  const { bucket } = room
  const clashes = bucket.counts.clashes ?? 0
  const questions = bucket.counts['questions:open'] ?? 0
  const densityText = room.densityValue !== null ? `${room.densityValue} per ${densityPer}` : 'no measurable area'
  return `${room.label}: ${bucket.total} ${bucket.total === 1 ? 'finding' : 'findings'} (${clashes} clashes, ${questions} open questions), ${densityText}`
}

/**
 * Interactive SVG plan overlay that shades rooms on the active floor plan by
 * finding density (`checks.riskReport` buckets). On-screen only: never rendered
 * on sheets or printed PDFs.
 */
export function RiskBucketsPlanLayer({ data, view, elevationMm, activeRoomId, pinnedRoomId, onHoverRoom, onSelectRoom }: Props) {
  if (data.rooms.length === 0) return null

  const crop = view.paperRect
  const clipId = `risk-buckets-clip-${view.view.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
  const toPaper = (p: Vec2): Vec2 => modelToPaperPoint(view, { x: p.x, y: p.y, z: elevationMm })

  return (
    <g data-testid="risk-buckets-plan-layer" data-level={data.levelId}>
      <defs>
        <clipPath id={clipId}>
          <rect
            x={crop.min.x}
            y={crop.min.y}
            width={Math.max(0, crop.max.x - crop.min.x)}
            height={Math.max(0, crop.max.y - crop.min.y)}
          />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {data.rooms.map((room) => {
          const style = RISK_TIER_COLORS[room.tier]
          const isSelected = room.roomId === activeRoomId || room.roomId === pinnedRoomId
          const center = toPaper(room.centroid)
          const pillText = room.densityValue !== null ? `${room.bucket.total} · ${room.densityValue}` : `${room.bucket.total}`
          const pillW = Math.max(7, pillText.length * 1.45 + 2.4)
          const summary = ariaSummary(room, data.report.densityPer)

          return (
            <g
              key={room.key}
              role="button"
              tabIndex={0}
              aria-label={summary}
              className="cursor-pointer outline-none"
              data-testid="risk-overlay-room"
              data-room-id={room.roomId}
              data-bucket-key={room.key}
              data-tier={room.tier}
              data-selected={isSelected ? 'true' : undefined}
              onPointerEnter={() => onHoverRoom(room.roomId)}
              onPointerLeave={() => onHoverRoom(null)}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onSelectRoom(room.roomId)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  e.stopPropagation()
                  onSelectRoom(room.roomId)
                }
              }}
            >
              <title>{summary}</title>
              {room.outlines.map((poly, idx) => (
                <polygon
                  key={idx}
                  points={poly
                    .map((p) => {
                      const q = toPaper(p)
                      return `${q.x.toFixed(2)},${q.y.toFixed(2)}`
                    })
                    .join(' ')}
                  fill={style.fill}
                  stroke={style.stroke}
                  strokeWidth={isSelected ? 0.75 : 0.35}
                />
              ))}
              <g pointerEvents="none" transform={`translate(${center.x.toFixed(2)}, ${center.y.toFixed(2)})`}>
                <rect
                  x={(-pillW / 2).toFixed(2)}
                  y={-2.1}
                  width={pillW.toFixed(2)}
                  height={4.2}
                  rx={1.0}
                  fill="var(--mutiny-panel)"
                  stroke={style.stroke}
                  strokeWidth={isSelected ? 0.45 : 0.25}
                />
                <text
                  x={0}
                  y={0.8}
                  textAnchor="middle"
                  fontSize={2.2}
                  fontWeight={600}
                  fill="var(--mutiny-text)"
                >
                  {pillText}
                </text>
              </g>
            </g>
          )
        })}
      </g>
    </g>
  )
}
