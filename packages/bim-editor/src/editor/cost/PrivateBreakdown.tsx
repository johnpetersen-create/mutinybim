// SPDX-License-Identifier: Apache-2.0
import type { constructionEstimate } from '@permitzip/bim-kernel'
import { formatMoney, money } from '@permitzip/bim-units'

type Estimate = ReturnType<typeof constructionEstimate>

/** The host may share only the independent discussion summary. Keep all these details in this tab. */
export function PrivateBreakdown({ estimate }: { estimate: Estimate }) {
  const { total, stages, summary } = estimate
  const fmt = (amount: number) => formatMoney(money(amount, summary.currency))
  const hours = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' h'
  const parts = (row: Estimate['total']) => (
    <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 py-2">
      <dt>Known labor hours</dt><dd className="text-right">{hours(row.laborHours)}</dd>
      <dt>Labor</dt><dd className="text-right">{fmt(row.labor)}</dd>
      <dt>Materials</dt><dd className="text-right">{fmt(row.material)}</dd>
      <dt>Equipment</dt><dd className="text-right">{fmt(row.equipment)}</dd>
      <dt>Subcontract</dt><dd className="text-right">{fmt(row.subcontract)}</dd>
      <dt>Indirect costs</dt><dd className="text-right">{fmt(row.indirects)}</dd>
      <dt>Markup</dt><dd className="text-right">{fmt(row.markup)}</dd>
      {row.unsplit !== 0 && <><dt>Unallocated</dt><dd className="text-right">{fmt(row.unsplit)}</dd></>}
    </dl>
  )
  return (
    <section aria-label="Private cost details" className="space-y-1 py-2 text-xs tabular-nums">
      <h3 className="font-semibold">Private cost details</h3>
      <details>
        <summary className="cursor-pointer">Cost components · {hours(total.laborHours)} of known labor</summary>
        {parts(total)}
        <p>Unallocated prices have no reliable split. Their labor hours are unknown.</p>
      </details>
      <details>
        <summary className="cursor-pointer">Construction stages and planned dates</summary>
        {stages.map((stage) => (
          <details key={JSON.stringify(stage.stageId)} className="border-b py-2">
            <summary className="cursor-pointer break-words">
              <strong className="float-right ml-2">{fmt(stage.amount)}</strong>
              {stage.name}
              <span className="block text-muted-foreground">
                {stage.plannedStart || stage.plannedFinish
                  ? (stage.plannedStart ?? 'Start unknown') + ' – ' + (stage.plannedFinish ?? 'Finish unknown')
                  : 'No planned dates'}
              </span>
            </summary>
            {parts(stage)}
          </details>
        ))}
      </details>
    </section>
  )
}
