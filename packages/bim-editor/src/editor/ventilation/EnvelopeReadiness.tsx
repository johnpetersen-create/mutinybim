'use client'
// SPDX-License-Identifier: Apache-2.0

import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, LocateFixed } from 'lucide-react'
import { areaText, fineAreaText, fineLengthText, unitSystemOf, type ElementId, type ModelState } from '@permitzip/bim-kernel'
import { elementName } from '@permitzip/bim-lint'
import { roomName } from '@permitzip/bim-pack-thermal'
import { Badge, Button, Card, CardTitle } from '@permitzip/bim-ui'
import { convert } from '@permitzip/bim-units'
import type { EnvelopeAuditSummary } from './ThermalLoadsPanel'

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const fieldNames = { uValue: 'U-factor', rValue: 'R-value', shgc: 'SHGC' }

function Findings({ title, hint, count, children }: {
  readonly title: string
  readonly hint: string
  readonly count: number
  readonly children: ReactNode
}) {
  const [expanded, setExpanded] = useState(count <= 3)
  const id = useId()
  if (!count) return null
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <div>
      <Button type="button" variant="ghost" size="sm" className="h-auto w-full justify-start whitespace-normal px-1 py-1.5 text-left text-xs"
        aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
        <Chevron aria-hidden="true" className="size-3.5" />
        {title}
        <span className="ml-auto tabular-nums">{count}</span>
      </Button>
      <div id={id} hidden={!expanded}>
        <p className="px-1 pb-1 text-(--mutiny-muted)">{hint}</p>
        <ul className="divide-y divide-(--mutiny-border)">{children}</ul>
      </div>
    </div>
  )
}

interface Props {
  readonly model: ModelState
  readonly audit: EnvelopeAuditSummary
  readonly levelId: ElementId | null
  readonly levelName: string | null
  readonly onSelect?: (id: ElementId) => void
}

