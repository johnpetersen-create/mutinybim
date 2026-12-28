'use client'

import { useMemo, useState } from 'react'
import { handoffAreaBases, type HandoffAllowanceInput, type quantityHandoff } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Button, Input, NativeSelect } from '@permitzip/bim-ui'
import { measure, type Measure } from '@permitzip/bim-units'

type Handoff = ReturnType<typeof quantityHandoff>
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 })
const areaText = (m: Measure) => `${number.format(m.value)} m²`

export function QuantityAllowancePreview({ report, disabled, onPlan }: {
  readonly report: Handoff
  readonly disabled: boolean
  readonly onPlan: (input: HandoffAllowanceInput | undefined) => void
}) {
  const choices = useMemo(() => handoffAreaBases(report.modelQuantities), [report.modelQuantities])
  const [chosen, setChosen] = useState('')
  const [waste, setWaste] = useState('')
  const [pack, setPack] = useState('')
  const basis = choices.find((row) => encodeURIComponent(row.modelKey) === chosen)
  const percent = waste.trim() === '' ? NaN : Number(waste)
  const areaPerPack = pack.trim() === '' ? undefined : Number(pack)
  const valid = Number.isFinite(percent) && percent >= 0 && percent <= 1000 &&
    (areaPerPack === undefined || (Number.isFinite(areaPerPack) && areaPerPack > 0))
  const preview = () => {
    if (!basis || !valid) return
    onPlan({ modelKey: basis.modelKey, expectedGross: basis.gross, expectedNet: basis.net,
      expectedContributors: basis.contributors,
      waste: measure('ratio', percent, '%'), ...(areaPerPack === undefined ? {} : { packageArea: measure('area', areaPerPack, 'm2') }) })
  }
  if (!choices.length && !report.planning) return null
  const planned = report.planning?.status === 'planned' ? report.planning : undefined
  return (
    <section className="space-y-2 rounded-md border p-3" aria-label="Quantity planning allowance">
      <h3 className="text-sm font-medium">Plan an allowance for wall face area</h3>
      <p className="text-xs text-muted-foreground">Compare gross and net area from the same model rows. Waste and pack size are supplied for this snapshot only. This does not change model quantities or place an order.</p>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Allowance model row" className="max-w-60" value={chosen} disabled={disabled} onChange={(e) => { setChosen(e.target.value); onPlan(undefined) }}>
          <option value="">Choose a net face area</option>
          {choices.map((row) => <option value={encodeURIComponent(row.modelKey)} key={row.modelKey}>{[row.label, row.size, row.stageId, row.typeId, `${areaText(row.net)} net`].filter(Boolean).join(' · ')}</option>)}
        </NativeSelect>
        <Input aria-label="Waste allowance (%)" type="number" min="0" max="1000" step="any" placeholder="Waste (%)" className="w-28" value={waste} disabled={disabled} onChange={(e) => { setWaste(e.target.value); onPlan(undefined) }} />
        <Input aria-label="Area per package (m²)" type="number" min="0" step="any" placeholder="m² per package" className="w-32" value={pack} disabled={disabled} onChange={(e) => { setPack(e.target.value); onPlan(undefined) }} />
        <Button size="sm" variant="outline" disabled={disabled || !basis || !valid} onClick={preview}>Preview allowance</Button>
      </div>
      {report.planning?.status === 'not_checked' && <Alert><AlertDescription>The basis changed or these assumptions could not be calculated. Choose the current model row and preview again.</AlertDescription></Alert>}
      {planned && <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm" data-testid="quantity-allowance">
        <dt>Contributing elements</dt><dd>{number.format(planned.basis.contributors.length)}</dd>
        <dt>Gross face area</dt><dd>{areaText(planned.basis.gross)}</dd>
        <dt>Openings deducted</dt><dd>{areaText(planned.basis.openingsDeduction)}</dd>
        <dt>Net face area</dt><dd>{areaText(planned.basis.net)}</dd>
        <dt>Waste allowance</dt><dd>{areaText(planned.wasteArea)}</dd>
        <dt>Required after waste</dt><dd>{areaText(planned.requiredArea)}</dd>
        {planned.packaging ? <>
          <dt>Full packages</dt><dd>{number.format(planned.packaging.packageCount)}</dd>
          <dt>Package rounding added</dt><dd>{areaText(planned.packaging.packRounding)}</dd>
          <dt>Area in full packages</dt><dd>{areaText(planned.packaging.orderArea)}</dd>
        </> : <><dt>Packages</dt><dd>Not specified</dd></>}
      </dl>}
    </section>
  )
}
