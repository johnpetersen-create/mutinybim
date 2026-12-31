// SPDX-License-Identifier: Apache-2.0
'use client'

import { useSyncExternalStore } from 'react'
import { constructionTotal } from '@permitzip/bim-kernel'
import { formatMoney, money } from '@permitzip/bim-units'
import type { MeetingEstimate } from '@permitzip/bim-sync/meetings'
import { Button } from '../../ui/button'
import type { MeetRoom } from '../meet/room'

const names: Record<string, string> = {
  'CSI 01': 'General requirements',
  'CSI 02': 'Existing conditions',
  'CSI 03': 'Concrete',
  'CSI 04': 'Masonry',
  'CSI 05': 'Metals',
  'CSI 06': 'Wood and plastics',
  'CSI 07': 'Envelope',
  'CSI 08': 'Openings',
  'CSI 09': 'Finishes',
  'CSI 10': 'Specialties',
  'CSI 11': 'Equipment',
  'CSI 12': 'Furnishings',
  'CSI 14': 'Conveying',
  'CSI 21': 'Fire suppression',
  'CSI 22': 'Plumbing',
  'CSI 23': 'HVAC',
  'CSI 25': 'Automation',
  'CSI 26': 'Electrical',
  'CSI 27': 'Communications',
  'CSI 28': 'Safety and security',
  'CSI 31': 'Earthwork',
  'CSI 32': 'Exterior improvements',
  'CSI 33': 'Utilities',
  'UniFormat D20': 'Plumbing',
  'UniFormat D30': 'HVAC',
  'UniFormat D40': 'Fire protection',
  'UniFormat D50': 'Electrical',
}
const mep = new Set([
  'CSI 22',
  'CSI 23',
  'CSI 26',
  'UniFormat D20',
  'UniFormat D30',
  'UniFormat D50',
  'Mechanical',
  'Electrical',
  'Plumbing',
])
type CostRow = MeetingEstimate['rows'][number]
const sumRows = (rows: CostRow[]) => rows.reduce((sum, r) => sum + constructionTotal(r), 0)

export function formattedTotal({ rows, currency }: MeetingEstimate) {
  return formatMoney(money(sumRows(rows), currency)).replace(/\.0+(?= |$)/, '')
}

export function CostCard({ estimate }: { estimate: MeetingEstimate }) {
  const { currency, rows, missing, warnings } = estimate
  const otherTrades = rows.filter((r) => !mep.has(r.name))
  const services = rows.filter((r) => mep.has(r.name))
  const fmt = (minor: number) => formatMoney(money(minor, currency))
  const components = [
    ['Labor', 'labor'],
    ['Materials', 'material'],
    ['Equipment, subs & other', 'other'],
    ['Unallocated', 'unsplit'],
  ] as const
  const trade = (r: CostRow) => (
    <details key={r.name} className="py-2">
      <summary className="cursor-pointer">
        <strong className="float-right ml-2">{fmt(constructionTotal(r))}</strong>
        {names[r.name] ?? r.name}
      </summary>
      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 pl-3 text-muted-foreground">
        {components
          .filter(([, key]) => r[key] !== 0)
          .map(([label, key]) => (
            <div key={key} className="contents">
              <dt>{label}</dt>
              <dd className="text-right">{fmt(r[key])}</dd>
            </div>
          ))}
      </dl>
    </details>
  )
  return (
    <div className="min-w-0 space-y-2 text-xs tabular-nums">
      <p className="text-muted-foreground">
        Preliminary · {estimate.basis === 'takeoff' ? 'Priced quantities' : 'Allowances'} · {currency}
      </p>
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <strong>{missing || estimate.basis === 'allowances' ? 'Included scope' : 'Priced scope'}</strong>
        <strong className="text-lg">{formattedTotal(estimate)}</strong>
      </div>
      {missing > 0 && <p role="status">{missing} unpriced groups excluded. This is a partial estimate.</p>}
      {warnings > 0 && <p role="alert">Review {warnings} rate or duplicate pricing issues.</p>}
      <div className="divide-y border-y">
        {services.length > 0 && (
          <details className="py-2">
            <summary className="cursor-pointer font-semibold">
              <strong className="float-right ml-2">{fmt(sumRows(services))}</strong>
              MEP
            </summary>
            <div className="mt-1 divide-y pl-3">{services.map(trade)}</div>
          </details>
        )}
        {otherTrades.map(trade)}
      </div>
      <details>
        <summary className="cursor-pointer font-medium">Labor and materials across trades</summary>
        {components.map(([label, key]) => (
          <div key={key} className="mt-1 flex justify-between gap-1">
            <span>{label}</span>
            <span>{fmt(rows.reduce((sum, r) => sum + r[key], 0))}</span>
          </div>
        ))}
      </details>
      <p className="text-muted-foreground">
        Only listed scope is included. Unallocated amounts have no reliable split. Confirm the scope and local pricing
        before bidding.
      </p>
    </div>
  )
}

/** In the meeting only. No private price book or model metadata is needed here. */
export function PresentedCost({ room }: { room: MeetRoom }) {
  const state = useSyncExternalStore(room.subscribe, room.snapshot, () => null)
  if (!state?.estimate) return null
  return (
    <section
      aria-label="Shared construction cost"
      className="pointer-events-auto max-h-[48dvh] w-80 max-w-full shrink-0 overflow-auto rounded-xl border bg-background p-3 text-foreground shadow-md"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <strong className="text-sm">Construction cost</strong>
        {state.host === state.you && (
          <Button size="sm" variant="outline" onClick={() => room.act({ kind: 'estimate', estimate: null })}>
            Stop sharing
          </Button>
        )}
      </div>
      <CostCard estimate={state.estimate} />
    </section>
  )
}