export function EnvelopeReadiness({ model, audit, levelId, levelName, onSelect }: Props) {
  const units = unitSystemOf(model)
  const length = (mm: number) => units === 'metric' ? fineLengthText(mm, units) : `${decimal.format(convert(mm, 'mm', 'ft'))} ft`
  const level = levelId && model.elements[levelId]
  const scope = levelId ? levelName?.trim() || (level && level.kind === 'level' && level.name) || 'Current level' : 'All levels'
  const geometry = audit.unclosedSpaces.length + audit.openingGeometryIssues.length
  const notices = audit.totalIssueCount - geometry
  const room = (id: ElementId) => {
    const name = roomName(model.elements, id)
    return name === id ? 'Unnamed space' : name
  }
  const label = (id: ElementId, fallback: string) => {
    const el = model.elements[id]
    if (!el) return fallback
    const name = elementName(model.elements, el)
    if (!name || name === id) return fallback
    const title = name.charAt(0).toUpperCase() + name.slice(1)
    if (el.kind !== 'opening' || el.mark.trim()) return title
    return `${title} · ${length(el.offset)} from wall start`
  }
  const row = (key: string, id: ElementId, title: string, detail: string, testId = key) => {
    const text = (
      <span className="block min-w-0 [overflow-wrap:anywhere]">
        <span className="block font-medium">{title}</span>
        <span className="block text-(--mutiny-muted)">{detail}</span>
      </span>
    )
    return (
      <li key={key}>
        {onSelect && model.elements[id] ? (
          <Button type="button" variant="ghost" size="sm" data-testid={`thermal-finding-${testId}`}
            className="h-auto w-full justify-between whitespace-normal px-1 py-1.5 text-left text-xs font-normal"
            onClick={() => onSelect(id)}>
            <span className="sr-only">Select in model</span>
            {text}
            <LocateFixed aria-hidden="true" className="size-3.5" />
          </Button>
        ) : <div className="px-1 py-1.5" data-testid={`thermal-finding-${testId}`}>{text}</div>}
      </li>
    )
  }

  return (
    <Card className="min-w-0 gap-2 p-3 text-xs" data-testid="thermal-envelope-section">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <CardTitle className="text-xs font-semibold uppercase tracking-wide">Envelope readiness</CardTitle>
        {audit.ready && <Badge variant="outline" data-testid="thermal-envelope-ready-badge">Envelope ready</Badge>}
      </div>
      <p className="text-(--mutiny-muted) [overflow-wrap:anywhere]">{scope}</p>
      <dl className="grid grid-cols-3 gap-1 rounded-(--mutiny-radius) bg-(--mutiny-subtle) p-2 tabular-nums" data-testid="thermal-envelope-metrics">
        <div><dt>Watertight</dt><dd className="font-medium">{audit.spaceCount ? `${audit.watertightCount}/${audit.spaceCount}` : '—'}</dd></div>
        <div><dt>Ext. wall</dt><dd className="font-medium">{units === 'metric' ? areaText(convert(audit.exteriorWallGrossAreaFt2, 'ft2', 'mm2'), units) : `${whole.format(audit.exteriorWallGrossAreaFt2)} ft²`}</dd></div>
        <div><dt>WWR</dt><dd className="font-medium">{decimal.format(audit.wwrPct)}%</dd></div>
      </dl>
      <p className="text-(--mutiny-muted)">
        {audit.spaceCount ? 'Watertight checks space volumes only. Openings and load inputs are checked separately.' : 'No space volumes to check.'}
      </p>
      {audit.totalIssueCount > 0 && (
        <div key={levelId} data-testid="thermal-envelope-findings">
          <h3 className="font-semibold">Geometry findings · {geometry}</h3>
          <Findings title="Space boundaries" count={audit.unclosedSpaces.length} hint="Check the outline, floor and ceiling.">
            {audit.unclosedSpaces.map(({ spaceId, reason }) => row(`unclosed-${spaceId}`, spaceId, room(spaceId),
              reason === 'no_outline' ? 'Draw a space outline.' : reason === 'open_boundary' ? 'Close the open boundary.' : 'Find the gap in this space volume.'))}
          </Findings>
          <Findings title="Opening fit" count={audit.openingGeometryIssues.length} hint="Check the opening size, position and host.">
            {audit.openingGeometryIssues.map(item => row(`opening-${item.elementId}`, item.elementId,
              `${room(item.spaceId)} · ${label(item.elementId, 'Opening')}`,
              [!item.withinHostBounds && 'Does not fit the host surface.', item.overlapsSiblingIds.length > 0 &&
                `Overlaps ${item.overlapsSiblingIds.map(id => label(id, 'another opening')).join(', ')}.`].filter(Boolean).join(' ')))}
          </Findings>
          <h3 className="mt-2 border-t border-(--mutiny-border) pt-2 font-semibold">Review notices · {notices}</h3>
          <Findings title="Unfilled openings" count={audit.unfilledOpenings.length} hint="Check the modeled fill. This area counts as opaque in the load estimate.">
            {audit.unfilledOpenings.map(item => row(`unfilled-${item.hostSurfaceId}-${item.elementId}`, item.elementId,
              `${room(item.spaceId)} · ${label(item.elementId, item.in === 'roof' ? 'Roof' : 'Wall opening')}`,
              `${fineAreaText(convert(item.areaM2, 'm2', 'mm2'), units)} unfilled · counted as ${item.in}.`, `unfilled-${item.elementId}`))}
          </Findings>
          <Findings title="Space shapes" count={audit.nonConvexSpaces.length} hint="Check that the inside corners match the plan.">
            {audit.nonConvexSpaces.map(item => row(`nonconvex-${item.spaceId}`, item.spaceId, room(item.spaceId),
              `Non-convex · ${item.reflexCount} reflex corner${item.reflexCount === 1 ? '' : 's'} (${whole.format(item.maxReflexAngleDeg)}°)`))}
          </Findings>
          <Findings title="Default heights" count={audit.ambiguousHeightSpaces.length} hint="Confirm the ceiling height used for the volume.">
            {audit.ambiguousHeightSpaces.map(item => row(`height-${item.spaceId}`, item.spaceId, room(item.spaceId),
              `Default height · ${length(convert(item.fallbackHeightFt, 'ft', 'mm'))}`))}
          </Findings>
          <Findings title="Thermal values saved as text" count={audit.legacyThermalValues.length} hint="Confirm the units and enter a numeric value.">
            {audit.legacyThermalValues.map(item => row(`legacy-${item.elementId}-${item.field}`, item.elementId,
              `${room(item.spaceId)} · ${label(item.elementId, item.surfaceCategory.replaceAll('_', ' '))}`,
              `${fieldNames[item.field]} · ${item.originalText || 'No text available'}`))}
          </Findings>
        </div>
      )}
    </Card>
  )
}
