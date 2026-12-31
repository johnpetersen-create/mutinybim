// SPDX-License-Identifier: Apache-2.0
'use client'

import { Button } from '@permitzip/bim-ui'
import { X } from 'lucide-react'
import { formatRiskSourceLabel, RISK_OVERLAY_TIERS, type RiskOverlayRoom, type RiskPlanOverlayData } from './risk-plan-overlay'
import { RISK_TIER_COLORS } from './RiskBucketsPlanLayer'

interface Props {
  readonly data: RiskPlanOverlayData
  readonly activeRoom: RiskOverlayRoom | null
  readonly pinnedRoomId: string | null
  readonly onSelectRoom: (roomId: string) => void
  readonly onClearRoom: () => void
  readonly onClose: () => void
}

/**
 * Compact theme-aware legend and interactive room detail tooltip for the
 * plan Risk Buckets overlay (#2282). Uses only `--mutiny-*` CSS variables so
 * both Light and Dark themes stay legible. Counts and density side by side —
 * never a composite risk score.
 */
export function RiskBucketsLegend({ data, activeRoom, pinnedRoomId, onSelectRoom, onClearRoom, onClose }: Props) {
  const { report, rooms, levelOnlyBucket, levelName, maxDensity } = data

  return (
    <div
      className="pointer-events-none absolute bottom-3 left-3 z-20 flex max-w-[calc(100%-1.5rem)] flex-wrap items-end gap-2.5"
      data-testid="risk-overlay-hud"
    >
      <aside
        className="pointer-events-auto flex w-72 max-w-full flex-col gap-2 rounded-lg border border-(--mutiny-border) bg-(--mutiny-panel) p-3 text-xs text-(--mutiny-text) shadow-md"
        role="region"
        aria-label={`Risk buckets on ${levelName}`}
        data-testid="risk-overlay-legend"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-(--mutiny-text)">Risk buckets · {levelName}</div>
            <div className="text-[11px] text-(--mutiny-muted)">Counts &amp; density by room (no score). On-screen only.</div>
          </div>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Hide risk buckets overlay"
            onClick={onClose}
            data-testid="risk-overlay-close"
          >
            <X className="size-3.5" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-(--mutiny-border) py-1.5" data-testid="risk-overlay-tiers">
          {RISK_OVERLAY_TIERS.map((tier) => {
            const swatch = RISK_TIER_COLORS[tier]
            return (
              <span key={tier} className="inline-flex items-center gap-1.5 text-[11px] text-(--mutiny-muted)">
                <span
                  aria-hidden
                  className="inline-block size-3 rounded-sm border"
                  style={{ background: swatch.swatch, borderColor: swatch.stroke }}
                />
                {swatch.label}
              </span>
            )
          })}
          {maxDensity > 0 && (
            <span className="ml-auto tabular-nums text-[11px] text-(--mutiny-muted)">
              Peak: {maxDensity} / {report.densityPer}
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]" data-testid="risk-overlay-totals">
          {report.sources.map((src) => {
            const count = rooms.reduce((sum, r) => sum + (r.bucket.counts[src] ?? 0), 0) + (levelOnlyBucket?.counts[src] ?? 0)
            return (
              <span key={src} className="tabular-nums text-(--mutiny-text)">
                <span className="text-(--mutiny-muted)">{formatRiskSourceLabel(src)}:</span> {count}
              </span>
            )
          })}
        </div>

        {rooms.length === 0 ? (
          <p className="rounded border border-(--mutiny-border) bg-(--mutiny-subtle) px-2 py-1.5 text-[11px] text-(--mutiny-muted)" data-testid="risk-overlay-empty">
            {levelOnlyBucket
              ? `No rooms on ${levelName} hold findings (${levelOnlyBucket.total} ${levelOnlyBucket.total === 1 ? 'finding is' : 'findings are'} on the level outside rooms).`
              : `No clashes or open questions found on ${levelName}.`}
          </p>
        ) : (
          <ul className="max-h-36 space-y-1 overflow-auto pr-0.5" data-testid="risk-overlay-room-list">
            {rooms.map((room) => {
              const selected = room.roomId === pinnedRoomId || room.roomId === activeRoom?.roomId
              const style = RISK_TIER_COLORS[room.tier]
              return (
                <li key={room.key}>
                  <button
                    type="button"
                    onClick={() => onSelectRoom(room.roomId)}
                    className={`flex w-full items-center justify-between gap-2 rounded border px-2 py-1 text-left transition-colors ${
                      selected
                        ? 'border-(--mutiny-selection) bg-(--mutiny-accent-subtle) text-(--mutiny-text)'
                        : 'border-transparent bg-(--mutiny-subtle) text-(--mutiny-text) hover:border-(--mutiny-control-border)'
                    }`}
                    data-testid="risk-overlay-legend-row"
                    data-room-id={room.roomId}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden
                        className="inline-block size-2.5 shrink-0 rounded-full border"
                        style={{ background: style.swatch, borderColor: style.stroke }}
                      />
                      <span className="truncate font-medium">{room.label}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-[11px] text-(--mutiny-muted)">
                      {room.bucket.total}
                      {room.densityValue !== null ? ` · ${room.densityValue}/${report.densityPer}` : ''}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {levelOnlyBucket && rooms.length > 0 && (
          <div className="border-t border-(--mutiny-border) pt-1.5 text-[11px] text-(--mutiny-muted)" data-testid="risk-overlay-level-only">
            On {levelName} (no room): <span className="font-medium tabular-nums text-(--mutiny-text)">{levelOnlyBucket.total}</span>
            {' '}({report.sources.map((s) => `${levelOnlyBucket.counts[s] ?? 0} ${formatRiskSourceLabel(s).toLowerCase()}`).join(', ')})
          </div>
        )}
      </aside>

      {activeRoom && (
        <div
          className="pointer-events-auto flex w-68 max-w-full flex-col gap-1.5 rounded-lg border border-(--mutiny-control-border) bg-(--mutiny-panel) p-3 text-xs text-(--mutiny-text) shadow-md"
          role="status"
          aria-live="polite"
          data-testid="risk-overlay-tooltip"
          data-room-id={activeRoom.roomId}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate font-semibold text-(--mutiny-text)" data-testid="risk-overlay-tooltip-title">
                {activeRoom.label}
              </div>
              <div className="text-[11px] text-(--mutiny-muted)">
                {activeRoom.bucket.area !== null ? `${activeRoom.bucket.area} ${report.areaUnit}` : 'Area unknown'}
                {' · '}
                {activeRoom.densityValue !== null ? `${activeRoom.densityValue} per ${report.densityPer}` : 'No density'}
              </div>
            </div>
            {pinnedRoomId === activeRoom.roomId && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Clear room tooltip"
                onClick={onClearRoom}
                data-testid="risk-overlay-tooltip-close"
              >
                <X className="size-3.5" />
              </Button>
            )}
          </div>

          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 border-t border-(--mutiny-border) pt-1.5 text-[11px]" data-testid="risk-overlay-tooltip-sources">
            {report.sources.map((src) => (
              <div key={src} className="contents">
                <dt className="text-(--mutiny-muted)">{formatRiskSourceLabel(src)}</dt>
                <dd className="font-medium tabular-nums text-(--mutiny-text)">
                  {activeRoom.bucket.counts[src] ?? 0}
                  {activeRoom.bucket.density ? ` (${activeRoom.bucket.density[src] ?? 0}/${report.densityPer})` : ''}
                </dd>
              </div>
            ))}
            <div className="contents">
              <dt className="font-semibold text-(--mutiny-text)">Total findings</dt>
              <dd className="font-semibold tabular-nums text-(--mutiny-text)">{activeRoom.bucket.total}</dd>
            </div>
          </dl>

          {Object.keys(activeRoom.bucket.categories).length > 0 && (
            <div className="border-t border-(--mutiny-border) pt-1.5 text-[11px] text-(--mutiny-muted)" data-testid="risk-overlay-tooltip-categories">
              Categories:{' '}
              {Object.entries(activeRoom.bucket.categories)
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .slice(0, 4)
                .map(([cat, count]) => `${cat} (${count})`)
                .join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
